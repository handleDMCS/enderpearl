//! What the page can ask for, and what it is told. Nothing here touches the window or the page
//! itself: that is src/app, which these functions reach through `Ui`.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Deserialize;
use serde_json::{Value, json};

use crate::bridge::{Bridge, News, State, Window};
use crate::git::{self, Git, Repositories};
use crate::preview::{self, Preview};
use crate::search::{Query, Search};
use crate::settings::{self, Settings};
use crate::vscode::{Tab, VsCode, folder_args};
use crate::{helper, project, sys, wsl};

/// How many recent projects there are to pick from. A search finds the older ones too.
const RECENT: usize = 10;

/// Where the keyboard goes when the overlay closes.
#[derive(Clone, Debug, PartialEq)]
pub enum Back {
    /// To the window that had it before.
    Before,
    /// To the window of VS Code that enderpearl works with.
    Code,
    /// To the window that shows this project, which may have yet to open. On Windows it comes by itself.
    Project(String),
    /// Another window has it already.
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
    /// A dialog opens, and is closed again. The one of Windows opens above the overlay by itself.
    Dialog(#[cfg_attr(windows, expect(dead_code))] bool),
    #[cfg(windows)]
    Menu(tray_icon::menu::MenuId),
    Exit,
}

type Reply = Result<Value, String>;

struct Target {
    root: PathBuf,
    window: Option<Arc<Window>>,
}

/// What the overlay shows at the moment.
#[derive(Default)]
struct Session {
    /// The helper of the window it works with. None: only VS Code's caches are there.
    window: Option<Arc<Window>>,
    root: Option<PathBuf>,
    running: bool,
    visible: bool,
    revision: u64,
    open: Vec<PathBuf>,
    watcher: Option<project::Watching>,
}

pub struct Core {
    pub home: PathBuf,
    pub code: Option<VsCode>,
    pub settings: Mutex<Settings>,
    /// The overlay's window, once there is one: it owns the dialogs. Only on Windows.
    pub overlay: std::sync::OnceLock<isize>,
    /// A dialog of this program is open, which takes the keyboard from the overlay.
    pub picking: AtomicBool,
    bridge: Arc<Bridge>,
    search: Search,
    repositories: Repositories,
    /// The picture in the preview, and its kind.
    pub pictured: Mutex<(&'static str, Vec<u8>)>,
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
            repositories: Repositories::load(&home),
            pictured: Mutex::default(),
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
        self.bridge.serve(&helper::pipe_name(&self.home), move |news| core.hear(news))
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
        let code = self.code.as_ref();
        let recent = code.map(|code| code.recent(RECENT)).unwrap_or_default();
        // A helper can connect or go away while we read the list.
        let mut session = self.session.lock().unwrap();
        let window = self.bridge.last_used();
        let running = window.is_some() || code.is_some_and(VsCode::is_running);
        let root = match &window {
            Some(window) => window.folder(),
            None => code.filter(|_| running).and_then(VsCode::last_folder).or_else(|| recent.first().cloned()),
        };
        self.watch(&mut session, root.map(|root| as_listed(root, &recent)));
        session.open = self.open_folders();
        (session.window, session.running, session.visible) = (window, running, true);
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

    fn watch(self: &Arc<Self>, session: &mut Session, root: Option<PathBuf>) {
        if session.watcher.is_some() && session.root == root {
            return;
        }
        session.root = root.filter(|path| wsl::asleep(path).is_none() && path.is_dir());
        session.watcher = session.root.as_ref().and_then(|root| {
            let core = Arc::downgrade(self);
            let folder = root.clone();
            project::watch(root, move |changes| {
                if let Some(core) = core.upgrade() {
                    core.emit("files", &json!({ "root": folder, "tree": changes.tree, "paths": changes.paths }));
                }
            })
        });
    }

    fn open_folders(&self) -> Vec<PathBuf> {
        self.bridge.windows().iter().filter_map(|w| w.folder()).collect()
    }

    /// The overlay is gone: nothing needs to be watched or searched for it.
    pub fn end(&self) {
        let mut session = self.session.lock().unwrap();
        session.visible = false;
        session.watcher = None;
        drop(session);
        self.search.stop();
        *self.pictured.lock().unwrap() = Default::default();
    }

    /// The part of the state that changes while the overlay is open.
    fn state(&self) -> Value {
        let mut session = self.session.lock().unwrap();
        // Number snapshots before reading tabs. A slow cache read can finish after the helper connects.
        session.revision += 1;
        let (revision, open) = (session.revision, session.open.clone());
        let (live, root, running) = (session.window.as_ref().map(|w| w.state()), session.root.clone(), session.running);
        drop(session);
        let code = if live.is_some() { "live" } else if running { "cached" } else { "closed" };
        let State { tabs, terminals, .. } = live.unwrap_or_else(|| State {
            tabs: self.code.as_ref().zip(root.as_ref()).map(|(code, root)| code.tabs(root)).unwrap_or_default(),
            ..State::default()
        });
        let tabs: Vec<Value> = tabs.iter().map(|tab| describe(tab, root.as_deref())).collect();
        json!({ "revision": revision, "openFolders": open, "project": root.as_deref().map(named), "tabs": tabs, "terminals": terminals, "code": code })
    }

    fn tell_state(&self) {
        if self.session.lock().unwrap().visible {
            self.emit("state", &self.state());
        }
    }

    fn recents(&self, recent: Vec<PathBuf>, limit: usize) -> Value {
        let current = self.session.lock().unwrap().root.clone();
        let open = self.open_folders();
        let missing = current.filter(|root| !recent.iter().any(|path| sys::same_path(path, root)));
        let list = missing.into_iter().chain(recent).take(limit).map(|path| {
            let mut entry = named(&path);
            entry["open"] = open.iter().any(|other| sys::same_path(other, &path)).into();
            entry
        });
        list.collect()
    }

    /// The project the overlay is on, for the title of VS Code's window.
    pub fn project_name(&self) -> Option<String> {
        self.session.lock().unwrap().root.as_deref().map(title)
    }

    fn hear(self: &Arc<Self>, news: News) {
        match news {
            News::Show => (self.ui)(Ui::Show),
            News::Quit => self.quit(),
            News::State { window, new } => {
                let mut session = self.session.lock().unwrap();
                let folder = window.folder();
                let here = |other: &Path| folder.as_deref().is_some_and(|f| sys::same_path(f, other));
                if !session.visible {
                    return;
                }
                let open = self.open_folders();
                let changed = open != session.open;
                session.open = open;
                // The helper may come while the overlay already works from the caches.
                if session.window.is_none() && (session.root.as_deref().is_none_or(here) || (new && self.bridge.windows().len() == 1)) {
                    session.window = Some(window.clone());
                }
                session.running = true;
                let ours = session.window.as_ref().is_some_and(|w| w.id == window.id);
                if ours && !session.root.as_deref().is_some_and(here) && session.root != folder {
                    self.watch(&mut session, folder);
                }
                drop(session);
                if ours || changed {
                    self.tell_state();
                }
            }
            News::Gone(id) => {
                let mut session = self.session.lock().unwrap();
                if !session.visible {
                    return;
                }
                session.open = self.open_folders();
                if session.window.as_ref().is_some_and(|w| w.id == id) {
                    // A replacement helper can have arrived before this one disconnected.
                    session.window = self.bridge.windows().into_iter().find(|w| match (w.folder(), &session.root) {
                        (Some(folder), Some(root)) => sys::same_path(&folder, root),
                        (folder, root) => &folder == root,
                    });
                }
                session.running = !self.bridge.windows().is_empty() || self.code.as_ref().is_some_and(VsCode::is_running);
                drop(session);
                self.tell_state();
            }
        }
    }

    // -------------------------------------------------------- the requests

    /// Runs one request of the page. Each runs on a thread of its own.
    pub fn handle(self: &Arc<Self>, name: &str, args: Value, project: Option<&str>) -> Reply {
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
                return done(self.open(&self.target(project)?, files, leave));
            }
            "focus" => return done(self.focus(&self.target(project)?, &text("tab"), leave)),
            "close" => return done(self.close(&self.target(project)?, &texts("tabs"))),
            "create" => return done(self.create(&self.target(project)?, &text("path"), args["directory"] == true, args["open"] == true, leave)),
            "remove" => return done(self.remove(&self.target(project)?, &texts("paths"))),
            "projects" => return Ok(self.projects(&text("scan"))),
            "preview" => return self.preview(&text("path"), args["line"].as_u64().map(|line| line as usize)),
            "about" => return Ok(about(Path::new(&text("path")))),
            "commits" => return self.git(Path::new(&text("path"))).and_then(|(git, path)| git::commits(&git, &path)),
            "fresh" => return Ok(self.is_fresh(Path::new(&text("path"))).into()),
            "init" => return self.git(Path::new(&text("path"))).and_then(|(git, path)| git.run(&path, &["init"])).map(Value::from),
            "pick" => return Ok(self.pick(&text("folder"))),
            "room" => return Ok(self.room(&text("folder"), &text("name"))),
            "make" => return self.make(&text("folder"), &text("name"), args["readme"] == true, args["init"] == true),
            "switch" => return done(self.switch(&self.target(project)?, Path::new(&text("path")), args["focusOnly"] == true)),
            "forget" => return done(self.forget(Path::new(&text("path")))),
            "settings" => {
                let mut next: Settings = serde_json::from_value(args).map_err(|e| e.to_string())?;
                next.agents.retain(|agent| !agent.command.trim().is_empty());
                next.git.retain(|git| !git.command.trim().is_empty());
                next.save(&self.home)?;
                *self.settings.lock().unwrap() = next;
            }
            _ => return Err(format!("Unknown request: {name}")),
        }
        Ok(Value::Bool(true))
    }

    /// All projects: those VS Code remembers, then the repositories of the ticked gits. `scan`: look for
    /// new ones, "all" with every ticked git, "due" with those whose last scan is old. The page hears
    /// of each batch.
    fn projects(self: &Arc<Self>, scan: &str) -> Value {
        let gits = self.settings.lock().unwrap().git.clone();
        let jobs = if scan.is_empty() { vec![] } else { self.repositories.due(&gits, scan == "all") };
        if !jobs.is_empty() {
            let core = self.clone();
            std::thread::spawn(move || core.repositories.scan(jobs, || core.emit("projects", &core.projects(""))));
        }
        let recent = self.code.as_ref().map(|code| code.recent(usize::MAX)).unwrap_or_default();
        let known: std::collections::HashSet<String> = recent.iter().map(|path| sys::plain(path)).collect();
        let mut list = self.recents(recent, usize::MAX);
        let open = self.open_folders();
        for path in self.repositories.list(&gits) {
            if known.contains(&sys::plain(&path)) {
                continue;
            }
            let mut entry = named(&path);
            entry["open"] = open.iter().any(|other| sys::same_path(other, &path)).into();
            entry["found"] = true.into();
            list.as_array_mut().unwrap().push(entry);
        }
        json!({ "list": list, "git": self.repositories.sources(&gits) })
    }

    /// The git for a folder. Not for one in WSL while that does not run.
    fn git(&self, folder: &Path) -> Result<(Git, PathBuf), String> {
        if let Some(distro) = wsl::asleep(folder) {
            return Err(format!("{distro} is not running."));
        }
        let git = Git::for_folder(&self.settings.lock().unwrap().git, folder);
        Ok((git.ok_or("No git in the list works in this folder.")?, folder.to_owned()))
    }

    /// Whether this folder is about to become a project, and git can start in it: VS Code has never had
    /// it, and it is in no repository.
    fn is_fresh(&self, folder: &Path) -> bool {
        let git = Git::for_folder(&self.settings.lock().unwrap().git, folder).is_some();
        let known = || self.code.as_ref().is_some_and(|code| code.recent(usize::MAX).iter().any(|path| sys::same_path(path, folder)));
        git && wsl::place(folder).is_none() && !git::is_in_repository(folder) && !known()
    }

    /// Of a tab that shows a file of no project the path is a full one.
    fn preview(&self, path: &str, line: Option<usize>) -> Reply {
        let root = self.session.lock().unwrap().root.clone().unwrap_or_default();
        let file = root.join(sys::native(path));
        if let Some(distro) = wsl::asleep(&file) {
            return Err(format!("{distro} is not running."));
        }
        Ok(match preview::file(&file, line)? {
            Preview::Text { from, lines, more } => json!({ "from": from, "lines": lines, "more": more }),
            Preview::Picture { kind, bytes } => {
                *self.pictured.lock().unwrap() = (kind, bytes);
                json!({ "picture": true })
            }
            Preview::Nothing(why) => json!({ "nothing": why }),
        })
    }

    fn root(&self) -> Result<PathBuf, String> {
        let root = self.session.lock().unwrap().root.clone().ok_or("No project is open.")?;
        if let Some(distro) = wsl::asleep(&root) {
            return Err(format!("{distro} is not running."));
        }
        Ok(root)
    }

    // A relative path belongs to the project on screen when the user chose it.
    fn target(&self, project: Option<&str>) -> Result<Target, String> {
        let session = self.session.lock().unwrap();
        if !session.visible || project.map(Path::new) != session.root.as_deref() {
            return Err("The project has changed. Choose again.".into());
        }
        Ok(Target { root: session.root.clone().unwrap_or_default(), window: session.window.clone() })
    }

    fn tree(&self, known: &str) -> Reply {
        let root = self.root()?;
        let hidden = self.code.as_ref().map(|code| code.excludes(Some(&root), false)).unwrap_or_default();
        let listing = project::list(&root, &project::globs(&hidden))?;
        let stamp = format!("{}:{}", sys::plain(&root), listing.stamp());
        if stamp == known {
            return Ok(json!({ "same": true }));
        }
        let project::Listing { files, folders, truncated } = listing;
        Ok(json!({ "root": named(&root)["name"], "stamp": stamp, "files": files, "folders": folders, "truncated": truncated }))
    }

    fn find(&self, query: Query) -> Result<(), String> {
        if query.query.trim().is_empty() {
            self.search.cancel_older(query.serial);
            return Ok(());
        }
        let (root, code) = (self.root()?, self.code()?);
        let ripgrep = code.ripgrep().ok_or("VS Code's ripgrep was not found, so there is no search in files.")?;
        self.search.run(&ripgrep, &root, &code.excludes(Some(&root), true), &query, |found| self.emit("hits", &found))
    }

    fn open(&self, target: &Target, files: Vec<Place>, leave: bool) -> Result<(), String> {
        let root = &target.root;
        if root.as_os_str().is_empty() && files.iter().any(|file| !Path::new(&file.path).is_absolute()) {
            return Err("No project is open.".into());
        }
        // A tab of a file outside the project comes back with its full path.
        let full = |path: &str| root.join(sys::native(path));
        if let Some(gone) = files.iter().map(|f| full(&f.path)).find(|path| !path.exists()) {
            return Err(format!("{} is not there any more.", gone.display()));
        }
        if let Some(window) = &target.window {
            let files: Vec<Value> = files
                .iter()
                .map(|f| json!({ "path": full(&f.path), "line": f.line, "column": f.column, "end": f.end }))
                .collect();
            let args = json!({ "files": files, "leave": leave });
            return self.go(window, "open", args, leave);
        }
        // Without the helper VS Code takes the files, and the keyboard with them. For those in WSL it
        // wants the distro once, and then their paths there.
        let mut args = vec![];
        if let Some(place) = wsl::place(root) {
            args.extend(["--remote".into(), format!("wsl+{}", place.distro).into()]);
        }
        let own = |path: PathBuf| wsl::place(&path).map_or_else(|| path.into_os_string(), |place| place.path.into());
        args.extend((!root.as_os_str().is_empty()).then(|| own(root.clone())));
        for file in &files {
            args.push("--goto".into());
            let mut place = own(full(&file.path));
            if let Some(line) = file.line {
                place.push(format!(":{line}:{}", file.column + 1));
            }
            args.push(place);
        }
        self.launch(args, root)
    }

    fn launch(&self, args: Vec<std::ffi::OsString>, project: &Path) -> Result<(), String> {
        sys::let_others_focus();
        self.code()?.launch(args)?;
        (self.ui)(Ui::Leave(Back::Project(title(project))));
        Ok(())
    }

    fn focus(&self, target: &Target, tab: &str, leave: bool) -> Result<(), String> {
        let Some(window) = &target.window else {
            return self.open(target, vec![Place { path: tab.into(), line: None, column: 0, end: 0 }], leave);
        };
        if !window.state().tabs.iter().any(|open| open.id == tab) {
            return Err("That tab is closed already.".into());
        }
        self.go(window, "focus", json!({ "tab": tab }), leave)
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

    fn close(&self, target: &Target, ids: &[String]) -> Result<(), String> {
        let window = target.window.as_ref().ok_or("Only the helper inside VS Code can close tabs, and it does not answer.")?;
        if window.state().tabs.iter().any(|tab| tab.dirty && ids.contains(&tab.id)) {
            // VS Code asks whether to save, so it needs the screen and the keyboard.
            (self.ui)(Ui::Leave(Back::Code));
            return window.tell("close", json!({ "tabs": ids }));
        }
        window.ask("close", json!({ "tabs": ids }))
    }

    fn create(&self, target: &Target, path: &str, directory: bool, open: bool, leave: bool) -> Result<(), String> {
        let full = project::inside(&target.root, path)?;
        if full.exists() {
            return Err(format!("{path} is there already."));
        }
        match &target.window {
            Some(window) => window.ask("create", json!({ "path": full, "directory": directory }))?,
            None => project::create(&full, directory)?,
        }
        if open {
            self.open(target, vec![Place { path: path.into(), line: None, column: 0, end: 0 }], leave)?;
        }
        Ok(())
    }

    fn remove(&self, target: &Target, paths: &[String]) -> Result<(), String> {
        let full = paths.iter().map(|path| project::inside(&target.root, path)).collect::<Result<Vec<_>, _>>()?;
        if full.is_empty() {
            return Ok(());
        }
        match &target.window {
            Some(window) => window.ask("remove", json!({ "paths": full })),
            None => sys::recycle(self.overlay.get().copied().unwrap_or(0), &full),
        }
    }

    /// Whether a new project can go there, and whether git can start in it: "free", "inside" a repository
    /// already, or "none" in the list for this folder.
    fn room(&self, folder: &str, name: &str) -> Value {
        let path = match newcomer(folder, name) {
            Ok(path) => path,
            Err(problem) => return json!({ "problem": problem }),
        };
        let git = match Git::for_folder(&self.settings.lock().unwrap().git, &path) {
            None => "none",
            Some(_) if git::is_in_repository(&path) => "inside",
            Some(_) => "free",
        };
        json!({ "path": path, "git": git })
    }

    fn make(&self, folder: &str, name: &str, readme: bool, init: bool) -> Reply {
        let path = newcomer(folder, name)?;
        let git = if init { Some(self.git(&path)?) } else { None };
        project::begin(&path, readme, || git.map_or(Ok(()), |(git, path)| git.run(&path, &["init"]).map(drop)))?;
        Ok(named(&path))
    }

    /// Asks for a folder with the dialog of the system. `from`: the one a new project goes in so far.
    fn pick(&self, from: &str) -> Value {
        let title = if from.is_empty() { "Open a project folder" } else { "Choose the folder that the new project goes in" };
        let from = Some(PathBuf::from(from)).filter(|from| from.is_absolute() && wsl::asleep(from).is_none());
        let start = from.or_else(|| self.root().ok()?.parent().map(Path::to_owned));
        self.picking.store(true, Ordering::Relaxed);
        (self.ui)(Ui::Dialog(true));
        let picked = sys::pick_folder(self.overlay.get().copied().unwrap_or(0), title, start);
        self.picking.store(false, Ordering::Relaxed);
        (self.ui)(Ui::Dialog(false));
        let open = |path: &Path| self.bridge.windows().iter().any(|w| w.state().folder.is_some_and(|f| sys::same_path(&f, path)));
        picked.map_or(Value::Null, |path| {
            let mut entry = named(&path);
            entry["open"] = open(&path).into();
            entry
        })
    }

    fn switch(&self, target: &Target, path: &Path, focus_only: bool) -> Result<(), String> {
        // VS Code itself finds out about one in WSL, when it has started that.
        if wsl::place(path).is_none() && !path.is_dir() {
            return Err(format!("{} is not there any more.", path.display()));
        }
        let settings = self.settings.lock().unwrap().clone();
        let window = &target.window;
        let open = self.bridge.windows().into_iter().find(|w| w.folder().is_some_and(|f| sys::same_path(&f, path)));
        sys::let_others_focus();
        if let Some(other) = open {
            // VS Code goes to the window that has it.
            window.as_ref().unwrap_or(&other).tell("switch", json!({ "path": path, "newWindow": false }))?;
            (self.ui)(Ui::Leave(Back::Project(title(path))));
            return Ok(());
        }
        if focus_only {
            // The user never saw the card about closing tabs and starting terminals.
            return Err("That window just closed. Pick the project again to open it.".into());
        }
        let clear = settings.clear_tabs && self.code()?.clear_tabs(path)?;
        let commands: Vec<String> =
            settings.agents.iter().filter(|a| a.on).map(|a| a.command.trim().to_owned()).filter(|c| !c.is_empty()).collect();
        helper::leave(&self.home, path, &commands, clear)?;
        let Some(window) = window else {
            let own = if settings.new_window { "--new-window" } else { "--reuse-window" };
            return self.launch(std::iter::once(own.into()).chain(folder_args(path)).collect(), path);
        };
        window.tell("switch", json!({ "path": path, "newWindow": settings.new_window }))?;
        (self.ui)(Ui::Leave(if settings.new_window { Back::Project(title(path)) } else { Back::Code }));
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
            sys::tell(text, if text.starts_with("The helper is") { sys::Level::Info } else { sys::Level::Warning });
        });
    }

    pub fn quit(&self) {
        (self.ui)(Ui::Exit);
    }

    pub fn open_settings(&self) {
        let file = settings::file(&self.home);
        if file.exists() || self.settings.lock().unwrap().save(&self.home).is_ok() {
            sys::open(&file);
        }
    }
}

/// A window can spell its folder in another way than the list does (f:\ and F:\). The page compares
/// letter by letter, so it gets the one from the list.
fn as_listed(path: PathBuf, list: &[PathBuf]) -> PathBuf {
    list.iter().find(|listed| sys::same_path(listed, &path)).cloned().unwrap_or(path)
}

/// The folder that a new project will be, as the user has typed where it goes. Not in WSL for now.
fn newcomer(folder: &str, name: &str) -> Result<PathBuf, String> {
    let folder = PathBuf::from(sys::native(folder.trim()));
    // As a shell has it. Windows does not know it.
    let folder = match folder.strip_prefix("~") {
        Ok(rest) if !cfg!(windows) => std::env::home_dir().unwrap_or_default().join(rest),
        _ => folder,
    };
    if wsl::place(&folder).is_some() {
        return Err("New projects cannot be made in WSL for now.".into());
    }
    project::room(&folder, name.trim())
}

/// What VS Code calls a project, also in the title of its window.
fn title(path: &Path) -> String {
    path.file_name().map_or_else(|| path.display().to_string(), |name| name.to_string_lossy().into_owned())
}

fn named(path: &Path) -> Value {
    json!({ "path": path, "name": title(path) })
}

/// A tab with its place in the project, when it shows a file of it.
fn describe(tab: &Tab, root: Option<&Path>) -> Value {
    let relative = tab.file.as_deref().zip(root).and_then(|(file, root)| {
        let (text, start) = (file.to_string_lossy(), format!("{}{}", sys::plain(root), sys::SLASH));
        let inside = sys::plain(file).starts_with(&start) && text.is_char_boundary(start.len());
        inside.then(|| sys::slashed(&text[start.len()..]))
    });
    json!({
        "id": tab.id, "label": tab.label, "file": tab.file, "active": tab.active, "dirty": tab.dirty,
        "inside": relative.is_some(), "path": relative,
    })
}

/// What a project says about itself: its README, or that it is in WSL, which sleeps.
fn about(project: &Path) -> Value {
    match wsl::asleep(project) {
        Some(distro) => json!({ "asleep": distro }),
        None => json!({ "readme": preview::readme(project) }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_reconnecting_helper_keeps_the_right_project_and_tabs() {
        use std::io::Write;
        let home = std::env::temp_dir().join(format!("enderpearl-live-{}", std::process::id()));
        let (first, second) = (home.join("first"), home.join("second"));
        std::fs::create_dir_all(&first).unwrap();
        std::fs::create_dir_all(&second).unwrap();
        let (send, events) = std::sync::mpsc::channel();
        let core = Core::new(home.clone(), Settings::default(), move |event| {
            if let Ui::Script(script) = event {
                let _ = send.send(script);
            }
        });
        core.listen().unwrap();
        core.session.lock().unwrap().visible = true;
        let connect = || {
            sys::connect(&helper::pipe_name(&home)).unwrap()
        };
        let report = |pipe: &mut sys::Line, folder: &Path, id: &str| {
            writeln!(pipe, "{}", json!({ "state": { "folder": folder, "tabs": [{ "id": id }] } })).unwrap();
        };
        let next = || {
            let script = events.recv_timeout(Duration::from_secs(5)).unwrap();
            let data = script.strip_prefix("ender.emit(\"state\", ").unwrap().strip_suffix(')').unwrap();
            serde_json::from_str::<Value>(data).unwrap()
        };
        let mut old = connect();
        report(&mut old, &first, "a");
        assert_eq!(next()["project"]["path"], json!(first));
        let mut new = connect();
        report(&mut new, &first, "b");
        assert_eq!(next()["tabs"][0]["id"], "a");
        drop(old);
        let live = next();
        assert_eq!(live["code"], "live");
        assert_eq!(live["tabs"][0]["id"], "b");
        report(&mut new, &second, "c");
        let changed = next();
        assert_eq!(changed["project"]["path"], json!(second));
        assert_eq!(changed["openFolders"], json!([second]));
        assert!(core.target(first.to_str()).is_err());
        let target = core.target(second.to_str()).unwrap();
        assert!(core.switch(&target, &first, true).unwrap_err().contains("closed"));
        let left = home.join("start.json");
        assert!(!left.exists());
        // What was ticked waits for the helper of the project before the window is told to switch.
        *core.settings.lock().unwrap() = Settings { clear_tabs: false, ..Settings::default() };
        core.settings.lock().unwrap().agents[0].on = true;
        core.switch(&target, &first, false).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&std::fs::read_to_string(&left).unwrap()).unwrap()["commands"], json!(["claude"]));
        core.settings.lock().unwrap().agents[0].on = false;
        core.switch(&target, &first, false).unwrap();
        assert!(!left.exists(), "nothing is ticked any more");
        core.end();
        drop(new);
        std::fs::remove_dir_all(home).unwrap();
    }

    /// With the git of this computer, where there is one.
    #[test]
    fn a_new_project_is_made_with_what_was_ticked_or_not_at_all() {
        let home = std::env::temp_dir().join(format!("enderpearl-make-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let core = Core::new(home.clone(), Settings::default(), |_| {});
        let ask = |name: &str, args: Value| core.handle(name, args, None);
        let folder = sys::slashed(home.to_str().unwrap());
        let room = |name: &str| ask("room", json!({ "folder": folder, "name": name })).unwrap();
        assert_eq!(room(" pawn "), json!({ "path": home.join("pawn"), "git": "free" }));
        assert!(room("a|b")["problem"].is_string());
        if cfg!(windows) {
            let in_wsl = json!({ "folder": "//wsl.localhost/no-such-distro/home", "name": "a" });
            assert!(ask("room", in_wsl.clone()).unwrap()["problem"].as_str().unwrap().contains("WSL"));
            assert!(ask("make", in_wsl).unwrap_err().contains("WSL"));
        } else {
            let at_home = std::env::home_dir().unwrap().join("no such project");
            assert_eq!(ask("room", json!({ "folder": "~/", "name": "no such project" })).unwrap()["path"], json!(at_home));
        }
        let plain = ask("make", json!({ "folder": folder, "name": "plain" })).unwrap();
        assert_eq!(plain, json!({ "path": home.join("plain"), "name": "plain" }));
        assert_eq!(std::fs::read_dir(home.join("plain")).unwrap().count(), 0);
        assert!(room("plain")["problem"].as_str().unwrap().ends_with("is there already."));
        if Git::new("git").unwrap().run(&home, &["--version"]).is_ok() {
            ask("make", json!({ "folder": folder, "name": "pawn", "readme": true, "init": true })).unwrap();
            assert!(home.join("pawn/.git").is_dir() && home.join("pawn/README.md").is_file());
            let inner = ask("room", json!({ "folder": home.join("pawn"), "name": "part" })).unwrap();
            assert_eq!(inner["git"], "inside");
        }
        core.settings.lock().unwrap().git[0].command = "no-such-git".into();
        let error = ask("make", json!({ "folder": folder, "name": "late", "readme": true, "init": true })).unwrap_err();
        assert!(error.contains("did not start"), "{error}");
        assert!(!home.join("late").exists());
        core.settings.lock().unwrap().git.clear();
        assert_eq!(room("late")["git"], "none");
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn the_open_project_is_found_in_the_list() {
        let list = [r"F:\Beacon", r"F:\Dự án", "/home/me/Beacon"].map(PathBuf::from);
        if cfg!(windows) {
            assert_eq!(as_listed(r"f:\beacon".into(), &list), list[0]);
            assert_eq!(as_listed(r"f:\dự án".into(), &list), list[1]);
        } else {
            assert_eq!(as_listed("/home/me/Beacon/".into(), &list), list[2]);
            assert_eq!(as_listed("/home/me/beacon".into(), &list), PathBuf::from("/home/me/beacon"));
        }
        assert_eq!(as_listed(r"f:\new".into(), &list), PathBuf::from(r"f:\new"));
    }

    #[test]
    fn a_tab_knows_its_place_in_the_project() {
        let (root, inside, beside) = if cfg!(windows) {
            (r"F:\Dự án", r"f:\Dự án\Src\Tệp.rs", r"f:\Dự án khác\x.rs")
        } else {
            ("/home/me/Dự án", "/home/me/Dự án/Src/Tệp.rs", "/home/me/Dự án khác/x.rs")
        };
        let place = |file: &str| {
            let tab = Tab { file: Some(file.into()), ..Tab::default() };
            describe(&tab, Some(Path::new(root)))["path"].as_str().map(str::to_owned)
        };
        assert_eq!(place(inside).as_deref(), Some("Src/Tệp.rs"));
        assert_eq!(place(beside), None);
        assert_eq!(describe(&Tab::default(), None)["inside"], false);
    }
}
