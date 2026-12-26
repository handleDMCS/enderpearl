//! What the page can ask for, and what it is told. Nothing here touches the window or the page
//! itself: that is main.rs, which these functions reach through `Ui`.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use notify::RecommendedWatcher;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::bridge::{Bridge, News, State, Window};
use crate::search::{Query, Search};
use crate::settings::{self, Settings};
use crate::vscode::{Tab, VsCode};
use crate::{helper, project, win};

/// Agents start only if the project opens within this time. Later, a switch was given up.
const SWITCH: Duration = Duration::from_secs(120);

/// How many recent projects there are to pick from. A search finds the older ones too.
const RECENT: usize = 10;

/// Where the keyboard goes when the overlay closes.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Back {
    /// To the window that had it before.
    Before,
    /// To the window of VS Code that enderpearl works with.
    Code,
    /// Another window takes it by itself.
    Nowhere,
}

pub enum Ui {
    Toggle,
    Show,
    Ready,
    Leave(Back),
    Hidden,
    /// Another window has come to the front.
    Front,
    Script(String),
    Menu(tray_icon::menu::MenuId),
    Exit,
}

type Reply = Result<Value, String>;

/// What the overlay shows at the moment.
#[derive(Default)]
struct Session {
    /// The helper of the window it works with. None: only VS Code's caches are there.
    window: Option<Arc<Window>>,
    root: Option<PathBuf>,
    running: bool,
    visible: bool,
    watcher: Option<RecommendedWatcher>,
    /// What to type into terminals once this project has opened.
    pending: Option<(PathBuf, Vec<String>, Instant)>,
}

pub struct Core {
    pub home: PathBuf,
    pub code: Option<VsCode>,
    pub settings: Mutex<Settings>,
    /// The overlay's window, once there is one: it owns the dialogs.
    pub overlay: std::sync::OnceLock<isize>,
    /// A dialog of this program is open, which takes the keyboard from the overlay.
    pub picking: AtomicBool,
    bridge: Arc<Bridge>,
    search: Search,
    session: Mutex<Session>,
    ui: Box<dyn Fn(Ui) + Send + Sync>,
}

#[derive(Deserialize)]
struct Place {
    path: String,
    line: Option<u32>,
    #[serde(default)]
    column: u32,
    #[serde(default)]
    end: u32,
}

impl Core {
    pub fn new(home: PathBuf, settings: Settings, ui: impl Fn(Ui) + Send + Sync + 'static) -> Arc<Core> {
        Arc::new(Core {
            home,
            code: VsCode::find(),
            settings: Mutex::new(settings),
            overlay: Default::default(),
            picking: AtomicBool::new(false),
            bridge: Arc::default(),
            search: Search::default(),
            session: Mutex::default(),
            ui: Box::new(ui),
        })
    }

    pub fn listen(self: &Arc<Self>) -> std::io::Result<()> {
        let core = self.clone();
        self.bridge.serve(helper::pipe_name(&self.home), move |news| core.hear(news))
    }

    fn emit(&self, name: &str, data: &Value) {
        (self.ui)(Ui::Script(format!("ender.emit({}, {data})", json!(name))));
    }

    fn code(&self) -> Result<&VsCode, String> {
        self.code.as_ref().ok_or_else(|| "VS Code was not found on this computer.".into())
    }

    // ----------------------------------------------------------- the state

    /// Starts a session: finds the window and the project that the user is in. Returns what the page shows.
    pub fn begin(self: &Arc<Self>) -> Value {
        let window = self.bridge.last_used();
        let code = self.code.as_ref();
        let running = window.is_some() || code.is_some_and(VsCode::is_running);
        let recent = code.map(|code| code.recent(RECENT)).unwrap_or_default();
        let root = match &window {
            Some(window) => window.state().folder,
            None => code.filter(|_| running).and_then(VsCode::last_folder).or_else(|| recent.first().cloned()),
        };
        let root = root.filter(|root| root.is_dir()).map(|root| as_listed(root, &recent));
        let mut session = self.session.lock().unwrap();
        let watched = session.watcher.is_some() && session.root == root;
        if !watched {
            let core = Arc::downgrade(self);
            let tell = move || {
                if let Some(core) = core.upgrade() {
                    core.emit("files", &Value::Null);
                }
            };
            session.watcher = root.as_ref().and_then(|root| project::watch(root, tell));
        }
        (session.window, session.root, session.running, session.visible) = (window, root, running, true);
        drop(session);
        if running && self.session.lock().unwrap().window.is_none() {
            // Losing the keyboard to the overlay has just made VS Code save its tabs.
            let core = self.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(600));
                core.tell_state();
            });
        }
        let mut state = self.state();
        state["recents"] = self.recents(recent, RECENT);
        state["settings"] = json!(*self.settings.lock().unwrap());
        state["dark"] = code.is_none_or(VsCode::is_dark).into();
        state
    }

    /// The overlay is gone: nothing needs to be watched or searched for it.
    pub fn end(&self) {
        let mut session = self.session.lock().unwrap();
        session.visible = false;
        session.watcher = None;
        drop(session);
        self.search.stop();
    }

    /// The part of the state that changes while the overlay is open.
    fn state(&self) -> Value {
        let session = self.session.lock().unwrap();
        let (window, root, running) = (session.window.clone(), session.root.clone(), session.running);
        drop(session);
        let live = window.map(|w| w.state());
        let code = if live.is_some() { "live" } else if running { "cached" } else { "closed" };
        let State { tabs, terminals, .. } = live.unwrap_or_else(|| State {
            tabs: self.code.as_ref().zip(root.as_ref()).map(|(code, root)| code.tabs(root)).unwrap_or_default(),
            ..State::default()
        });
        let tabs: Vec<Value> = tabs.iter().map(|tab| describe(tab, root.as_deref())).collect();
        json!({ "project": root.as_deref().map(named), "tabs": tabs, "terminals": terminals, "code": code })
    }

    fn tell_state(&self) {
        if self.session.lock().unwrap().visible {
            self.emit("state", &self.state());
        }
    }

    fn recents(&self, recent: Vec<PathBuf>, limit: usize) -> Value {
        let current = self.session.lock().unwrap().root.clone();
        let open: Vec<PathBuf> = self.bridge.windows().iter().filter_map(|w| w.state().folder).collect();
        let missing = current.filter(|root| !recent.iter().any(|path| win::same_path(path, root)));
        let list = missing.into_iter().chain(recent).take(limit).map(|path| {
            let mut entry = named(&path);
            entry["open"] = open.iter().any(|other| win::same_path(other, &path)).into();
            entry
        });
        list.collect()
    }

    /// The project the overlay is on, for the title of VS Code's window.
    pub fn project_name(&self) -> Option<String> {
        self.session.lock().unwrap().root.as_deref().map(|root| named(root)["name"].as_str().unwrap_or_default().to_owned())
    }

    fn hear(self: &Arc<Self>, news: News) {
        match news {
            News::Show => (self.ui)(Ui::Show),
            News::Quit => self.quit(),
            News::State { window, new } => {
                let mut session = self.session.lock().unwrap();
                let folder = window.state().folder;
                let here = |other: &Path| folder.as_deref().is_some_and(|f| win::same_path(f, other));
                if new && session.pending.as_ref().is_some_and(|(path, ..)| here(path)) {
                    let (_, commands, since) = session.pending.take().unwrap();
                    if since.elapsed() < SWITCH {
                        let window = window.clone();
                        // Waits for the user to trust the project, so nobody waits for the answer.
                        std::thread::spawn(move || window.tell("run", json!({ "commands": commands })));
                    }
                }
                // The helper may come while the overlay already works from the caches.
                if session.window.is_none() && session.root.as_deref().is_none_or(here) {
                    session.window = Some(window.clone());
                }
                let ours = session.window.as_ref().is_some_and(|w| w.id == window.id);
                drop(session);
                if ours {
                    self.tell_state();
                }
            }
            News::Gone(id) => {
                let mut session = self.session.lock().unwrap();
                if session.window.as_ref().is_some_and(|w| w.id == id) {
                    session.window = None;
                    session.running = self.code.as_ref().is_some_and(VsCode::is_running);
                    drop(session);
                    self.tell_state();
                }
            }
        }
    }

    // -------------------------------------------------------- the requests

    /// Runs one request of the page. Each runs on a thread of its own.
    pub fn handle(self: &Arc<Self>, name: &str, args: Value) -> Reply {
        let text = |key: &str| args[key].as_str().unwrap_or_default().to_owned();
        let texts = |key: &str| -> Vec<String> { serde_json::from_value(args[key].clone()).unwrap_or_default() };
        let leave = args["leave"] == true;
        let done = |result: Result<(), String>| result.map(|()| Value::Bool(true));
        match name {
            "ready" => (self.ui)(Ui::Ready),
            "leave" => (self.ui)(Ui::Leave(Back::Before)),
            "hidden" => (self.ui)(Ui::Hidden),
            "tree" => return self.tree(&text("stamp")),
            "search" => return done(self.find(serde_json::from_value(args).map_err(|e| e.to_string())?)),
            "open" => {
                let files = serde_json::from_value(args["files"].clone()).map_err(|e| e.to_string())?;
                return done(self.open(files, leave));
            }
            "focus" => return done(self.focus(&text("tab"), leave)),
            "close" => return done(self.close(&texts("tabs"))),
            "create" => return done(self.create(&text("path"), args["directory"] == true, args["open"] == true, leave)),
            "remove" => return done(self.remove(&texts("paths"))),
            "projects" => return Ok(self.recents(self.code()?.recent(usize::MAX), usize::MAX)),
            "pick" => return Ok(self.pick()),
            "switch" => return done(self.switch(Path::new(&text("path")))),
            "forget" => return done(self.forget(Path::new(&text("path")))),
            "settings" => {
                let mut next: Settings = serde_json::from_value(args).map_err(|e| e.to_string())?;
                next.agents.retain(|agent| !agent.command.trim().is_empty());
                next.save(&self.home)?;
                *self.settings.lock().unwrap() = next;
            }
            _ => return Err(format!("Unknown request: {name}")),
        }
        Ok(Value::Bool(true))
    }

    fn root(&self) -> Result<PathBuf, String> {
        self.session.lock().unwrap().root.clone().ok_or_else(|| "No project is open.".into())
    }

    fn window(&self) -> Option<Arc<Window>> {
        self.session.lock().unwrap().window.clone()
    }

    fn tree(&self, known: &str) -> Reply {
        let root = self.root()?;
        let hidden = self.code.as_ref().map(|code| code.excludes(Some(&root), false)).unwrap_or_default();
        let listing = project::list(&root, &project::globs(&hidden))?;
        let stamp = format!("{}:{}", win::plain(&root), listing.stamp());
        if stamp == known {
            return Ok(json!({ "same": true }));
        }
        let project::Listing { files, folders, truncated } = listing;
        Ok(json!({ "root": named(&root)["name"], "stamp": stamp, "files": files, "folders": folders, "truncated": truncated }))
    }

    fn find(&self, query: Query) -> Result<(), String> {
        let (root, code) = (self.root()?, self.code()?);
        let ripgrep = code.ripgrep().ok_or("VS Code's ripgrep was not found, so there is no search in files.")?;
        self.search.run(&ripgrep, &root, &code.excludes(Some(&root), true), &query, |found| self.emit("hits", &found))
    }

    fn open(&self, files: Vec<Place>, leave: bool) -> Result<(), String> {
        let root = self.session.lock().unwrap().root.clone().unwrap_or_default();
        // A tab of a file outside the project comes back with its full path.
        let full = |path: &str| root.join(path.replace('/', "\\"));
        if let Some(gone) = files.iter().map(|f| full(&f.path)).find(|path| !path.exists()) {
            return Err(format!("{} is not there any more.", gone.display()));
        }
        if let Some(window) = self.window() {
            let files: Vec<Value> = files
                .iter()
                .map(|f| json!({ "path": full(&f.path), "line": f.line, "column": f.column, "end": f.end }))
                .collect();
            let args = json!({ "files": files, "leave": leave });
            return self.go(&window, "open", args, leave);
        }
        // Without the helper VS Code takes the files, and the keyboard with them.
        let mut args = vec![root.clone().into_os_string()];
        args.retain(|root| !root.is_empty());
        for file in &files {
            args.push("--goto".into());
            let mut place = full(&file.path).into_os_string();
            if let Some(line) = file.line {
                place.push(format!(":{line}:{}", file.column + 1));
            }
            args.push(place);
        }
        self.launch(args)
    }

    fn launch(&self, args: Vec<std::ffi::OsString>) -> Result<(), String> {
        win::let_others_focus();
        self.code()?.launch(args)?;
        (self.ui)(Ui::Leave(Back::Nowhere));
        Ok(())
    }

    fn focus(&self, tab: &str, leave: bool) -> Result<(), String> {
        let Some(window) = self.window() else {
            return self.open(vec![Place { path: tab.into(), line: None, column: 0, end: 0 }], leave);
        };
        if !window.state().tabs.iter().any(|open| open.id == tab) {
            return Err("That tab is closed already.".into());
        }
        self.go(&window, "focus", json!({ "tab": tab }), leave)
    }

    /// When the user leaves for VS Code, nobody waits until it has opened the file.
    fn go(&self, window: &Window, name: &str, args: Value, leave: bool) -> Result<(), String> {
        if !leave {
            return window.ask(name, args);
        }
        window.tell(name, args)?;
        (self.ui)(Ui::Leave(Back::Code));
        Ok(())
    }

    fn close(&self, ids: &[String]) -> Result<(), String> {
        let window = self.window().ok_or("Only the helper inside VS Code can close tabs, and it does not answer.")?;
        if window.state().tabs.iter().any(|tab| tab.dirty && ids.contains(&tab.id)) {
            // VS Code asks whether to save, so it needs the screen and the keyboard.
            (self.ui)(Ui::Leave(Back::Code));
            return window.tell("close", json!({ "tabs": ids }));
        }
        window.ask("close", json!({ "tabs": ids }))
    }

    fn create(&self, path: &str, directory: bool, open: bool, leave: bool) -> Result<(), String> {
        let full = project::inside(&self.root()?, path)?;
        if full.exists() {
            return Err(format!("{path} is there already."));
        }
        match self.window() {
            Some(window) => window.ask("create", json!({ "path": full, "directory": directory }))?,
            None => project::create(&full, directory)?,
        }
        if open {
            self.open(vec![Place { path: path.into(), line: None, column: 0, end: 0 }], leave)?;
        }
        Ok(())
    }

    fn remove(&self, paths: &[String]) -> Result<(), String> {
        let root = self.root()?;
        let full = paths.iter().map(|path| project::inside(&root, path)).collect::<Result<Vec<_>, _>>()?;
        if full.is_empty() {
            return Ok(());
        }
        match self.window() {
            Some(window) => window.ask("remove", json!({ "paths": full })),
            None => win::recycle(self.overlay.get().copied().unwrap_or(0), &full),
        }
    }

    fn pick(&self) -> Value {
        self.picking.store(true, Ordering::Relaxed);
        let mut dialog = rfd::FileDialog::new().set_title("Open a project folder");
        if let Some(owner) = self.overlay.get() {
            dialog = dialog.set_parent(&Owner(*owner));
        }
        if let Some(parent) = self.root().ok().as_deref().and_then(Path::parent) {
            dialog = dialog.set_directory(parent);
        }
        let picked = dialog.pick_folder();
        self.picking.store(false, Ordering::Relaxed);
        if let Some(overlay) = self.overlay.get() {
            win::focus(*overlay);
        }
        let open = |path: &Path| self.bridge.windows().iter().any(|w| w.state().folder.is_some_and(|f| win::same_path(&f, path)));
        picked.map_or(Value::Null, |path| {
            let mut entry = named(&path);
            entry["open"] = open(&path).into();
            entry
        })
    }

    fn switch(&self, path: &Path) -> Result<(), String> {
        if !path.is_dir() {
            return Err(format!("{} is not there any more.", path.display()));
        }
        let settings = self.settings.lock().unwrap().clone();
        let window = self.window();
        let open = self.bridge.windows().iter().any(|w| w.state().folder.is_some_and(|f| win::same_path(&f, path)));
        win::let_others_focus();
        if let Some(window) = window.as_ref().filter(|_| open) {
            // VS Code goes to the window that has it.
            window.tell("switch", json!({ "path": path, "newWindow": false }))?;
            (self.ui)(Ui::Leave(Back::Nowhere));
            return Ok(());
        }
        if settings.clear_tabs {
            self.code()?.clear_tabs(path)?;
        }
        let commands: Vec<String> =
            settings.agents.iter().filter(|a| a.on).map(|a| a.command.trim().to_owned()).filter(|c| !c.is_empty()).collect();
        self.session.lock().unwrap().pending =
            (!commands.is_empty()).then(|| (path.to_owned(), commands, Instant::now()));
        let Some(window) = window else {
            let own = if settings.new_window { "--new-window" } else { "--reuse-window" };
            return self.launch(vec![own.into(), path.into()]);
        };
        window.tell("switch", json!({ "path": path, "newWindow": settings.new_window }))?;
        (self.ui)(Ui::Leave(if settings.new_window { Back::Nowhere } else { Back::Code }));
        Ok(())
    }

    fn forget(&self, path: &Path) -> Result<(), String> {
        let code = self.code()?;
        match self.bridge.last_used() {
            Some(window) => window.ask("forget", json!({ "path": path })),
            None if code.is_running() => Err("VS Code is open but its helper does not answer, so the project stays in its list.".into()),
            None => code.forget(path),
        }
    }

    /// Installs the helper if it is not there. `again`: the user asked for it.
    pub fn install_helper(self: &Arc<Self>, again: bool) {
        let core = self.clone();
        std::thread::spawn(move || {
            let result = core.code().and_then(|code| helper::install(code, &core.home, again));
            let text = match result {
                Ok(true) if again => "The helper is installed. A VS Code window that does not connect needs a reload.",
                Ok(_) => return,
                Err(error) => &format!("The helper could not be installed in VS Code: {error}"),
            };
            eprintln!("{text}");
            let level = if text.starts_with("The helper is") { rfd::MessageLevel::Info } else { rfd::MessageLevel::Warning };
            rfd::MessageDialog::new().set_level(level).set_title("enderpearl").set_description(text).show();
        });
    }

    pub fn quit(&self) {
        (self.ui)(Ui::Exit);
    }

    pub fn open_settings(&self) {
        let file = settings::file(&self.home);
        if file.exists() || self.settings.lock().unwrap().save(&self.home).is_ok() {
            win::open(&file);
        }
    }
}

/// A window can spell its folder in another way than the list does (f:\ and F:\). The page compares
/// letter by letter, so it gets the one from the list.
fn as_listed(path: PathBuf, list: &[PathBuf]) -> PathBuf {
    list.iter().find(|listed| win::same_path(listed, &path)).cloned().unwrap_or(path)
}

fn named(path: &Path) -> Value {
    let name = path.file_name().map_or_else(|| path.display().to_string(), |name| name.to_string_lossy().into_owned());
    json!({ "path": path, "name": name })
}

/// A tab with its place in the project, when it shows a file of it.
fn describe(tab: &Tab, root: Option<&Path>) -> Value {
    let relative = tab.file.as_deref().zip(root).and_then(|(file, root)| {
        let (text, start) = (file.to_string_lossy(), win::plain(root) + "\\");
        let inside = win::plain(file).starts_with(&start) && text.is_char_boundary(start.len());
        inside.then(|| text[start.len()..].replace('\\', "/"))
    });
    json!({
        "id": tab.id, "label": tab.label, "file": tab.file, "active": tab.active, "dirty": tab.dirty,
        "inside": relative.is_some(), "path": relative,
    })
}

struct Owner(isize);

mod handles {
    use wry::raw_window_handle::*;

    impl HasWindowHandle for super::Owner {
        fn window_handle(&self) -> Result<WindowHandle<'_>, HandleError> {
            let window = std::num::NonZeroIsize::new(self.0).ok_or(HandleError::Unavailable)?;
            Ok(unsafe { WindowHandle::borrow_raw(RawWindowHandle::Win32(Win32WindowHandle::new(window))) })
        }
    }

    impl HasDisplayHandle for super::Owner {
        fn display_handle(&self) -> Result<DisplayHandle<'_>, HandleError> {
            Ok(DisplayHandle::windows())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_open_project_is_found_in_the_list() {
        let list = [r"F:\Beacon", r"F:\Dự án"].map(PathBuf::from);
        assert_eq!(as_listed(r"f:\beacon".into(), &list), list[0]);
        assert_eq!(as_listed(r"f:\dự án".into(), &list), list[1]);
        assert_eq!(as_listed(r"f:\new".into(), &list), PathBuf::from(r"f:\new"));
    }

    #[test]
    fn a_tab_knows_its_place_in_the_project() {
        let place = |file: &str| {
            let tab = Tab { file: Some(file.into()), ..Tab::default() };
            describe(&tab, Some(Path::new(r"F:\Dự án")))["path"].as_str().map(str::to_owned)
        };
        assert_eq!(place(r"f:\Dự án\Src\Tệp.rs").as_deref(), Some("Src/Tệp.rs"));
        assert_eq!(place(r"f:\Dự án khác\x.rs"), None);
        assert_eq!(describe(&Tab::default(), None)["inside"], false);
    }
}
