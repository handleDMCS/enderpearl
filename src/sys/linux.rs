//! What enderpearl needs of Linux. windows.rs beside it has the same functions for Windows, and says
//! more about them. What is on screen is in src/app/linux.rs.

use std::ffi::OsString;
use std::fs::File;
use std::io::{ErrorKind, Read, Result, Write};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

use gtk::prelude::*;
use gtk::{gio, glib};

#[derive(Clone, Copy, PartialEq)]
pub enum Level {
    Info,
    Warning,
    Error,
}

// ------------------------------------------------------------------- pipe

/// The folder of the session: in memory, and closed to other users.
pub fn runtime() -> PathBuf {
    std::env::var_os("XDG_RUNTIME_DIR").map_or_else(std::env::temp_dir, PathBuf::from)
}

/// Where programs find the socket of this name.
pub fn address(name: &str) -> String {
    runtime().join(format!("{name}.sock")).to_string_lossy().into_owned()
}

pub type Line = UnixStream;

pub fn connect(name: &str) -> Result<Line> {
    UnixStream::connect(address(name))
}

pub struct Listener {
    socket: UnixListener,
    /// Held while this program runs.
    _lock: File,
}

impl Listener {
    /// Fails when another program listens there already. The socket cannot tell: it stays behind when a
    /// program is killed. The lock goes with it.
    pub fn bind(name: &str) -> Result<Listener> {
        let path = PathBuf::from(address(name));
        let lock = File::options().create(true).truncate(false).write(true).open(path.with_extension("lock"))?;
        lock.try_lock()?;
        match std::fs::remove_file(&path) {
            Err(e) if e.kind() != ErrorKind::NotFound => Err(e),
            _ => Ok(Listener { socket: UnixListener::bind(&path)?, _lock: lock }),
        }
    }

    pub fn accept(&mut self) -> Pipe {
        loop {
            match self.socket.accept() {
                Ok((line, _)) => return Pipe(line),
                Err(_) => std::thread::sleep(Duration::from_secs(1)),
            }
        }
    }
}

pub struct Pipe(UnixStream);

impl Pipe {
    /// 0 at the end.
    pub fn read(&self, buffer: &mut [u8]) -> Result<usize> {
        (&self.0).read(buffer)
    }

    pub fn write(&self, data: &[u8]) -> Result<()> {
        (&self.0).write_all(data)
    }
}

// --------------------------------------------------------------- programs

pub fn quiet(command: &mut Command) -> &mut Command {
    command
}

/// Starts a program that lives on without this one. As a child it would be a part of enderpearl for
/// systemd, and end with it. This way it also gets the environment of the session, like a program
/// from the menu, and not that of a terminal or an agent that enderpearl was started from.
pub fn detached(program: &Path) -> Command {
    let mut command = Command::new("systemd-run");
    command.args(["--user", "--collect", "--quiet", "--slice=app.slice", "--"]).arg(program);
    command
}

/// Starts what `detached` has made. systemd-run ends as soon as the program runs.
pub fn start(command: &mut Command) -> Result<()> {
    let output = command.stderr(Stdio::piped()).output()?;
    if output.status.success() {
        Ok(())
    } else {
        Err(std::io::Error::other(String::from_utf8_lossy(&output.stderr).trim().to_owned()))
    }
}

pub fn user_env() -> Option<Vec<(OsString, OsString)>> {
    None
}

/// The program that runs as this process. After an update it is still the old one, whose file is gone.
pub fn program(process: u32) -> Option<PathBuf> {
    let path = std::fs::read_link(format!("/proc/{process}/exe")).ok()?;
    let bytes = path.as_os_str().as_bytes();
    let there = bytes.strip_suffix(b" (deleted)").unwrap_or(bytes);
    Some(OsString::from_vec(there.to_vec()).into())
}

/// KWin decides who gets the keyboard: see src/app/kwin.rs.
pub fn let_others_focus() {}

// ------------------------------------------------------------------ files

pub const SLASH: char = '/';

pub fn native(path: &str) -> String {
    path.to_owned()
}

pub fn slashed(path: &str) -> String {
    path.to_owned()
}

pub fn same_path(a: &Path, b: &Path) -> bool {
    plain(a) == plain(b)
}

/// A path as it can be compared: no slash at the end. Large and small letters are different here.
pub fn plain(path: &Path) -> String {
    path.to_string_lossy().trim_end_matches('/').to_owned()
}

pub fn home() -> PathBuf {
    std::env::home_dir().unwrap_or_else(|| "/".into())
}

/// Where a scan for projects begins: the user's own folder, and the disks that are mounted beside the
/// system. The system itself has no projects.
pub fn roots() -> Vec<PathBuf> {
    let mounts = std::fs::read_to_string("/proc/self/mountinfo").unwrap_or_default();
    std::iter::once(home()).chain(disks(&mounts)).collect()
}

/// The places of disks below /mnt in the list of what is mounted. Not those below /run/media, where
/// sticks go: those come and go.
fn disks(mounts: &str) -> Vec<PathBuf> {
    let all = mounts.lines().filter_map(|line| {
        let (place, source) = line.split_once(" - ")?;
        let device = source.split(' ').nth(1)?.starts_with("/dev/");
        // A space in a name is written as \040.
        device.then(|| PathBuf::from(place.split(' ').nth(4).unwrap_or_default().replace("\\040", " ")))
    });
    all.filter(|path| path.starts_with("/mnt")).collect()
}

/// Moves files and folders to the trash.
pub fn recycle(_: isize, paths: &[PathBuf]) -> std::result::Result<(), String> {
    for path in paths {
        gio::File::for_path(path)
            .trash(gio::Cancellable::NONE)
            .map_err(|e| format!("{} could not be moved to the trash: {e}", path.display()))?;
    }
    Ok(())
}

pub fn open(target: &Path) {
    let _ = start(detached(Path::new("xdg-open")).arg(target));
}

// -------------------------------------------------------------- questions

/// Asks for a folder with the dialog of the desktop, through its portal: the one of KDE under KDE. The
/// answer is a signal, so this thread listens until it is there.
pub fn pick_folder(_: isize, title: &str, start: Option<PathBuf>) -> Option<PathBuf> {
    const PORTAL: &str = "org.freedesktop.portal.Desktop";
    let bus = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE).ok()?;
    let context = glib::MainContext::new();
    let picked = context.with_thread_default(|| {
        let wait = glib::MainLoop::new(Some(&context), false);
        let answer = std::rc::Rc::new(std::cell::RefCell::new(None));
        // The name of the answer is known before the question, so that a fast one is not missed.
        let token = format!("enderpearl{}", std::process::id());
        let own = bus.unique_name()?.trim_start_matches(':').replace('.', "_");
        let request = format!("/org/freedesktop/portal/desktop/request/{own}/{token}");
        let (heard, done) = (answer.clone(), wait.clone());
        let listening = bus.subscribe_to_signal(
            Some(PORTAL),
            Some("org.freedesktop.portal.Request"),
            Some("Response"),
            Some(&request),
            None,
            gio::DBusSignalFlags::NONE,
            move |signal| {
                let results = glib::VariantDict::new(Some(&signal.parameters.child_value(1)));
                let uris = results.lookup::<Vec<String>>("uris").ok().flatten();
                *heard.borrow_mut() = uris.and_then(|uris| gio::File::for_uri(uris.first()?).path());
                done.quit();
            },
        );
        let options = glib::VariantDict::new(None);
        options.insert("handle_token", &token);
        options.insert("directory", true);
        if let Some(start) = start {
            let folder: Vec<u8> = start.as_os_str().as_bytes().iter().copied().chain([0]).collect();
            options.insert("current_folder", folder);
        }
        let question = ("", title, options).to_variant();
        let asked = bus.call_sync(
            Some(PORTAL),
            "/org/freedesktop/portal/desktop",
            "org.freedesktop.portal.FileChooser",
            "OpenFile",
            Some(&question),
            None,
            gio::DBusCallFlags::NONE,
            -1,
            gio::Cancellable::NONE,
        );
        if asked.is_ok() {
            wait.run();
        }
        drop(listening);
        answer.take()
    });
    picked.ok()?
}

/// Tells the user something, as a notification. It does not wait until it was read.
pub fn tell(text: &str, level: Level) {
    eprintln!("enderpearl: {text}");
    let urgency = glib::VariantDict::new(None);
    urgency.insert("urgency", if level == Level::Info { 1u8 } else { 2u8 });
    let icon = if level == Level::Error { "dialog-error" } else { "enderpearl" };
    let note = (
        "enderpearl",
        0u32,
        icon,
        "enderpearl",
        glib::markup_escape_text(text).as_str(),
        Vec::<String>::new(),
        urgency,
        -1i32,
    )
        .to_variant();
    if let Ok(bus) = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE) {
        const NOTES: &str = "org.freedesktop.Notifications";
        let (path, flags) = ("/org/freedesktop/Notifications", gio::DBusCallFlags::NONE);
        let _ =
            bus.call_sync(Some(NOTES), path, NOTES, "Notify", Some(&note), None, flags, 2000, gio::Cancellable::NONE);
    }
}

// ---------------------------------------------------------------- sign-in

/// What the desktop starts when the user signs in, as System Settings shows it under "Autostart".
fn login_file() -> PathBuf {
    glib::user_config_dir().join("autostart/enderpearl.desktop")
}

pub fn login_item() -> bool {
    std::fs::read_to_string(login_file()).is_ok_and(|text| !text.lines().any(|line| line.trim() == "Hidden=true"))
}

pub fn set_login_item(on: bool) -> Result<()> {
    let file = login_file();
    if !on {
        return std::fs::remove_file(file).or_else(|e| if e.kind() == ErrorKind::NotFound { Ok(()) } else { Err(e) });
    }
    let program = std::env::current_exe()?;
    std::fs::create_dir_all(file.parent().unwrap_or(Path::new("/")))?;
    std::fs::write(
        file,
        format!(
            "[Desktop Entry]\nType=Application\nName=enderpearl\nIcon=enderpearl\nExec=\"{}\" --tray\n",
            program.display()
        ),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_compare_as_linux_does() {
        assert!(same_path(Path::new("/home/me/beacon/"), Path::new("/home/me/beacon")));
        assert!(!same_path(Path::new("/home/me/beacon"), Path::new("/home/me/Beacon")));
    }

    #[test]
    fn only_disks_beside_the_system_are_scanned() {
        let mounts = "36 1 0:33 /@ / rw,noatime shared:1 - btrfs /dev/sdb4 rw,ssd\n\
                      50 36 8:18 / /mnt/f\\040x rw shared:9 - ntfs3 /dev/sdb1 rw\n\
                      51 36 0:50 / /mnt/share rw - cifs //server/share rw\n\
                      52 36 8:33 / /run/media/me/STICK rw - vfat /dev/sdc1 rw\n";
        assert_eq!(disks(mounts), [PathBuf::from("/mnt/f x")]);
        assert_eq!(roots()[0], home());
    }

    #[test]
    fn a_running_program_is_known_by_its_file() {
        assert_eq!(program(std::process::id()).unwrap(), std::env::current_exe().unwrap());
        assert_eq!(program(0), None);
    }

    #[test]
    fn a_socket_has_one_listener_and_outlives_a_killed_one() {
        let name = format!("enderpearl-test-{}", std::process::id());
        std::fs::write(address(&name), "").unwrap(); // as if somebody had been killed
        let mut listener = Listener::bind(&name).unwrap();
        assert!(Listener::bind(&name).is_err(), "the name is taken");
        let mut client = connect(&name).unwrap();
        let server = listener.accept();
        // Both directions at once: the answer comes while the server is already waiting to read.
        std::thread::scope(|scope| {
            let reading = scope.spawn(|| {
                let mut got = [0; 5];
                let n = server.read(&mut got).unwrap();
                got[..n].to_vec()
            });
            std::thread::sleep(Duration::from_millis(50));
            server.write(b"hello").unwrap();
            let mut got = [0; 5];
            client.read_exact(&mut got).unwrap();
            client.write_all(&got).unwrap();
            assert_eq!(reading.join().unwrap(), b"hello");
        });
        drop(listener);
        assert!(Listener::bind(&name).is_ok());
        for kind in ["sock", "lock"] {
            std::fs::remove_file(Path::new(&address(&name)).with_extension(kind)).unwrap();
        }
    }
}
