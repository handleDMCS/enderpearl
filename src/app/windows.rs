//! What is on screen under Windows: the overlay with its page, and the tray icon. linux.rs beside it is
//! the same for Linux.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use tao::event::{Event, StartCause};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy, EventLoopWindowTarget};
use tao::platform::windows::{WindowBuilderExtWindows, WindowExtWindows};
use tao::window::{Window, WindowBuilder};
use tray_icon::menu::{CheckMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tray_icon::{Icon, MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use wry::{MemoryUsageLevel, WebContext, WebView, WebViewBuilderExtWindows, WebViewExtWindows};

use crate::core::{Back, Core, Ui};
use crate::settings::Settings;
use crate::sys::{self, Level};
use crate::{Fault, icon};

/// Runs enderpearl to its end. `problem`: what the user has to know about the settings.
pub fn run(home: PathBuf, settings: Settings, problem: Option<String>, show: bool) -> Result<(), Fault> {
    let event_loop = EventLoopBuilder::<Ui>::with_user_event().build();
    let proxy = event_loop.create_proxy();
    let Some(core) = crate::start(&home, &settings, sender(&proxy))? else { return Ok(()) };

    let (pressed, front) = (sender(&proxy), sender(&proxy));
    let key = sys::parse_hotkey(&settings.hotkey);
    let bound = key.is_some_and(|key| sys::on_hotkey(key, move || pressed(Ui::Toggle)));
    sys::on_foreground(Box::new(move || front(Ui::Front)));
    let (clicked, chosen) = (sender(&proxy), sender(&proxy));
    TrayIconEvent::set_event_handler(Some(move |event| {
        if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
            clicked(Ui::Show);
        }
    }));
    MenuEvent::set_event_handler(Some(Arc::new(move |event: MenuEvent| chosen(Ui::Menu(event.id)))));
    let problem = problem.or_else(|| {
        (!bound).then(|| format!("{} cannot be used: it is taken by another program, or not a key. Set \"hotkey\" in settings.json. The tray icon opens enderpearl too.", settings.hotkey))
    });
    if let Some(text) = problem {
        std::thread::spawn(move || {
            sys::tell(&text, Level::Warning)
        });
    }
    core.install_helper(false);

    let mut context = WebContext::new(Some(home.join("webview")));
    let mut app: Option<App> = None;
    event_loop.run(move |event, target, flow| {
        *flow = ControlFlow::Wait;
        match event {
            Event::NewEvents(StartCause::Init) => match App::new(target, &mut context, core.clone(), &proxy, &settings.hotkey) {
                Ok(new) => {
                    let new = app.insert(new);
                    new.wanted = show;
                }
                Err(error) => {
                    sys::tell(&format!("The overlay cannot open: {error}"), Level::Error);
                    *flow = ControlFlow::ExitWithCode(1);
                }
            },
            Event::UserEvent(Ui::Exit) => {
                app = None; // or the tray icon stays until the mouse passes over it
                *flow = ControlFlow::Exit;
            }
            Event::UserEvent(event) => {
                if let Some(app) = &mut app {
                    app.on(event);
                }
            }
            _ => {}
        }
    })
}

/// Sends to the event loop from any thread.
fn sender(proxy: &EventLoopProxy<Ui>) -> impl Fn(Ui) + Send + Sync + 'static {
    let proxy = Mutex::new(proxy.clone());
    move |event| drop(proxy.lock().unwrap().send_event(event))
}

struct App {
    page: WebView, // before the window, so it is dropped first
    window: Window,
    tray: Tray,
    core: Arc<Core>,
    /// The picture of what is behind the overlay, and how many there have been.
    picture: Arc<Mutex<Vec<u8>>>,
    pictures: Arc<AtomicU64>,
    ready: bool,
    /// Asked to open before the page was ready.
    wanted: bool,
    /// The overlay is open. It is still on screen for a moment after it closes.
    open: bool,
    /// The window that had the keyboard before.
    before: isize,
}

struct Tray {
    _icon: TrayIcon,
    open: MenuItem,
    login: CheckMenuItem,
    helper: MenuItem,
    settings: MenuItem,
    quit: MenuItem,
}

impl App {
    fn new(
        target: &EventLoopWindowTarget<Ui>,
        context: &mut WebContext,
        core: Arc<Core>,
        proxy: &EventLoopProxy<Ui>,
        hotkey: &str,
    ) -> Result<App, Fault> {
        let window = WindowBuilder::new()
            .with_title("enderpearl")
            .with_decorations(false)
            .with_undecorated_shadow(false)
            .with_transparent(true)
            .with_resizable(false)
            .with_skip_taskbar(true)
            .with_always_on_top(true)
            .with_visible(false)
            .build(target)?;
        let _ = core.overlay.set(window.hwnd());

        let picture = Arc::new(Mutex::new(Vec::new()));
        let page = crate::page(context, &core, &picture, sender(proxy));
        // Lets a test drive the page, with --remote-debugging-port. Not in release builds.
        #[cfg(debug_assertions)]
        let page = match std::env::var("ENDERPEARL_WEBVIEW_ARGS") {
            Ok(args) => page.with_additional_browser_args(args),
            Err(_) => page,
        };
        let page = page.with_default_context_menus(false).with_browser_accelerator_keys(false).build(&window)?;
        let tray = Tray::new(hotkey)?;
        let pictures = Arc::default();
        Ok(App { page, window, tray, core, picture, pictures, ready: false, wanted: false, open: false, before: 0 })
    }

    fn on(&mut self, event: Ui) {
        match event {
            Ui::Toggle if self.open => self.leave(Back::Before),
            Ui::Toggle | Ui::Show => self.show(),
            Ui::Ready => {
                self.ready = true;
                if std::mem::take(&mut self.wanted) {
                    self.show();
                } else {
                    self.rest();
                }
            }
            Ui::Leave(back) => self.leave(back),
            Ui::Hidden if !self.open => self.rest(),
            // The user has gone to another window, so the overlay must not stay in the way.
            Ui::Front => {
                let dialog = self.core.picking.load(Ordering::Relaxed);
                if self.open && !dialog && sys::foreground() != self.window.hwnd() {
                    self.leave(Back::Nowhere);
                }
            }
            Ui::Script(code) => {
                let _ = self.page.evaluate_script(&code);
            }
            Ui::Menu(id) => {
                let tray = &self.tray;
                if id == *tray.open.id() {
                    self.show();
                } else if id == *tray.login.id() {
                    let _ = sys::set_login_item(tray.login.is_checked());
                    tray.login.set_checked(sys::login_item());
                } else if id == *tray.helper.id() {
                    self.core.install_helper(true);
                } else if id == *tray.settings.id() {
                    self.core.open_settings();
                } else if id == *tray.quit.id() {
                    self.core.quit();
                }
            }
            Ui::Hidden | Ui::Dialog(_) | Ui::Exit => {}
        }
    }

    fn show(&mut self) {
        if !self.ready || self.open {
            self.wanted = !self.ready;
            return;
        }
        let front = sys::foreground();
        let hwnd = self.window.hwnd();
        // While the overlay fades out it can still be the front window.
        self.before = if front == hwnd { self.before } else { front };
        let area = sys::stage(self.before, self.is_code(self.before));
        // The picture first: later, the overlay would be on it.
        *self.picture.lock().unwrap() = sys::picture(area);
        let mut state = self.core.begin();
        state["shot"] = (self.pictures.fetch_add(1, Ordering::Relaxed) + 1).into();
        self.open = true;
        let _ = self.page.set_memory_usage_level(MemoryUsageLevel::Normal);
        let _ = self.page.set_visible(true);
        sys::raise(hwnd, area);
        let _ = self.page.focus();
        let _ = self.page.evaluate_script(&format!("ender.emit(\"open\", {state})"));
    }

    fn leave(&mut self, back: Back) {
        if !std::mem::take(&mut self.open) {
            return;
        }
        let _ = self.page.evaluate_script("ender.emit(\"leave\")");
        let target = match back {
            Back::Before => self.before,
            Back::Code if self.is_code(self.before) => self.before,
            Back::Code => self.code_window().unwrap_or(self.before),
            Back::Project(_) | Back::Nowhere => return,
        };
        // At once, while the overlay still fades: what the user types next is meant for that window.
        sys::focus(target);
    }

    /// Off the screen, and with as little memory as a browser can do with.
    fn rest(&self) {
        sys::hide(self.window.hwnd());
        let _ = self.page.set_visible(false);
        let _ = self.page.set_memory_usage_level(MemoryUsageLevel::Low);
        *self.picture.lock().unwrap() = Vec::new();
        self.core.end();
    }

    fn is_code(&self, window: isize) -> bool {
        let program = sys::program_of(window);
        self.core.code.as_ref().zip(program).is_some_and(|(code, program)| sys::same_path(&code.exe, &program))
    }

    /// The window of VS Code with this project in its title, or else the one on top.
    fn code_window(&self) -> Option<isize> {
        let windows = sys::windows_of(&self.core.code.as_ref()?.exe);
        let name = self.core.project_name().unwrap_or_default();
        let named = windows.iter().find(|(_, title)| !name.is_empty() && title.contains(&name));
        named.or(windows.first()).map(|(window, _)| *window)
    }
}

impl Tray {
    fn new(hotkey: &str) -> Result<Tray, Fault> {
        let open = MenuItem::new(format!("Open\t{hotkey}"), true, None);
        let login = CheckMenuItem::new("Start when I sign in", true, sys::login_item(), None);
        let helper = MenuItem::new("Install the VS Code helper again", true, None);
        let settings = MenuItem::new("Settings file", true, None);
        let quit = MenuItem::new("Quit", true, None);
        let line = PredefinedMenuItem::separator();
        let menu = Menu::with_items(&[&open, &login, &helper, &settings, &line, &quit])?;
        let icon = Icon::from_rgba(icon::draw(32), 32, 32)?;
        let tip = format!("enderpearl ({hotkey})");
        let icon = TrayIconBuilder::new().with_menu(Box::new(menu)).with_menu_on_left_click(false).with_tooltip(tip).with_icon(icon).build()?;
        Ok(Tray { _icon: icon, open, login, helper, settings, quit })
    }
}

