//! enderpearl: Alt+E opens an overlay to jump between VS Code projects, files and tabs. This file
//! owns what is on screen: the overlay with its page, and the tray icon.
#![windows_subsystem = "windows"]

mod bridge;
mod core;
mod git;
mod helper;
mod icon;
mod preview;
mod project;
mod search;
mod settings;
mod vscode;
mod win;
mod wsl;

use std::borrow::Cow;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use tao::event::{Event, StartCause};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy, EventLoopWindowTarget};
use tao::platform::windows::{WindowBuilderExtWindows, WindowExtWindows};
use tao::window::{Window, WindowBuilder};
use tray_icon::menu::{CheckMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tray_icon::{Icon, MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use wry::http::{Request, Response};
use wry::{MemoryUsageLevel, NewWindowResponse, WebContext, WebView, WebViewBuilder, WebViewBuilderExtWindows, WebViewExtWindows};

use crate::core::{Back, Core, Ui};
use crate::settings::Settings;

type Fault = Box<dyn std::error::Error>;

fn main() {
    if let Err(error) = run() {
        rfd::MessageDialog::new()
            .set_level(rfd::MessageLevel::Error)
            .set_title("enderpearl")
            .set_description(error.to_string())
            .show();
        std::process::exit(1);
    }
}

fn run() -> Result<(), Fault> {
    // Started by hand it shows itself; at sign-in it stays in the tray.
    let option = std::env::args().nth(1).unwrap_or_default();
    let show = option != "--tray";
    let home = settings::home();
    if option == "--quit" {
        let _ = bridge::tell_running(&helper::pipe_name(&home), "quit"); // or it does not run
        return Ok(());
    }
    let (settings, problem) = Settings::load(&home);
    let event_loop = EventLoopBuilder::<Ui>::with_user_event().build();
    let proxy = event_loop.create_proxy();
    let ui = sender(&proxy);
    let core = Core::new(home.clone(), settings.clone(), ui);
    if core.listen().is_err() {
        // enderpearl is running already, so show that one.
        return bridge::tell_running(&helper::pipe_name(&home), "show").map_err(|e| format!("enderpearl cannot open its pipe: {e}").into());
    }

    let (pressed, front) = (sender(&proxy), sender(&proxy));
    let key = win::parse_hotkey(&settings.hotkey);
    let bound = key.is_some_and(|key| win::on_hotkey(key, move || pressed(Ui::Toggle)));
    win::on_foreground(Box::new(move || front(Ui::Front)));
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
            rfd::MessageDialog::new().set_level(rfd::MessageLevel::Warning).set_title("enderpearl").set_description(text).show()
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
                    rfd::MessageDialog::new()
                        .set_level(rfd::MessageLevel::Error)
                        .set_title("enderpearl")
                        .set_description(format!("The overlay cannot open: {error}"))
                        .show();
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
        let shown = picture.clone();
        let (asked, looked, answer) = (core.clone(), core.clone(), sender(proxy));
        let answer = Arc::new(answer);
        let page = WebViewBuilder::new_with_web_context(context);
        // Lets a test drive the page, with --remote-debugging-port. Not in release builds.
        #[cfg(debug_assertions)]
        let page = match std::env::var("ENDERPEARL_WEBVIEW_ARGS") {
            Ok(args) => page.with_additional_browser_args(args),
            Err(_) => page,
        };
        let page = page
            .with_transparent(true)
            .with_custom_protocol("ender".into(), move |_, request| serve(&request, &shown, &looked))
            .with_url("ender://localhost/index.html")
            .with_ipc_handler(move |message| receive(message.body(), &asked, &answer))
            // The page is part of the program. Nothing may lead it elsewhere.
            .with_navigation_handler(|url| url.starts_with("http://ender.localhost/"))
            .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
            .with_drag_drop_handler(|_| true)
            .with_default_context_menus(false)
            .with_browser_accelerator_keys(false)
            .build(&window)?;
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
                if self.open && !dialog && win::foreground() != self.window.hwnd() {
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
                    let _ = win::set_login_item(tray.login.is_checked());
                    tray.login.set_checked(win::login_item());
                } else if id == *tray.helper.id() {
                    self.core.install_helper(true);
                } else if id == *tray.settings.id() {
                    self.core.open_settings();
                } else if id == *tray.quit.id() {
                    self.core.quit();
                }
            }
            Ui::Hidden | Ui::Exit => {}
        }
    }

    fn show(&mut self) {
        if !self.ready || self.open {
            self.wanted = !self.ready;
            return;
        }
        let front = win::foreground();
        let hwnd = self.window.hwnd();
        // While the overlay fades out it can still be the front window.
        self.before = if front == hwnd { self.before } else { front };
        let area = win::stage(self.before, self.is_code(self.before));
        // The picture first: later, the overlay would be on it.
        *self.picture.lock().unwrap() = win::picture(area);
        let mut state = self.core.begin();
        state["shot"] = (self.pictures.fetch_add(1, Ordering::Relaxed) + 1).into();
        self.open = true;
        let _ = self.page.set_memory_usage_level(MemoryUsageLevel::Normal);
        let _ = self.page.set_visible(true);
        win::raise(hwnd, area);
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
            Back::Nowhere => return,
        };
        // At once, while the overlay still fades: what the user types next is meant for that window.
        win::focus(target);
    }

    /// Off the screen, and with as little memory as a browser can do with.
    fn rest(&self) {
        win::hide(self.window.hwnd());
        let _ = self.page.set_visible(false);
        let _ = self.page.set_memory_usage_level(MemoryUsageLevel::Low);
        *self.picture.lock().unwrap() = Vec::new();
        self.core.end();
    }

    fn is_code(&self, window: isize) -> bool {
        let program = win::program_of(window);
        self.core.code.as_ref().zip(program).is_some_and(|(code, program)| win::same_path(&code.exe, &program))
    }

    /// The window of VS Code with this project in its title, or else the one on top.
    fn code_window(&self) -> Option<isize> {
        let windows = win::windows_of(&self.core.code.as_ref()?.exe);
        let name = self.core.project_name().unwrap_or_default();
        let named = windows.iter().find(|(_, title)| !name.is_empty() && title.contains(&name));
        named.or(windows.first()).map(|(window, _)| *window)
    }
}

impl Tray {
    fn new(hotkey: &str) -> Result<Tray, Fault> {
        let open = MenuItem::new(format!("Open\t{hotkey}"), true, None);
        let login = CheckMenuItem::new("Start when I sign in", true, win::login_item(), None);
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

/// One request of the page: { id, name, args, project }. Each runs on its own thread, so a slow one never
/// freezes the overlay.
fn receive(body: &str, core: &Arc<Core>, answer: &Arc<impl Fn(Ui) + Send + Sync + 'static>) {
    let Ok(mut message) = serde_json::from_str::<Value>(body) else { return };
    let (core, answer) = (core.clone(), answer.clone());
    std::thread::spawn(move || {
        let args = message["args"].take();
        let reply = core.handle(message["name"].as_str().unwrap_or_default(), args, message["project"].as_str());
        let (ok, value) = match reply {
            Ok(value) => (true, value),
            Err(error) => (false, json!(error)),
        };
        answer(Ui::Script(format!("ender.reply({}, {ok}, {value})", message["id"])));
    });
}

/// A file of the page. One that is missing here stops the page, and then Alt+E does nothing: the test
/// below compares this list with the folder.
fn file(name: &str) -> Option<&'static [u8]> {
    macro_rules! files {
        ($($name:literal),* $(,)?) => {
            match name {
                $($name => Some(&include_bytes!(concat!("../ui/", $name))[..]),)*
                _ => None,
            }
        };
    }
    files!(
        "index.html", "overlay.css", "theme.css", "app.js", "card.js", "choice.js", "commands.js", "core.js", "create.js", "discard.js",
        "gits.js", "keys.js", "model.js", "preview.js", "projects.js", "repository.js", "search.js", "switch.js", "switcher.js", "tabs.js",
        "tree.js", "font/inter-latin.woff2", "font/inter-vietnamese.woff2",
    )
}

/// The files of the page, which are part of the program, the picture behind the overlay, and the one
/// in the preview.
fn serve(request: &Request<Vec<u8>>, picture: &Mutex<Vec<u8>>, core: &Core) -> Response<Cow<'static, [u8]>> {
    let name = request.uri().path().trim_start_matches('/');
    let (pictured, bytes) = if name == "preview" { core.pictured.lock().unwrap().clone() } else { Default::default() };
    let body = match name {
        "shot.bmp" => Some(Cow::Owned(picture.lock().unwrap().clone())),
        "preview" => Some(Cow::Owned(bytes)),
        _ => file(name).map(Cow::Borrowed),
    };
    let kind = match request.uri().path().rsplit('.').next().unwrap_or_default() {
        "html" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" => "text/javascript; charset=utf-8",
        "woff2" => "font/woff2",
        "/preview" => pictured,
        _ => "image/bmp",
    };
    let status = if body.is_some() { 200 } else { 404 };
    Response::builder()
        .status(status)
        .header("Content-Type", kind)
        .header("Cache-Control", "no-store")
        .body(body.unwrap_or_default())
        .expect("a valid response")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_file_of_the_page_is_in_the_program() {
        let page = String::from_utf8_lossy(file("index.html").unwrap());
        for folder in ["", "font/"] {
            for entry in std::fs::read_dir(format!("ui/{folder}")).unwrap().flatten() {
                let name = format!("{folder}{}", entry.file_name().to_string_lossy());
                if ![".html", ".css", ".js", ".woff2"].iter().any(|kind| name.ends_with(kind)) {
                    continue; // the folder of the fonts, and their licence
                }
                let used = !name.ends_with(".js") || page.contains(&format!("src=\"{name}\""));
                assert!(file(&name).is_some(), "{name} is not in files!");
                assert!(used, "{name} is not in ui/index.html");
            }
        }
    }
}
