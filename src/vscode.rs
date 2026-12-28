//! What VS Code keeps on disk, and how to start it. Everything here works without the helper.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde_json::Value;

use crate::sys::{self, plain, same_path};
use crate::wsl;

const EDITORS: &str = "memento/workbench.parts.editor";
const RECENTS: &str = "history.recentlyOpenedPathsList";

pub struct VsCode {
    pub exe: PathBuf,
    user_data: PathBuf,
    /// What newer versions share between all their profiles, the recent projects too.
    shared: PathBuf,
    /// Options that every start needs: for a test, a user data folder of its own.
    options: Vec<String>,
}

/// A tab as VS Code has it.
#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize, PartialEq)]
#[serde(default)]
pub struct Tab {
    pub id: String,
    pub label: String,
    pub file: Option<PathBuf>,
    pub active: bool,
    pub dirty: bool,
}

fn var(name: &str) -> Option<PathBuf> {
    std::env::var_os(name).map(PathBuf::from)
}

/// Where the program itself can be, and its folder "Code" in the settings of all programs.
#[cfg(windows)]
fn places() -> (Vec<PathBuf>, Option<PathBuf>) {
    let installed = [
        var("LOCALAPPDATA").map(|p| p.join(r"Programs\Microsoft VS Code\Code.exe")),
        var("ProgramFiles").map(|p| p.join(r"Microsoft VS Code\Code.exe")),
    ];
    let on_path = std::env::var_os("PATH").unwrap_or_default();
    // The folder on the PATH holds code.cmd; the program is one level up.
    let on_path = std::env::split_paths(&on_path).filter(|p| p.join("code.cmd").is_file()).map(|p| p.join(r"..\Code.exe"));
    (installed.into_iter().flatten().chain(on_path).collect(), var("APPDATA").map(|p| p.join("Code")))
}

/// The packages of Microsoft and of the AUR. What is on the PATH is a script that starts one of them.
#[cfg(not(windows))]
fn places() -> (Vec<PathBuf>, Option<PathBuf>) {
    let settings = var("XDG_CONFIG_HOME").unwrap_or_else(|| sys::home().join(".config"));
    (["/usr/share/code/code", "/opt/visual-studio-code/code"].map(PathBuf::from).into(), Some(settings.join("Code")))
}

impl VsCode {
    pub fn find() -> Option<VsCode> {
        let (installed, settings) = places();
        let exe = installed.into_iter().find(|p| p.is_file())?;
        let exe = std::path::absolute(exe).ok()?;

        let own = var("ENDERPEARL_USER_DATA_DIR");
        let home = var(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).unwrap_or_default();
        let shared = own.as_ref().map_or_else(|| home.join(".vscode-shared"), |dir| dir.join("shared"));
        let mut options = Vec::new();
        if let Some(dir) = &own {
            options.push(format!("--user-data-dir={}", dir.display()));
            // Without it a test would write into the recent projects of the real one.
            options.push(format!("--shared-data-dir={}", shared.display()));
        }
        if let Some(dir) = var("ENDERPEARL_EXTENSIONS_DIR") {
            options.push(format!("--extensions-dir={}", dir.display()));
        }
        let user_data = own.or(settings)?;
        Some(VsCode { exe, user_data, shared, options })
    }

    pub fn is_running(&self) -> bool {
        // Its main process keeps its number in this file, one per profile, until it ends.
        let process = std::fs::read_to_string(self.user_data.join("code.lock")).ok().and_then(|id| id.trim().parse().ok());
        process.and_then(sys::program).is_some_and(|program| same_path(&program, &self.exe))
    }

    /// The ripgrep that VS Code's own search runs. Newer versions on Windows keep their files in a folder
    /// named after the build, and newer ones everywhere have ripgrep for each system.
    pub fn ripgrep(&self) -> Option<PathBuf> {
        let (system, rg) = if cfg!(windows) { ("win32", "rg.exe") } else { ("linux", "rg") };
        let arch = if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" };
        let own = ["ripgrep/bin".to_owned(), format!("ripgrep-universal/bin/{system}-{arch}")];
        let base = self.exe.parent()?;
        let builds = std::fs::read_dir(base).ok()?.flatten().map(|e| e.path());
        std::iter::once(base.to_path_buf())
            .chain(builds)
            .flat_map(|dir| ["node_modules", "node_modules.asar.unpacked"].map(|p| dir.join("resources/app").join(p).join("@vscode")))
            .flat_map(|dir| own.clone().map(|p| dir.join(p).join(rg)))
            .find(|p| p.is_file())
    }

    /// Hands arguments to VS Code: the running one takes them, or a new one starts.
    pub fn launch(&self, args: impl IntoIterator<Item = impl AsRef<std::ffi::OsStr>>) -> Result<(), String> {
        let mut command = sys::detached(&self.exe);
        clean(&mut command).args(&self.options).args(args);
        sys::start(&mut command).map_err(|e| format!("VS Code did not start: {e}"))
    }

    /// Installs a packed extension with VS Code's command line, and waits for it.
    pub fn install(&self, vsix: &Path) -> Result<(), String> {
        let cli = self.exe.with_file_name(if cfg!(windows) { r"bin\code.cmd" } else { "bin/code" });
        let mut command = Command::new(cli);
        clean(&mut command).args(&self.options).arg("--install-extension").arg(vsix).arg("--force");
        command.stdout(Stdio::piped()).stderr(Stdio::piped());
        let output = sys::quiet(&mut command).output().map_err(|e| e.to_string())?;
        if output.status.success() {
            return Ok(());
        }
        let error = String::from_utf8_lossy(&output.stderr);
        Err(error.trim().lines().next().unwrap_or("VS Code's command line gave no reason.").to_owned())
    }

    // ------------------------------------------------------------- caches

    /// The projects of VS Code's own "Open Recent" that are still there, the last one first. One in WSL
    /// is taken at its word: looking would start it.
    pub fn recent(&self, limit: usize) -> Vec<PathBuf> {
        let list = self.recents().map(|(_, list)| list).unwrap_or_default();
        let entries = list["entries"].as_array().cloned().unwrap_or_default();
        let folders = entries.iter().filter_map(|e| from_uri(e["folderUri"].as_str()?));
        let folders = folders.filter(|p| wsl::place(p).is_some() || p.is_dir());
        folders.take(limit).collect()
    }

    /// Takes a project off that list. Only while VS Code is closed: it would write its own list over it.
    pub fn forget(&self, project: &Path) -> Result<(), String> {
        let Some((db, mut list)) = self.recents() else { return Ok(()) };
        if let Some(entries) = list["entries"].as_array_mut() {
            entries.retain(|e| {
                e["folderUri"].as_str().and_then(from_uri).is_none_or(|folder| !same_path(&folder, project))
            });
        }
        let write = || {
            open(&db, true)?.execute("UPDATE ItemTable SET value = ?1 WHERE key = ?2", (list.to_string(), RECENTS))
        };
        write().map(drop).map_err(|e| format!("VS Code's list of recent projects could not be changed: {e}"))
    }

    /// The folder of the window used last.
    pub fn last_folder(&self) -> Option<PathBuf> {
        from_uri(self.storage()["windowsState"]["lastActiveWindow"]["folder"].as_str()?)
    }

    pub fn is_dark(&self) -> bool {
        self.storage()["theme"].as_str().is_none_or(|theme| !matches!(theme, "vs" | "hc-light"))
    }

    /// The tabs a project had when its window last lost the focus, was closed or saved itself.
    pub fn tabs(&self, project: &Path) -> Vec<Tab> {
        let newest = self.workspaces(project).into_iter().max_by_key(|db| std::fs::metadata(db).and_then(|m| m.modified()).ok());
        newest.and_then(|db| read(&db, EDITORS)).map(|state| tabs_of(&state)).unwrap_or_default()
    }

    /// Makes a project open without tabs. Not for one that a window shows: that window would write
    /// its tabs back. Unsaved files are kept elsewhere, and VS Code opens those all the same.
    /// True if VS Code knows the project: it may still have the tabs in its memory, where only the helper
    /// can close them.
    pub fn clear_tabs(&self, project: &Path) -> Result<bool, String> {
        let known = self.workspaces(project);
        for path in &known {
            open(path, true)
                .and_then(|db| db.execute("DELETE FROM ItemTable WHERE key = ?1", [EDITORS]))
                .map_err(|e| format!("The old tabs could not be closed: {e}"))?;
        }
        Ok(!known.is_empty())
    }

    /// files.exclude and search.exclude: VS Code's defaults, the user's and the project's.
    pub fn excludes(&self, project: Option<&Path>, search: bool) -> Vec<String> {
        let mut globs: Vec<(String, bool)> =
            ["**/.git", "**/.svn", "**/.hg", "**/.DS_Store", "**/Thumbs.db"].map(|g| (g.to_owned(), true)).into();
        if search {
            globs.extend(["**/node_modules", "**/bower_components", "**/*.code-search"].map(|g| (g.to_owned(), true)));
        }
        let user = self.user_data.join("User/settings.json");
        for file in [Some(user), project.map(|p| p.join(".vscode/settings.json"))].into_iter().flatten() {
            let settings = std::fs::read_to_string(file).ok().and_then(|text| parse_jsonc(&text)).unwrap_or_default();
            for key in ["files.exclude", "search.exclude"].iter().take(if search { 2 } else { 1 }) {
                for (glob, on) in settings[key].as_object().into_iter().flatten() {
                    globs.retain(|(known, _)| known != glob);
                    globs.push((glob.clone(), on == true));
                }
            }
        }
        globs.into_iter().filter(|(_, on)| *on).map(|(glob, _)| glob).collect()
    }

    fn global_db(&self) -> PathBuf {
        self.user_data.join("User/globalStorage/state.vscdb")
    }

    /// The list of recent projects and the file it is in. Newer versions moved it, and leave the old one behind.
    fn recents(&self) -> Option<(PathBuf, Value)> {
        let files = [self.shared.join("sharedStorage/state.vscdb"), self.global_db()];
        files.into_iter().find_map(|db| read(&db, RECENTS).map(|list| (db, list)))
    }

    fn storage(&self) -> Value {
        let text = std::fs::read_to_string(self.user_data.join("User/globalStorage/storage.json")).unwrap_or_default();
        serde_json::from_str(&text).unwrap_or_default()
    }

    /// The state files of a project. A folder that was made again has several.
    fn workspaces(&self, project: &Path) -> Vec<PathBuf> {
        let wanted = plain(project);
        let all = std::fs::read_dir(self.user_data.join("User/workspaceStorage"));
        let dirs = all.into_iter().flatten().flatten().map(|e| e.path());
        dirs.filter(|dir| {
            let text = std::fs::read_to_string(dir.join("workspace.json")).unwrap_or_default();
            let about: Value = serde_json::from_str(&text).unwrap_or_default();
            about["folder"].as_str().and_then(from_uri).is_some_and(|folder| plain(&folder) == wanted)
        })
        .map(|dir| dir.join("state.vscdb"))
        .filter(|db| db.is_file())
        .collect()
    }
}

/// With the environment of a new terminal, not that of this program. Its own can hold what a
/// terminal of VS Code sets, which makes Code.exe run as Node, or the marks of a running agent,
/// which the agents in the new window would take for theirs.
fn clean(command: &mut Command) -> &mut Command {
    let vars = sys::user_env().unwrap_or_else(|| std::env::vars_os().collect());
    let foreign = |name: &std::ffi::OsString| {
        let name = name.to_string_lossy().to_uppercase();
        name.starts_with("VSCODE_") || name.starts_with("ELECTRON_")
    };
    command.env_clear().envs(vars.into_iter().filter(|(name, _)| !foreign(name)));
    command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
}

fn open(path: &Path, write: bool) -> rusqlite::Result<Connection> {
    let mode = if write { OpenFlags::SQLITE_OPEN_READ_WRITE } else { OpenFlags::SQLITE_OPEN_READ_ONLY };
    let db = Connection::open_with_flags(path, mode | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    db.busy_timeout(Duration::from_millis(if write { 2000 } else { 250 }))?;
    Ok(db)
}

fn read(path: &Path, key: &str) -> Option<Value> {
    let get = || {
        let db = open(path, false)?;
        // VS Code writes text, but the column takes anything.
        db.query_row("SELECT CAST(value AS TEXT) FROM ItemTable WHERE key = ?1", [key], |row| row.get::<_, String>(0)).optional()
    };
    serde_json::from_str(&get().ok()??).ok()
}

/// The editors in the saved layout: a grid of groups, each with its own list.
fn tabs_of(state: &Value) -> Vec<Tab> {
    fn walk(node: &Value, active: &Value, tabs: &mut Vec<Tab>) {
        if let Some(children) = node["data"].as_array() {
            return children.iter().for_each(|child| walk(child, active, tabs));
        }
        let group = &node["data"];
        for (at, editor) in group["editors"].as_array().into_iter().flatten().enumerate() {
            let about: Value = editor["value"].as_str().and_then(|v| serde_json::from_str(v).ok()).unwrap_or_default();
            let resource = ["resourceJSON", "editorResource", "resource"].iter().map(|k| &about[k]).find(|r| r["path"].is_string());
            let file = resource
                .filter(|r| r["scheme"].is_null() || r["scheme"] == "file")
                .and_then(|r| from_uri_path(r["path"].as_str()?));
            let name = file.as_ref().and_then(|f| f.file_name()).map(|n| n.to_string_lossy().into_owned());
            let title = about["title"].as_str().map(str::to_owned);
            let kind = editor["id"].as_str().unwrap_or("tab");
            let label = name.or(title).unwrap_or_else(|| match kind.rsplit('.').next().unwrap_or(kind) {
                "gettingStartedInput" => "Welcome".into(),
                other => other.to_owned(),
            });
            let id = file.as_ref().map_or_else(|| format!("{kind}:{label}"), |f| f.display().to_string());
            let on_top = group["mru"][0].as_u64() == Some(at as u64);
            tabs.push(Tab { id, label, file, active: on_top && group["id"] == *active, dirty: false });
        }
    }
    let part = &state["editorpart.state"];
    let mut tabs = Vec::new();
    walk(&part["serializedGrid"]["root"], &part["activeGroup"], &mut tabs);
    tabs
}

/// What the command line needs to open a folder.
pub fn folder_args(folder: &Path) -> Vec<std::ffi::OsString> {
    match wsl::place(folder) {
        Some(place) => vec!["--folder-uri".into(), wsl::uri(&place).into()],
        None => vec![folder.into()],
    }
}

/// The path in a file: URI, as VS Code writes them: file:///f%3A/some%20folder, or file:///home/me. Or on
/// Windows in one of its Remote extension, when that is in WSL: vscode-remote://wsl%2Bubuntu/home/me.
pub fn from_uri(uri: &str) -> Option<PathBuf> {
    if let Some(rest) = uri.strip_prefix("file://") {
        return from_uri_path(&decode(rest)?);
    }
    let rest = decode(uri.strip_prefix("vscode-remote://").filter(|_| cfg!(windows))?)?;
    let (distro, path) = rest.strip_prefix("wsl+")?.split_once('/')?;
    Some(wsl::windows(distro, &format!("/{path}")))
}

fn decode(text: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(text.len());
    let mut left = text.as_bytes();
    while let [first, tail @ ..] = left {
        let hex = tail.get(..2).filter(|_| *first == b'%').and_then(|h| std::str::from_utf8(h).ok());
        if let Some(byte) = hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
            bytes.push(byte);
            left = &tail[2..];
        } else {
            bytes.push(*first);
            left = tail;
        }
    }
    String::from_utf8(bytes).ok()
}

#[cfg(not(windows))]
fn from_uri_path(path: &str) -> Option<PathBuf> {
    path.starts_with('/').then(|| path.into()) // without the slash it is on another computer
}

/// "/f:/folder" is F:\folder. Without a drive it is a share: "server/share".
#[cfg(windows)]
fn from_uri_path(path: &str) -> Option<PathBuf> {
    let local = path.strip_prefix('/').filter(|p| p.as_bytes().get(1) == Some(&b':'));
    let text = match local {
        Some(local) => local[..1].to_uppercase() + &local[1..],
        None if path.len() > 1 => format!(r"\\{}", path.trim_start_matches('/')),
        None => return None,
    };
    // A bare drive needs its slash: "F:" alone means the current folder there.
    Some(PathBuf::from(if text.ends_with(':') { text + "/" } else { text }.replace('/', r"\")))
}

/// VS Code's settings.json: JSON with comments and commas after the last entry.
fn parse_jsonc(text: &str) -> Option<Value> {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.trim_start_matches('\u{feff}').chars().peekable();
    let mut in_string = false;
    while let Some(c) = chars.next() {
        if in_string {
            out.push(c);
            match c {
                '\\' => out.extend(chars.next()),
                '"' => in_string = false,
                _ => {}
            }
            continue;
        }
        match (c, chars.peek()) {
            ('/', Some('/')) => while chars.next_if(|c| *c != '\n').is_some() {},
            ('/', Some('*')) => {
                let mut last = ' ';
                chars.next();
                for c in chars.by_ref() {
                    if last == '*' && c == '/' {
                        break;
                    }
                    last = c;
                }
            }
            ('}' | ']', _) => {
                out.truncate(out.trim_end().len());
                if out.ends_with(',') {
                    out.pop();
                }
                out.push(c);
            }
            _ => {
                in_string = c == '"';
                out.push(c);
            }
        }
    }
    serde_json::from_str(&out).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    #[cfg(not(windows))]
    fn uris_become_paths() {
        for (uri, path) in [("file:///home/me/beacon", "/home/me/beacon"), ("file:///home/me/T%C3%A0i%20li%E1%BB%87u/100%25", "/home/me/Tài liệu/100%"), ("file:///", "/")] {
            assert_eq!(from_uri(uri).unwrap(), Path::new(path), "{uri}");
        }
        for uri in ["file://server/share/x", "vscode-remote://wsl%2Bubuntu/home/me", "vscode-remote://ssh-remote%2Bbox/home"] {
            assert_eq!(from_uri(uri), None, "{uri}");
        }
    }

    #[test]
    #[cfg(windows)]
    fn uris_become_paths() {
        for (uri, path) in [
            ("file:///f%3A/google_demo", r"F:\google_demo"),
            ("file:///c%3A/T%C3%A0i%20li%E1%BB%87u/100%25", r"C:\Tài liệu\100%"),
            ("file:///f%3A/", r"F:\"),
            ("file://server/share/x", r"\\server\share\x"),
            ("vscode-remote://wsl%2Bubuntu/home/me/a%20b", r"\\wsl.localhost\ubuntu\home\me\a b"),
        ] {
            assert_eq!(from_uri(uri).unwrap(), Path::new(path), "{uri}");
        }
        assert_eq!(from_uri("vscode-remote://wsl/home"), None);
        assert_eq!(from_uri("vscode-remote://ssh-remote%2Bbox/home"), None);
    }

    #[test]
    fn settings_with_comments_are_read() {
        let text = "// first\n{ \"a\": \"http://x\", /* b */ \"files.exclude\": { \"**/x\": true, }, // end\n \"q\": \"\\\"//\", }";
        assert_eq!(parse_jsonc(text).unwrap(), json!({ "a": "http://x", "files.exclude": { "**/x": true }, "q": "\"//" }));
    }

    #[test]
    fn tabs_are_found_in_every_group() {
        let editor = |id: &str, value: Value| json!({ "id": id, "value": value.to_string() });
        let text = editor("workbench.editors.files.fileEditorInput", json!({ "resourceJSON": { "path": "/F:/a/b.rs", "scheme": "file" } }));
        let picture = editor("workbench.editors.webviewEditor", json!({ "title": "x.png", "editorResource": { "path": "/f:/a/x.png", "scheme": "file" } }));
        let welcome = editor("workbench.editors.gettingStartedInput", json!({}));
        let leaf = |id: u32, editors: Vec<Value>, top: u32| json!({ "type": "leaf", "data": { "id": id, "editors": editors, "mru": [top] } });
        let root = json!({ "type": "branch", "data": [
            leaf(0, vec![text, picture], 1), { "type": "branch", "data": [leaf(1, vec![welcome], 0)] },
        ] });
        let tabs = tabs_of(&json!({ "editorpart.state": { "serializedGrid": { "root": root }, "activeGroup": 0 } }));
        let short: Vec<_> = tabs.iter().map(|t| (t.label.as_str(), t.file.is_some(), t.active)).collect();
        assert_eq!(short, [("b.rs", true, false), ("x.png", true, true), ("Welcome", false, false)]);
        assert_eq!(tabs[0].file.as_deref(), Some(Path::new(if cfg!(windows) { r"F:\a\b.rs" } else { "/F:/a/b.rs" })));
    }

    /// On a user data folder of its own: recent projects, tabs of a project, and taking both away.
    #[test]
    fn the_caches_are_read_and_changed() {
        let dir = std::env::temp_dir().join(format!("enderpearl-code-{}", std::process::id()));
        let project = dir.join("my project");
        let storage = dir.join("User/workspaceStorage/abc");
        std::fs::create_dir_all(&project).unwrap();
        std::fs::create_dir_all(&storage).unwrap();
        std::fs::create_dir_all(dir.join("User/globalStorage")).unwrap();
        let path = sys::slashed(&project.display().to_string()).replace(' ', "%20").replacen(':', "%3A", 1);
        let uri = format!("file:///{}", path.trim_start_matches('/'));
        std::fs::write(storage.join("workspace.json"), json!({ "folder": uri }).to_string()).unwrap();
        let fill = |path: &Path, key: &str, value: Value| {
            let db = Connection::open(path).unwrap();
            db.execute_batch("CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)").unwrap();
            db.execute("INSERT INTO ItemTable VALUES (?1, ?2)", (key, value.to_string().into_bytes())).unwrap();
        };
        let code = VsCode { exe: PathBuf::new(), user_data: dir.clone(), shared: dir.join("shared"), options: vec![] };
        let entries = json!([{ "folderUri": "file:///f%3A/not/there" }, { "fileUri": "file:///f%3A/x.txt" }, { "folderUri": uri }]);
        fill(&code.global_db(), RECENTS, json!({ "entries": entries }));
        let editor = json!({ "id": "x", "value": json!({ "resourceJSON": { "path": "/F:/a/b.rs" } }).to_string() });
        let root = json!({ "type": "leaf", "data": { "id": 0, "editors": [editor], "mru": [0] } });
        fill(&storage.join("state.vscdb"), EDITORS, json!({ "editorpart.state": { "serializedGrid": { "root": root }, "activeGroup": 0 } }));

        assert_eq!(code.recent(9).len(), 1);
        assert!(same_path(&code.recent(9)[0], &project));
        assert_eq!(code.tabs(&project).len(), 1);
        assert!(code.clear_tabs(&project).unwrap());
        assert_eq!(code.tabs(&project).len(), 0);
        assert!(code.clear_tabs(&project).unwrap(), "none on the disk any more, but maybe in memory");
        assert!(!code.clear_tabs(&dir).unwrap(), "VS Code never had it open");
        code.forget(&project).unwrap();
        assert_eq!(code.recent(9).len(), 0);

        // A newer version keeps the list elsewhere, and the old one stays as it was.
        std::fs::create_dir_all(code.shared.join("sharedStorage")).unwrap();
        fill(&code.shared.join("sharedStorage/state.vscdb"), RECENTS, json!({ "entries": [{ "folderUri": uri }] }));
        assert!(same_path(&code.recent(9)[0], &project));
        code.forget(&project).unwrap();
        assert_eq!(code.recent(9).len(), 0);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
