//! What is on screen under Linux: the overlay with its page, and the tray icon. windows.rs beside it is the
//! same for Windows.
//!
//! Under Wayland a program cannot place its windows, see those of others or take the keyboard. So the
//! overlay is no window but a layer (layer.rs), like the panel of the desktop, and KWin does what needs to
//! know the windows (kwin.rs).

mod kwin;
mod layer;

use std::cell::RefCell;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use gtk::glib;
use gtk::prelude::*;
use ksni::blocking::TrayMethods;
use ksni::menu::{CheckmarkItem, StandardItem};
use serde_json::Value;
use webkit2gtk::{CacheModel, WebContextExt, WebViewExt};
use wry::{WebContext, WebView, WebViewBuilderExtUnix, WebViewExtUnix};

use crate::core::{Back, Core, Ui};
use crate::settings::Settings;
use crate::sys::{self, Level};
use crate::{Fault, icon};
use kwin::{Front, Kwin};

/// How long KWin may take to tell where the user is. Then the overlay opens on the whole screen.
const PATIENCE: Duration = Duration::from_millis(250);

thread_local! {
    static APP: RefCell<Option<App>> = const { RefCell::new(None) };
}

/// Sends to the main loop from any thread. Never at once: what is called from there can send, too.
fn send(event: Ui) {
    let mut event = Some(event);
    glib::idle_add_full(glib::Priority::DEFAULT, move || {
        if let Some(event) = event.take() {
            with_app(|app| app.on(event));
        }
        glib::ControlFlow::Break
    });
}

fn with_app(act: impl FnOnce(&mut App)) {
    APP.with_borrow_mut(|app| app.as_mut().map(act));
}

/// Runs enderpearl to its end. `problem`: what the user has to know about the settings.
pub fn run(home: PathBuf, settings: Settings, problem: Option<String>, show: bool) -> Result<(), Fault> {
    let Some(core) = crate::start(&home, &settings, send)? else { return Ok(()) };
    gtk::gdk::set_allowed_backends("wayland");
    gtk::init().map_err(|_| "enderpearl needs a Wayland session, and found none.")?;
    glib::set_prgname(Some("enderpearl"));
    if !layer::is_supported() {
        return Err("This desktop has no layers (wlr-layer-shell), which the overlay needs. KDE Plasma has them.".into());
    }
    let kwin = Kwin::new()?;
    let bound = kwin.on_hotkey(&settings.hotkey, pressed());
    if let Some(text) = problem.or_else(|| {
        (!bound).then(|| format!("{} cannot be used: it is taken by another program, or not a key. Set \"hotkey\" in settings.json, or choose one in System Settings, Shortcuts. The tray icon opens enderpearl too.", settings.hotkey))
    }) {
        sys::tell(&text, Level::Warning);
    }
    core.install_helper(false);

    let mut app = App::new(home, core.clone(), kwin)?;
    app.wanted = show;
    APP.set(Some(app));
    let tray = Tray { hotkey: settings.hotkey, core }.assume_sni_available(true).spawn();
    if let Err(error) = &tray {
        eprintln!("enderpearl: no tray icon: {error}");
    }
    gtk::main();
    APP.take();
    if let Ok(tray) = tray {
        tray.shutdown().wait();
    }
    Ok(())
}

/// A key that is held down is pressed again and again. Only the first one counts.
fn pressed() -> impl Fn(bool) + 'static {
    const HELD: Duration = Duration::from_millis(800);
    let last = std::cell::Cell::new(None::<Instant>);
    move |down| {
        let held = last.replace(down.then(Instant::now)).is_some_and(|last| last.elapsed() < HELD);
        if down && !held {
            send(Ui::Toggle);
        }
    }
}

struct App {
    page: WebView, // before the window, so it is dropped first
    window: gtk::Window,
    blur: layer::Blur,
    core: Arc<Core>,
    kwin: Kwin,
    ready: bool,
    /// Asked to open before the page was ready.
    wanted: bool,
    /// What the page will show, while KWin still has to tell where.
    opening: Option<Value>,
    /// The overlay is open. It is still on screen for a moment after it closes.
    open: bool,
    /// The window that had the keyboard before.
    before: Front,
    _context: WebContext,
}

impl App {
    fn new(home: PathBuf, core: Arc<Core>, kwin: Kwin) -> Result<App, Fault> {
        let window = gtk::Window::new(gtk::WindowType::Toplevel);
        window.set_title("enderpearl");
        window.set_app_paintable(true);
        if let Some(visual) = WidgetExt::screen(&window).and_then(|screen| screen.rgba_visual()) {
            window.set_visual(Some(&visual));
        }
        layer::init(&window);
        // The user has gone to another window, so the overlay must not stay in the way.
        window.connect_focus_out_event(|_, _| {
            send(Ui::Front);
            glib::Propagation::Proceed
        });

        let mut context = WebContext::new(Some(home.join("webview")));
        let page = crate::page(&mut context, &core, &Arc::default(), send).build_gtk(&window)?;
        if let Some(context) = WebViewExt::context(&page.webview()) {
            context.set_cache_model(CacheModel::DocumentViewer); // one page, and from memory
        }
        // The page loads only in a window that exists, and it may exist without being seen.
        window.realize();
        page.webview().show();
        let blur = layer::Blur::new();
        Ok(App { page, window, blur, core, kwin, ready: false, wanted: false, opening: None, open: false, before: Front::default(), _context: context })
    }

    fn on(&mut self, event: Ui) {
        match event {
            Ui::Toggle if self.open => self.leave(Back::Before),
            Ui::Toggle | Ui::Show => self.show(),
            Ui::Ready => {
                self.ready = true;
                if std::mem::take(&mut self.wanted) {
                    self.show();
                }
            }
            Ui::Leave(back) => self.leave(back),
            Ui::Hidden if !self.open => {
                self.hide();
                self.core.end();
            }
            Ui::Front => {
                let dialog = self.core.picking.load(Ordering::Relaxed);
                if self.open && !dialog && !self.window.is_active() {
                    self.leave(Back::Nowhere);
                }
            }
            // A dialog is a window, and a layer is above all windows. So the overlay goes and comes back.
            Ui::Dialog(true) => self.hide(),
            Ui::Dialog(false) if self.open => self.raise(),
            Ui::Script(code) => {
                let _ = self.page.evaluate_script(&code);
            }
            Ui::Exit => {
                self.kwin.forget_hotkey();
                gtk::main_quit();
            }
            Ui::Hidden | Ui::Dialog(_) => {}
        }
    }

    fn show(&mut self) {
        if !self.ready || self.open || self.opening.is_some() {
            self.wanted = !self.ready;
            return;
        }
        // KWin looks while the core does.
        self.kwin.front(PATIENCE, |front| with_app(|app| app.place(front)));
        self.opening = Some(self.core.begin());
    }

    /// Shows the overlay over the window that the user is in, if that is VS Code and large enough, or else
    /// on the free part of its screen.
    fn place(&mut self, front: Option<Front>) {
        let Some(state) = self.opening.take() else { return };
        if let Some(front) = front {
            layer::place(&self.window, front.screen, front.area, front.stage());
            // While the overlay fades out it can still be the front window.
            if front.pid != std::process::id() {
                self.before = front;
            }
        }
        self.open = true;
        self.raise();
        let _ = self.page.evaluate_script(&format!("ender.emit(\"open\", {state})"));
    }

    /// Puts the overlay on the screen, with the keyboard.
    fn raise(&mut self) {
        layer::take_keyboard(&self.window, true);
        self.window.show_all();
        self.blur.begin(&self.window);
        let _ = self.page.focus();
    }

    fn hide(&mut self) {
        self.blur.end();
        self.window.hide();
    }

    fn leave(&mut self, back: Back) {
        if !std::mem::take(&mut self.open) {
            return;
        }
        let _ = self.page.evaluate_script("ender.emit(\"leave\")");
        // At once, while the overlay still fades: what the user types next is meant for that window.
        layer::take_keyboard(&self.window, false);
        let project = || self.core.project_name().unwrap_or_default();
        match back {
            Back::Before => self.kwin.activate(&self.before.id),
            Back::Code if self.before.code => self.kwin.activate(&self.before.id),
            Back::Code => self.kwin.activate_code(&project(), false),
            Back::Project(name) => self.kwin.activate_code(&name, true),
            Back::Nowhere => {}
        }
    }
}

/// The icon in the tray, which answers on a thread of its own.
struct Tray {
    hotkey: String,
    core: Arc<Core>,
}

impl ksni::Tray for Tray {
    fn id(&self) -> String {
        "enderpearl".into()
    }

    fn title(&self) -> String {
        "enderpearl".into()
    }

    fn tool_tip(&self) -> ksni::ToolTip {
        ksni::ToolTip { title: format!("enderpearl ({})", self.hotkey), ..Default::default() }
    }

    fn icon_pixmap(&self) -> Vec<ksni::Icon> {
        let picture = |side: usize| {
            let data = icon::draw(side).chunks(4).flat_map(|p| [p[3], p[0], p[1], p[2]]).collect();
            ksni::Icon { width: side as i32, height: side as i32, data }
        };
        [16, 32, 48].map(picture).into()
    }

    fn activate(&mut self, _: i32, _: i32, _: Option<String>) {
        send(Ui::Show);
    }

    fn menu(&self) -> Vec<ksni::MenuItem<Self>> {
        let item = |label: String, act: fn(&Tray)| -> ksni::MenuItem<Self> {
            StandardItem { label, activate: Box::new(move |tray: &mut Tray, _| act(tray)), ..Default::default() }.into()
        };
        let login = CheckmarkItem {
            label: "Start when I sign in".into(),
            checked: sys::login_item(),
            activate: Box::new(|_: &mut Tray, _| {
                if let Err(error) = sys::set_login_item(!sys::login_item()) {
                    sys::tell(&format!("This could not be changed: {error}"), Level::Warning);
                }
            }),
            ..Default::default()
        };
        vec![
            item(format!("Open ({})", self.hotkey), |_| send(Ui::Show)),
            login.into(),
            item("Install the VS Code helper again".into(), |tray| tray.core.install_helper(true)),
            item("Settings file".into(), |tray| {
                let core = tray.core.clone();
                std::thread::spawn(move || core.open_settings());
            }),
            ksni::MenuItem::Separator,
            item("Quit".into(), |tray| tray.core.quit()),
        ]
    }
}
