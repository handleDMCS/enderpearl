//! The gits of this computer, as listed in the settings: which repositories they can see, and what
//! enderpearl asks of them. git itself cannot tell where all repositories are, so a scan looks for
//! their .git folders: on the drives directly, inside WSL through the git there.

use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc::{RecvTimeoutError, channel};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::settings::Program;
use crate::{sys, wsl};

/// Results go to the page in batches this far apart.
const BATCH: Duration = Duration::from_millis(150);
/// A git that has not ended by then hangs.
const PATIENCE: Duration = Duration::from_secs(120);
/// Seconds until a search of the projects scans again. Windows takes about one second. WSL is scanned
/// again only while it runs anyway.
const OLD: u64 = 60;
const OLD_IN_WSL: u64 = 600;

/// Never projects, wherever they are: dependencies, caches, and what programs keep for themselves.
const SKIPPED: [&str; 5] = ["node_modules", "venv", "__pycache__", "site-packages", "AppData"];
/// The name in repositories.json for what the gits of this system see.
const HERE: &str = if cfg!(windows) { "windows" } else { "linux" };
/// Folders of Windows itself, at the root of a drive. Linux can have such a drive mounted.
const SYSTEM: [&str; 7] =
    ["Windows", "Windows.old", "Program Files", "Program Files (x86)", "ProgramData", "System Volume Information", "PerfLogs"];
/// The first line tells which distro it is. A folder that find may not read is no failure.
const FIND: &str = "!echo $WSL_DISTRO_NAME; find / -xdev \\( -path /proc -o -path /sys -o -path /usr -o -path /tmp -o -path /var/lib \
-o -name node_modules -o -name '.?*' ! -name .git \\) -prune -o -type d -name .git -prune -print 2>/dev/null || true";

#[derive(Clone, Debug, PartialEq)]
enum World {
    /// The system that enderpearl runs on.
    Here,
    /// The distro that the command names, or else the default one.
    Wsl(Option<String>),
}

/// How to start one git: `git`, `"D:\my git\git.exe"`, `wsl git` or `wsl -d Debian git`.
#[derive(Clone, Debug, PartialEq)]
pub struct Git {
    program: String,
    /// The options of wsl.exe.
    options: Vec<String>,
    /// What comes after: in WSL, git itself first.
    rest: Vec<String>,
    world: World,
}

impl Git {
    pub fn new(command: &str) -> Option<Git> {
        let mut words = words(command).into_iter();
        let program = words.next()?;
        let mut rest: Vec<String> = words.collect();
        let name = program.rsplit(['\\', '/']).next().unwrap_or_default().to_lowercase();
        if !cfg!(windows) || (name != "wsl" && name != "wsl.exe") {
            return Some(Git { program, options: vec![], rest, world: World::Here });
        }
        let (mut options, mut distro) = (Vec::new(), None);
        while let Some(word) = rest.first().cloned() {
            match word.as_str() {
                "-d" | "--distribution" | "-u" | "--user" if rest.len() > 1 => {
                    if word.contains('d') {
                        distro = Some(rest[1].clone());
                    }
                    options.extend(rest.drain(..2));
                }
                // They say whether a shell reads the rest. None may: it would take the quotes away.
                "-e" | "--exec" | "--" => drop(rest.remove(0)),
                _ => break,
            }
        }
        if rest.is_empty() {
            rest.push("git".into());
        }
        Some(Git { program, options, rest, world: World::Wsl(distro) })
    }

    /// The first git of the list that can work in this folder.
    pub fn for_folder(list: &[Program], folder: &Path) -> Option<Git> {
        let place = wsl::place(folder);
        list.iter().filter_map(|entry| Git::new(&entry.command)).find(|git| match (&git.world, &place) {
            (World::Here, None) => true,
            (World::Wsl(own), Some(place)) => own.as_ref().is_none_or(|own| own.eq_ignore_ascii_case(&place.distro)),
            _ => false,
        })
    }

    fn key(&self) -> String {
        match &self.world {
            World::Here => HERE.into(),
            World::Wsl(distro) => format!("wsl {}", distro.as_deref().unwrap_or_default().to_lowercase()).trim_end().into(),
        }
    }

    fn command(&self, distro: Option<&str>) -> Command {
        let mut command = Command::new(&self.program);
        command.args(&self.options);
        if let World::Wsl(own) = &self.world {
            if let (None, Some(distro)) = (own, distro) {
                command.args(["-d", distro]);
            }
            command.arg("-e");
        }
        command.args(&self.rest).env("GIT_OPTIONAL_LOCKS", "0").env("WSL_UTF8", "1");
        command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        sys::quiet(&mut command);
        command
    }

    /// Runs git in a folder and gives back what it says.
    pub fn run(&self, folder: &Path, args: &[&str]) -> Result<String, String> {
        let place = wsl::place(folder);
        let mut command = self.command(place.as_ref().map(|place| place.distro.as_str()));
        match &place {
            Some(place) => command.args(["-C", &place.path]),
            None => command.arg("-C").arg(folder),
        };
        let mut text = String::new();
        lines(command.args(args), |line| text += &(line + "\n"))?;
        Ok(text)
    }

    /// Finds every repository this git can see.
    fn scan(&self, found: &(impl Fn(PathBuf) + Sync)) -> Result<(), String> {
        if self.world == World::Here {
            std::thread::scope(|scope| {
                for root in sys::roots() {
                    scope.spawn(move || walk(&root, true, found));
                }
            });
            return Ok(());
        }
        let mut distro = None;
        lines(self.command(None).args(["-c", &format!("alias.repositories={FIND}"), "repositories"]), |line| match &distro {
            None => distro = Some(line),
            Some(distro) => found(wsl::windows(distro, line.trim_end_matches("/.git"))),
        })
    }
}

/// The last commits of a folder, the newest first.
pub fn commits(git: &Git, folder: &Path) -> Result<Value, String> {
    let text = git.run(folder, &["log", "-n", "14", "--no-color", "--no-show-signature", "--format=%h%x1f%an%x1f%ar%x1f%s", "--", "."])?;
    let commits = text.lines().filter_map(|line| {
        let mut parts = line.splitn(4, '\u{1f}');
        Some(json!({ "id": parts.next()?, "who": parts.next()?, "when": parts.next()?, "what": parts.next()? }))
    });
    Ok(commits.collect())
}

/// Whether a folder is in a repository already, its own or one around it.
pub fn is_in_repository(folder: &Path) -> bool {
    folder.ancestors().any(|folder| folder.join(".git").exists())
}

/// Runs a command to its end and hands over each line as it comes.
fn lines(command: &mut Command, mut each: impl FnMut(String)) -> Result<(), String> {
    let name = command.get_program().to_string_lossy().into_owned();
    let mut child = command.spawn().map_err(|e| format!("{name} did not start: {e}"))?;
    let (output, mut errors) = (child.stdout.take().unwrap(), child.stderr.take().unwrap());
    let child = Arc::new(Mutex::new(child));
    let (done, wait) = channel::<()>();
    let hung = child.clone();
    std::thread::spawn(move || {
        if wait.recv_timeout(PATIENCE) == Err(RecvTimeoutError::Timeout) {
            let _ = hung.lock().unwrap().kill();
        }
    });
    let problem = std::thread::spawn(move || {
        let mut text = Vec::new();
        let _ = errors.read_to_end(&mut text);
        plain(&text).trim().to_owned()
    });
    let mut output = BufReader::new(output);
    let (mut line, mut last) = (Vec::new(), String::new());
    while output.read_until(b'\n', &mut line).is_ok_and(|n| n > 0) {
        last = plain(&line);
        each(last.clone());
        line.clear();
    }
    let status = child.lock().unwrap().wait();
    drop(done);
    if status.is_ok_and(|status| status.success()) {
        return Ok(());
    }
    let problem = problem.join().unwrap_or_default();
    // wsl.exe tells of its own problems in the output.
    let problem = problem.lines().next().or(Some(last.trim()).filter(|last| !last.is_empty()));
    Err(problem.map_or_else(|| format!("{name} gave no answer."), str::to_owned))
}

/// A line of output. That of wsl.exe itself can be UTF-16, in spite of WSL_UTF8.
fn plain(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).replace('\0', "").trim_end_matches(['\r', '\n']).to_owned()
}

/// Every folder below this one that has a .git. `drive`: it is where a scan begins.
fn walk(root: &Path, drive: bool, found: &impl Fn(PathBuf)) {
    let mut left = vec![(root.to_path_buf(), false)];
    while let Some((folder, mut inside)) = left.pop() {
        let at_root = drive && folder == root;
        let (mut below, mut repository) = (Vec::new(), false);
        for entry in std::fs::read_dir(&folder).into_iter().flatten().flatten() {
            let (name, Ok(kind)) = (entry.file_name(), entry.file_type()) else { continue };
            let name = name.to_string_lossy();
            if name == ".git" {
                // It is a file in a worktree, which is a project, and in a submodule, which is part of one.
                repository = kind.is_dir() || !inside;
            } else if kind.is_dir() && !name.starts_with(['.', '$']) {
                let is = |list: &[&str]| list.iter().any(|other| name.eq_ignore_ascii_case(other));
                if !is(&SKIPPED) && !(at_root && is(&SYSTEM)) {
                    below.push(entry.path());
                }
            }
        }
        inside |= repository;
        left.extend(below.into_iter().map(|path| (path, inside)));
        if repository {
            found(folder);
        }
    }
}

/// The words of a command line, where "quotes" keep one with spaces together.
fn words(command: &str) -> Vec<String> {
    let (mut words, mut word, mut quoted, mut any) = (Vec::new(), String::new(), false, false);
    for c in command.chars() {
        match c {
            '"' => (quoted, any) = (!quoted, true),
            c if c.is_whitespace() && !quoted => {
                if any {
                    words.push(std::mem::take(&mut word));
                }
                any = false;
            }
            c => {
                word.push(c);
                any = true;
            }
        }
    }
    words.extend(any.then_some(word));
    words
}

// ------------------------------------------------------------- the scans

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct Found {
    paths: Vec<PathBuf>,
    /// When, in seconds since 1970. 0: never to its end.
    at: u64,
    #[serde(skip)]
    busy: bool,
    #[serde(skip)]
    error: Option<String>,
}

/// What the scans have found, kept in repositories.json, so that a search has it at once.
/// Gits that see the same files share one scan.
pub struct Repositories {
    file: PathBuf,
    found: Mutex<BTreeMap<String, Found>>,
}

pub type Job = (String, Git);

enum News {
    Found(String, PathBuf),
    Done(String, Result<(), String>),
}

impl Repositories {
    pub fn load(home: &Path) -> Repositories {
        let file = home.join("repositories.json");
        let found = std::fs::read_to_string(&file).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default();
        Repositories { file, found: Mutex::new(found) }
    }

    /// The repositories of the ticked gits.
    pub fn list(&self, gits: &[Program]) -> Vec<PathBuf> {
        let found = self.found.lock().unwrap();
        let mut keys: Vec<String> = ticked(gits).map(|git| git.key()).collect();
        keys.dedup();
        let all = keys.iter().filter_map(|key| found.get(key)).flat_map(|found| &found.paths);
        // One in WSL is taken at its word: looking would start it.
        let mut list: Vec<PathBuf> = all.filter(|path| wsl::place(path).is_some() || path.is_dir()).cloned().collect();
        let mut seen = std::collections::HashSet::new();
        list.retain(|path| seen.insert(sys::plain(path)));
        list
    }

    /// How it stands with each git of the list, for the card where they are ticked.
    pub fn sources(&self, gits: &[Program]) -> Value {
        let found = self.found.lock().unwrap();
        let about = gits.iter().filter_map(|entry| {
            let git = Git::new(&entry.command)?;
            let Found { paths, at, busy, error } = found.get(&git.key()).cloned().unwrap_or_default();
            Some(json!({
                "command": entry.command, "on": entry.on, "wsl": git.world != World::Here,
                "count": paths.len(), "scanned": at > 0, "busy": busy, "error": error,
            }))
        });
        about.collect()
    }

    /// The scans to run now, which are busy from here on. `all`: the user asks for each ticked one.
    pub fn due(&self, gits: &[Program], all: bool) -> Vec<Job> {
        let mut awake = None;
        let mut found = self.found.lock().unwrap();
        let mut jobs = Vec::new();
        for git in ticked(gits) {
            let entry = found.entry(git.key()).or_default();
            let age = now().saturating_sub(entry.at);
            let due = match &git.world {
                _ if all || entry.at == 0 => true,
                World::Here => age > OLD,
                World::Wsl(distro) => age > OLD_IN_WSL && {
                    let distro = distro.clone().or_else(|| wsl::place(entry.paths.first()?).map(|place| place.distro));
                    let awake = awake.get_or_insert_with(wsl::awake);
                    distro.is_some_and(|distro| awake.iter().any(|other| other.eq_ignore_ascii_case(&distro)))
                },
            };
            // One that failed waits until it is asked for: it would fail at every search.
            if due && !entry.busy && (all || entry.error.is_none()) {
                (entry.busy, entry.error) = (true, None);
                jobs.push((git.key(), git));
            }
        }
        jobs
    }

    /// Runs scans side by side. What they find comes together in one stream; `changed` is called
    /// for each batch of it, and at the end of each scan.
    pub fn scan(&self, jobs: Vec<Job>, changed: impl Fn()) {
        let (tell, news) = channel();
        std::thread::scope(|scope| {
            for (key, git) in jobs {
                let tell = tell.clone();
                scope.spawn(move || {
                    let result = git.scan(&|path| drop(tell.send(News::Found(key.clone(), path))));
                    let _ = tell.send(News::Done(key.clone(), result));
                });
            }
            drop(tell);
            let mut fresh: BTreeMap<String, Vec<PathBuf>> = BTreeMap::new();
            let mut told = Instant::now();
            for news in news {
                let mut found = self.found.lock().unwrap();
                let done = match news {
                    News::Found(key, path) => {
                        let known = &mut found.entry(key.clone()).or_default().paths;
                        if !known.contains(&path) {
                            known.push(path.clone());
                        }
                        fresh.entry(key).or_default().push(path);
                        false
                    }
                    News::Done(key, result) => {
                        let entry = found.entry(key.clone()).or_default();
                        entry.busy = false;
                        match result {
                            Ok(()) => {
                                // Now those that are gone go, too.
                                entry.paths = fresh.remove(&key).unwrap_or_default();
                                entry.paths.sort();
                                entry.at = now();
                            }
                            Err(error) => entry.error = Some(error),
                        }
                        true
                    }
                };
                if done {
                    let _ = std::fs::write(&self.file, serde_json::to_string(&*found).unwrap_or_default());
                }
                drop(found);
                if done || told.elapsed() > BATCH {
                    changed();
                    told = Instant::now();
                }
            }
        });
    }
}

fn ticked(gits: &[Program]) -> impl Iterator<Item = Git> {
    gits.iter().filter(|entry| entry.on).filter_map(|entry| Git::new(&entry.command))
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| since.as_secs())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("enderpearl-git-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn entry(command: &str, on: bool) -> Program {
        Program { name: String::new(), command: command.into(), on }
    }

    #[test]
    fn a_command_says_which_git_it_is() {
        let git = Git::new(r#""D:\my git\git.exe" -c x=y"#).unwrap();
        assert_eq!((git.program.as_str(), git.rest.len(), git.key().as_str()), (r"D:\my git\git.exe", 2, HERE));
        assert_eq!(Git::new("  "), None);
    }

    #[test]
    #[cfg(windows)]
    fn a_command_can_name_a_git_in_wsl() {
        for (command, key, options) in [
            ("wsl git", "wsl", 0), ("wsl.exe -e git", "wsl", 0), ("wsl", "wsl", 0), ("wsl -d Debian -- git", "wsl debian", 2),
            (r"C:\Windows\System32\wsl.exe -u root -d Debian git", "wsl debian", 4),
        ] {
            let git = Git::new(command).unwrap();
            assert_eq!((git.key().as_str(), git.options.len(), git.rest.join(" ").as_str()), (key, options, "git"), "{command}");
        }
    }

    #[test]
    #[cfg(windows)]
    fn a_folder_gets_a_git_of_its_own_world() {
        let list = [entry("wsl -d Debian git", false), entry("wsl git", false), entry("git", false)];
        let of = |path: &str| Git::for_folder(&list, Path::new(path)).map(|git| git.key());
        assert_eq!(of(r"F:\x").as_deref(), Some("windows"), "ticked or not");
        assert_eq!(of(r"\\wsl.localhost\debian\x").as_deref(), Some("wsl debian"));
        assert_eq!(of(r"\\wsl.localhost\Ubuntu\x").as_deref(), Some("wsl"));
        assert_eq!(Git::for_folder(&list[..2], Path::new(r"F:\x")), None);
    }

    #[test]
    fn a_walk_finds_projects_but_no_caches() {
        let dir = folder("walk");
        for path in ["a/.git", "a/inner/.git", "b/deep/er/.git", "a/node_modules/x/.git", ".cache/x/.git", "AppData/x/.git", "Windows/c/.git", "tree"] {
            std::fs::create_dir_all(dir.join(path)).unwrap();
        }
        std::fs::create_dir_all(dir.join("a/submodule")).unwrap();
        std::fs::write(dir.join("a/submodule/.git"), "gitdir: x").unwrap();
        std::fs::write(dir.join("tree/.git"), "gitdir: x").unwrap();
        let all = Mutex::new(Vec::new());
        walk(&dir, false, &|path| all.lock().unwrap().push(path.strip_prefix(&dir).unwrap().to_string_lossy().replace('\\', "/")));
        let mut all = all.into_inner().unwrap();
        all.sort();
        assert_eq!(all, ["Windows/c", "a", "a/inner", "b/deep/er", "tree"]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Tried with the git of Windows, which brings the same tools. WSL is not started for a test.
    #[test]
    fn the_search_inside_wsl_finds_projects_but_no_caches() {
        let git = Git::new("git").unwrap();
        let dir = folder("find");
        if git.run(&dir, &["--version"]).is_err() {
            return;
        }
        for path in ["a/.git/x", "a/inner/.git", "b/deep/er/.git", "a/node_modules/x/.git", ".cache/x/.git", "with space/.git"] {
            std::fs::create_dir_all(dir.join(path)).unwrap();
        }
        let find = FIND.replace("find / ", "find ./missing . ").replace("$WSL_DISTRO_NAME", "Ubuntu");
        assert_ne!(find, FIND);
        let text = git.run(&dir, &["-c", &format!("alias.repositories={find}"), "repositories"]).unwrap();
        let mut lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines.remove(0), "Ubuntu");
        lines.sort();
        assert_eq!(lines, ["./a/.git", "./a/inner/.git", "./b/deep/er/.git", "./with space/.git"]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// cargo test this_computer -- --ignored --nocapture
    #[test]
    #[ignore = "it reads the drives of this computer"]
    fn a_scan_of_this_computer() {
        let start = Instant::now();
        let all = Mutex::new(Vec::new());
        Git::new("git").unwrap().scan(&|path| all.lock().unwrap().push(path)).unwrap();
        let all = all.into_inner().unwrap();
        println!("{} repositories in {:?}", all.len(), start.elapsed());
        assert!(all.iter().all(|path| path.join(".git").exists()));
    }

    #[test]
    #[cfg(windows)]
    fn only_ticked_gits_are_scanned_and_shown() {
        let home = folder("home");
        let known = json!({
            "windows": { "paths": [home, home.join("gone")], "at": now() },
            "wsl": { "paths": [r"\\wsl.localhost\no-such-distro\x"], "at": 1 },
        });
        std::fs::write(home.join("repositories.json"), known.to_string()).unwrap();
        let repositories = Repositories::load(&home);
        let off = [entry("git", false), entry("wsl git", false)];
        assert!(repositories.list(&off).is_empty() && repositories.due(&off, true).is_empty());
        let on = [entry("git", true), entry("C:/other/git.exe", true), entry("wsl git", true)];
        assert_eq!(repositories.list(&on), [home.clone(), PathBuf::from(r"\\wsl.localhost\no-such-distro\x")]);
        // The one of Windows is fresh. The one of WSL is old, but its distro does not run.
        assert_eq!(repositories.due(&on, false).len(), 0);
        let jobs: Vec<String> = repositories.due(&on, true).into_iter().map(|(key, _)| key).collect();
        assert_eq!(jobs, ["windows", "wsl"], "both gits of Windows share one scan");
        assert!(repositories.due(&on, true).is_empty(), "they run already");
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    #[cfg(not(windows))]
    fn only_a_ticked_git_is_scanned_and_shown() {
        let home = folder("home");
        let known = json!({ HERE: { "paths": [home, home.join("gone")], "at": now() } });
        std::fs::write(home.join("repositories.json"), known.to_string()).unwrap();
        let repositories = Repositories::load(&home);
        let off = [entry("git", false)];
        assert!(repositories.list(&off).is_empty() && repositories.due(&off, true).is_empty());
        let on = [entry("git", true), entry("/opt/other/git", true)];
        assert_eq!(repositories.list(&on), [home.clone()]);
        assert_eq!(repositories.due(&on, false).len(), 0, "the last scan is fresh");
        assert_eq!(repositories.due(&on, true).len(), 1, "both share one scan");
        assert!(repositories.due(&on, true).is_empty(), "it runs already");
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn a_scan_that_fails_keeps_what_was_known() {
        let home = folder("fail");
        std::fs::write(home.join("repositories.json"), json!({ HERE: { "paths": [home], "at": 5 } }).to_string()).unwrap();
        let repositories = Repositories::load(&home);
        let git = Git { program: "no-such-program-here".into(), options: vec![], rest: vec!["git".into()], world: World::Wsl(None) }; // the scan that starts a program
        let told = std::cell::Cell::new(0);
        repositories.scan(vec![(HERE.into(), git)], || told.set(told.get() + 1));
        let on = [entry("git", true)];
        assert_eq!((repositories.list(&on).len(), told.get()), (1, 1));
        assert!(repositories.sources(&on)[0]["error"].as_str().unwrap().contains("did not start"));
        assert!(repositories.due(&on, false).is_empty(), "it is not tried again by itself");
        std::fs::remove_dir_all(home).unwrap();
    }

    /// With the git of Windows, where there is one.
    #[test]
    fn a_repository_is_made_and_its_commits_are_read() {
        let git = Git::new("git").unwrap();
        let dir = folder("log");
        if git.run(&dir, &["--version"]).is_err() {
            return;
        }
        assert!(!is_in_repository(&dir));
        git.run(&dir, &["init"]).unwrap();
        assert!(is_in_repository(&dir.join("sub")));
        assert!(commits(&git, &dir).is_err(), "there are none yet");
        for (file, what) in [("a", "first"), ("sub/b", "second: é")] {
            std::fs::create_dir_all(dir.join("sub")).unwrap();
            std::fs::write(dir.join(file), "").unwrap();
            git.run(&dir, &["add", "."]).unwrap();
            git.run(&dir, &["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-m", what]).unwrap();
        }
        let list = commits(&git, &dir).unwrap();
        assert_eq!((list[0]["what"].as_str(), list[1]["what"].as_str(), list[0]["who"].as_str()), (Some("second: é"), Some("first"), Some("T")));
        // Of a folder in a repository, only those that changed something in it.
        assert_eq!(commits(&git, &dir.join("sub")).unwrap().as_array().unwrap().len(), 1);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
