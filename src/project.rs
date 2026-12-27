//! The files of a project: listing, watching, and changing them when VS Code's helper is not there.

use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::{Component, Path, PathBuf};
use std::sync::mpsc::channel;
use std::time::{Duration, Instant};

use globset::{GlobBuilder, GlobSet, GlobSetBuilder};
use notify::event::{EventKind, ModifyKind};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};

/// Version control data, installed dependencies and tool caches: never what anybody looks for, and
/// often most of the files under a project.
const SKIPPED: [&str; 19] = [
    ".git", ".hg", ".svn", "node_modules", ".venv", "venv", "__pycache__", ".mypy_cache", ".pytest_cache", ".ruff_cache",
    ".tox", ".gradle", ".next", ".nuxt", ".turbo", ".cache", ".svelte-kit", ".zig-cache", ".parcel-cache",
];
/// Tools mark a folder that can be made again with this file, Cargo's target for example.
const CACHE_MARK: &str = "CACHEDIR.TAG";
const MAX_FILES: usize = 100_000;

#[derive(Default)]
pub struct Listing {
    /// Paths from the project's folder, with "/" between the parts.
    pub files: Vec<String>,
    /// Folders that show nothing inside.
    pub folders: Vec<String>,
    pub truncated: bool,
}

impl Listing {
    /// Changes with the listing, so that an unchanged one need not be sent again.
    pub fn stamp(&self) -> String {
        let mut hasher = DefaultHasher::new();
        (&self.files, &self.folders).hash(&mut hasher);
        format!("{:x}", hasher.finish())
    }
}

pub fn globs(patterns: &[String]) -> GlobSet {
    let mut set = GlobSetBuilder::new();
    for glob in patterns.iter().filter_map(|p| GlobBuilder::new(p).literal_separator(true).build().ok()) {
        set.add(glob);
    }
    set.build().unwrap_or_default()
}

pub fn list(root: &Path, hidden: &GlobSet) -> Result<Listing, String> {
    fn visit(folder: &Path, prefix: &str, hidden: &GlobSet, out: &mut Listing) -> std::io::Result<bool> {
        let mut folders = Vec::new();
        let start = out.files.len();
        for entry in std::fs::read_dir(folder)?.flatten() {
            // A name that is not Unicode could not be sent back. Links could lead in circles.
            let (Ok(name), Ok(kind)) = (entry.file_name().into_string(), entry.file_type()) else { continue };
            if name == CACHE_MARK && !prefix.is_empty() {
                out.files.truncate(start);
                return Ok(false);
            }
            let path = format!("{prefix}{name}");
            if kind.is_symlink() || hidden.is_match(&path) {
                continue;
            }
            if kind.is_dir() {
                if !SKIPPED.contains(&name.as_str()) {
                    folders.push((entry.path(), path));
                }
            } else if out.files.len() < MAX_FILES {
                out.files.push(path);
            } else {
                out.truncated = true;
            }
        }
        for (folder, path) in folders {
            if out.truncated {
                break;
            }
            let before = (out.files.len(), out.folders.len());
            // One that cannot be read is shown empty.
            let shown = visit(&folder, &format!("{path}/"), hidden, out).unwrap_or(true);
            if shown && before == (out.files.len(), out.folders.len()) {
                out.folders.push(path);
            }
        }
        Ok(true)
    }
    let mut out = Listing::default();
    visit(root, "", hidden, &mut out).map_err(|e| format!("{} cannot be read: {e}", root.display()))?;
    Ok(out)
}

#[derive(Default)]
pub struct Changes {
    pub tree: bool,
    /// Empty for a rescan or a large batch.
    pub paths: std::collections::HashSet<String>,
}

/// Saves affect search and preview. Only a change of names or excludes needs a new listing.
pub fn watch(root: &Path, changed: impl Fn(Changes) + Send + 'static) -> Option<RecommendedWatcher> {
    let (tell, told) = channel();
    let folder = root.to_owned();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        let Ok(event) = event else { return };
        if event.need_rescan() {
            let _ = tell.send((true, String::new()));
            return;
        }
        let moves = matches!(event.kind, EventKind::Create(_) | EventKind::Remove(_) | EventKind::Modify(ModifyKind::Name(_)));
        if !moves && !matches!(event.kind, EventKind::Modify(_)) {
            return;
        }
        for path in event.paths {
            let Ok(path) = path.strip_prefix(&folder) else { continue };
            if path.components().any(|c| SKIPPED.iter().any(|s| c.as_os_str() == *s)) {
                continue;
            }
            let path = path.to_string_lossy().replace('\\', "/");
            let _ = tell.send((moves || path == ".vscode/settings.json", path));
        }
    })
    .ok()?;
    watcher.watch(root, RecursiveMode::Recursive).ok()?;
    std::thread::spawn(move || {
        while let Ok(first) = told.recv() {
            // Until it is quiet, but a long build must not hold the news back.
            let start = Instant::now();
            let mut changes = Changes::default();
            let mut all = false;
            for (tree, path) in std::iter::once(first).chain(std::iter::from_fn(|| {
                if start.elapsed() >= Duration::from_secs(1) { return None; }
                told.recv_timeout(Duration::from_millis(150)).ok()
            })) {
                changes.tree |= tree;
                all |= path.is_empty() || changes.paths.len() >= 256;
                if !all {
                    changes.paths.insert(path);
                }
            }
            if all {
                changes.paths.clear();
            }
            changed(changes);
        }
    });
    Some(watcher)
}

/// The full path of something in the project. Nothing leads out of it.
pub fn inside(root: &Path, path: &str) -> Result<PathBuf, String> {
    if root.as_os_str().is_empty() {
        return Err("No project is open.".into());
    }
    let relative = Path::new(path);
    let plain = !path.is_empty() && relative.components().all(|c| matches!(c, Component::Normal(_)));
    if plain { Ok(root.join(path.replace('/', "\\"))) } else { Err(format!("\"{path}\" is not a path in this project.")) }
}

/// Where a new project of this name goes: a folder that is not there yet, in one that is.
pub fn room(folder: &Path, name: &str) -> Result<PathBuf, String> {
    let device = name.split('.').next().unwrap_or_default().trim_end().to_ascii_uppercase();
    let port = device.strip_prefix("COM").or(device.strip_prefix("LPT")).is_some_and(|n| matches!(n.as_bytes(), [b'1'..=b'9']));
    let taken = port || ["CON", "PRN", "AUX", "NUL"].contains(&device.as_str()); // Windows has devices of these names
    let bad = |c: char| c.is_control() || "<>:\"/\\|?*".contains(c);
    if name.is_empty() || name.contains(bad) || name.ends_with(['.', ' ']) || taken {
        return Err(format!("\"{name}\" cannot be the name of a folder."));
    }
    if !folder.is_absolute() {
        return Err(r"The folder needs its full path, such as C:\projects.".into());
    }
    let folder = std::path::absolute(folder).unwrap_or_else(|_| folder.to_owned());
    if !folder.is_dir() {
        return Err(format!("{} is not there.", folder.display()));
    }
    let path = folder.join(name);
    if path.exists() { Err(format!("{} is there already.", path.display())) } else { Ok(path) }
}

/// Makes the folder of a new project and what it begins with. When a step fails, what was made goes
/// again, so that the user can try once more under the same name.
pub fn begin(path: &Path, readme: bool, git: impl FnOnce() -> Result<(), String>) -> Result<(), String> {
    let failed = |e: std::io::Error| format!("{} could not be made: {e}", path.display());
    std::fs::create_dir(path).map_err(failed)?;
    let file = path.join("README.md");
    let title = format!("# {}\n", path.file_name().unwrap_or_default().to_string_lossy());
    let written = if readme { std::fs::write(&file, title).map_err(failed) } else { Ok(()) };
    let made = written.and_then(|()| git());
    if made.is_err() {
        if readme {
            let _ = std::fs::remove_file(file);
        }
        let _ = std::fs::remove_dir(path); // not when anything else is in it
    }
    made
}

pub fn create(path: &Path, directory: bool) -> Result<(), String> {
    let make = || {
        if directory {
            return std::fs::create_dir_all(path);
        }
        path.parent().map_or(Ok(()), std::fs::create_dir_all)?;
        std::fs::File::create_new(path).map(drop)
    };
    make().map_err(|e| format!("{} could not be made: {e}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("enderpearl-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_listing_leaves_out_what_is_made_again() {
        let dir = folder("list");
        for path in ["src/main.rs", "README.md", "target/debug/x.exe", "target/CACHEDIR.TAG", "node_modules/a/b.js", "log/x.log", "deep/node_modules/y.js"] {
            create(&dir.join(path), false).unwrap();
        }
        create(&dir.join("empty/inner"), true).unwrap();
        let listing = list(&dir, &globs(&["**/*.log".into(), "[".into()])).unwrap();
        let mut files = listing.files.clone();
        files.sort();
        assert_eq!(files, ["README.md", "src/main.rs"]);
        let mut folders = listing.folders.clone();
        folders.sort();
        assert_eq!(folders, ["deep", "empty/inner", "log"]);
        let stamp = listing.stamp();
        create(&dir.join("src/new.rs"), false).unwrap();
        assert_ne!(list(&dir, &globs(&[])).unwrap().stamp(), stamp);
        assert!(create(&dir.join("src/new.rs"), false).is_err(), "never over an existing file");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn nothing_leads_out_of_the_project() {
        let root = Path::new(r"F:\p");
        assert_eq!(inside(root, "a/b.rs").unwrap(), Path::new(r"F:\p\a\b.rs"));
        for bad in ["", "../x", "a/../../x", "/x", r"C:\x", "C:x", r"\\s\x"] {
            assert!(inside(root, bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_new_project_goes_where_there_is_room() {
        let dir = folder("room");
        assert_eq!(room(&dir, "Dự án 2.0").unwrap(), dir.join("Dự án 2.0"));
        assert_eq!(room(&dir.join(r"x\.."), "console").unwrap(), dir.join("console"), "the path is a plain one");
        for bad in ["", ".", "..", "a/b", r"a\b", "a:b", "what?", "end.", "end ", "nul", "Com1.txt", "a\tb"] {
            assert!(room(&dir, bad).unwrap_err().contains("cannot be the name"), "{bad}");
        }
        assert!(room(Path::new("projects"), "a").unwrap_err().contains("full path"));
        assert!(room(&dir.join("gone"), "a").unwrap_err().ends_with("gone is not there."));
        begin(&dir.join("a"), true, || Ok(())).unwrap();
        assert_eq!(std::fs::read_to_string(dir.join(r"a\README.md")).unwrap(), "# a\n");
        assert!(room(&dir, "A").unwrap_err().ends_with("is there already."));
        assert!(begin(&dir.join("a"), true, || Ok(())).is_err(), "never over an existing folder");
        assert!(dir.join(r"a\README.md").exists());
        // Nothing stays behind of one that failed, but what somebody else has put there does.
        assert_eq!(begin(&dir.join("b"), true, || Err("no git".into())).unwrap_err(), "no git");
        assert!(room(&dir, "b").is_ok());
        let other = dir.join(r"c\other.txt");
        assert!(begin(&dir.join("c"), true, || std::fs::write(&other, "").map_err(|e| e.to_string()).and(Err("no git".into()))).is_err());
        assert!(other.exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_watcher_distinguishes_saves_from_changes_to_the_tree() {
        let dir = folder("watch");
        create(&dir.join("old.txt"), false).unwrap();
        create(&dir.join("node_modules"), true).unwrap();
        let (tell, told) = channel();
        let watcher = watch(&dir, move |changes| drop(tell.send(changes))).unwrap();
        std::fs::write(dir.join("old.txt"), "changed").unwrap();
        let saved = told.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(!saved.tree);
        assert!(saved.paths.contains("old.txt"));
        create(&dir.join("node_modules/x"), false).unwrap();
        assert!(told.recv_timeout(Duration::from_millis(700)).is_err());
        create(&dir.join("new.txt"), false).unwrap();
        assert!(told.recv_timeout(Duration::from_secs(5)).unwrap().tree);
        drop(watcher);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
