//! What enderpearl needs of Windows. linux.rs beside it has the same functions for Linux. Those at
//! the end of this list are for src/app/windows.rs alone.

use std::ffi::{OsStr, OsString, c_void};
use std::io::{Error, Result};
use std::mem::{size_of, zeroed};
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::ptr::{null, null_mut};
use std::sync::OnceLock;
use std::time::Duration;

use windows_sys::Win32::Foundation::*;
use windows_sys::Win32::Graphics::Dwm::{DWMWA_EXTENDED_FRAME_BOUNDS, DwmGetWindowAttribute};
use windows_sys::Win32::Graphics::Gdi::*;
use windows_sys::Win32::Storage::FileSystem::*;
use windows_sys::Win32::Security::{TOKEN_DUPLICATE, TOKEN_QUERY};
use windows_sys::Win32::System::Environment::{CreateEnvironmentBlock, DestroyEnvironmentBlock};
use windows_sys::Win32::System::IO::{GetOverlappedResult, OVERLAPPED};
use windows_sys::Win32::System::Pipes::*;
use windows_sys::Win32::System::Registry::*;
use windows_sys::Win32::System::Threading::*;
use windows_sys::Win32::UI::Accessibility::{HWINEVENTHOOK, SetWinEventHook};
use windows_sys::Win32::UI::HiDpi::GetDpiForWindow;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::*;
use windows_sys::Win32::UI::Shell::*;
use windows_sys::Win32::UI::WindowsAndMessaging::*;

#[derive(Clone, Copy, PartialEq)]
pub enum Level {
    Info,
    Warning,
    Error,
}

pub fn wide(text: impl AsRef<OsStr>) -> Vec<u16> {
    text.as_ref().encode_wide().chain([0]).collect()
}

// ------------------------------------------------------------------- pipe

/// Where programs find the pipe of this name.
pub fn address(name: &str) -> String {
    format!(r"\\.\pipe\{name}")
}

/// The other end of a pipe, as a program that connects to it has it.
pub type Line = std::fs::File;

pub fn connect(name: &str) -> Result<Line> {
    std::fs::OpenOptions::new().read(true).write(true).open(address(name))
}

pub struct Listener {
    name: String,
    next: Pipe,
}

impl Listener {
    /// Fails when another program listens there already.
    pub fn bind(name: &str) -> Result<Listener> {
        Ok(Listener { name: name.into(), next: Pipe::accept(name, true)? })
    }

    /// Waits for the next program that connects. The one after it can connect before this one is
    /// served, so nobody finds the pipe missing.
    pub fn accept(&mut self) -> Pipe {
        loop {
            let connected = self.next.wait().is_ok();
            let after = loop {
                match Pipe::accept(&self.name, false) {
                    Ok(pipe) => break pipe,
                    Err(_) => std::thread::sleep(Duration::from_secs(1)),
                }
            };
            let pipe = std::mem::replace(&mut self.next, after);
            if connected {
                return pipe;
            }
        }
    }
}

/// One connection to a named pipe of this program. Reading and writing at the same time needs
/// overlapped I/O: on a plain handle a write waits until the read is over.
pub struct Pipe(HANDLE);
unsafe impl Send for Pipe {}
unsafe impl Sync for Pipe {}

impl Pipe {
    /// Opens the pipe for the next program that connects; wait() waits for it. `first` fails when
    /// the name is taken.
    fn accept(name: &str, first: bool) -> Result<Pipe> {
        let path = wide(address(name));
        let first = if first { FILE_FLAG_FIRST_PIPE_INSTANCE } else { 0 };
        let pipe = unsafe {
            CreateNamedPipeW(
                path.as_ptr(),
                PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | first,
                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_REJECT_REMOTE_CLIENTS,
                PIPE_UNLIMITED_INSTANCES,
                1 << 16,
                1 << 16,
                0,
                null(),
            )
        };
        if pipe == INVALID_HANDLE_VALUE { Err(Error::last_os_error()) } else { Ok(Pipe(pipe)) }
    }

    fn wait(&self) -> Result<()> {
        match self.run(|o| unsafe { ConnectNamedPipe(self.0, o) }) {
            Err(e) if e.raw_os_error() == Some(ERROR_PIPE_CONNECTED as i32) => Ok(()),
            other => other.map(drop),
        }
    }

    /// 0 at the end.
    pub fn read(&self, buffer: &mut [u8]) -> Result<usize> {
        self.run(|o| unsafe { ReadFile(self.0, buffer.as_mut_ptr(), buffer.len() as u32, null_mut(), o) })
    }

    pub fn write(&self, mut data: &[u8]) -> Result<()> {
        while !data.is_empty() {
            let n = self.run(|o| unsafe { WriteFile(self.0, data.as_ptr(), data.len() as u32, null_mut(), o) })?;
            data = &data[n..];
        }
        Ok(())
    }

    fn run(&self, start: impl FnOnce(*mut OVERLAPPED) -> i32) -> Result<usize> {
        unsafe {
            let mut state: OVERLAPPED = zeroed();
            state.hEvent = CreateEventW(null(), 1, 0, null());
            let started = start(&mut state);
            let mut size = 0;
            let result = if started == 0 && GetLastError() != ERROR_IO_PENDING {
                Err(Error::last_os_error())
            } else if GetOverlappedResult(self.0, &state, &mut size, 1) == 0 {
                Err(Error::last_os_error())
            } else {
                Ok(size as usize)
            };
            CloseHandle(state.hEvent);
            result
        }
    }
}

impl Drop for Pipe {
    fn drop(&mut self) {
        unsafe { CloseHandle(self.0) };
    }
}

// ----------------------------------------------------------------- hotkey

/// Reads "Alt+E" as the modifiers and the key that RegisterHotKey takes.
pub fn parse_hotkey(text: &str) -> Option<(u32, u32)> {
    let mut modifiers = 0;
    let mut key = None;
    for part in text.split('+').map(|p| p.trim().to_ascii_uppercase()) {
        match part.as_str() {
            "ALT" => modifiers |= MOD_ALT,
            "CTRL" | "CONTROL" => modifiers |= MOD_CONTROL,
            "SHIFT" => modifiers |= MOD_SHIFT,
            "WIN" => modifiers |= MOD_WIN,
            "SPACE" => key = Some(u32::from(VK_SPACE)),
            _ => {
                let byte = *part.as_bytes().first()?;
                let function = part.strip_prefix('F').and_then(|n| n.parse::<u32>().ok()).filter(|n| (1..25).contains(n));
                key = Some(match function {
                    Some(n) => u32::from(VK_F1) + n - 1,
                    None if part.len() == 1 && byte.is_ascii_alphanumeric() => u32::from(byte),
                    None => return None,
                });
            }
        }
    }
    key.filter(|_| modifiers != 0).map(|key| (modifiers, key))
}

/// Calls `pressed` for each press, whichever window has the keyboard. False when another program
/// has these keys already.
pub fn on_hotkey((modifiers, key): (u32, u32), pressed: impl Fn() + Send + 'static) -> bool {
    let (tell, told) = std::sync::mpsc::channel();
    std::thread::spawn(move || unsafe {
        let ours = RegisterHotKey(null_mut(), 1, modifiers | MOD_NOREPEAT, key) != 0;
        let _ = tell.send(ours);
        let mut message: MSG = zeroed();
        while ours && GetMessageW(&mut message, null_mut(), 0, 0) > 0 {
            if message.message == WM_HOTKEY {
                pressed();
            }
        }
    });
    told.recv().unwrap_or(false)
}

// ---------------------------------------------------------------- windows

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Area {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl Area {
    fn from(r: RECT) -> Area {
        Area { x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top }
    }

    fn within(self, other: Area) -> Area {
        let (x, y) = (self.x.max(other.x), self.y.max(other.y));
        let right = (self.x + self.width).min(other.x + other.width);
        let bottom = (self.y + self.height).min(other.y + other.height);
        Area { x, y, width: (right - x).max(0), height: (bottom - y).max(0) }
    }
}

pub fn foreground() -> isize {
    unsafe { GetForegroundWindow() as isize }
}

/// A program of the console, without a window for it.
pub fn quiet(command: &mut Command) -> &mut Command {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    command.creation_flags(CREATE_NO_WINDOW)
}

/// Starts a program that lives on without this one.
pub fn detached(program: &Path) -> Command {
    Command::new(program)
}

/// Starts it, and does not wait for its end.
pub fn start(command: &mut Command) -> Result<()> {
    command.spawn().map(drop)
}

/// The environment a new terminal would get now. None when Windows does not tell.
pub fn user_env() -> Option<Vec<(OsString, OsString)>> {
    unsafe {
        let mut token = null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY | TOKEN_DUPLICATE, &mut token) == 0 {
            return None;
        }
        let mut block: *mut c_void = null_mut();
        let made = CreateEnvironmentBlock(&mut block, token, 0);
        CloseHandle(token);
        if made == 0 {
            return None;
        }
        let mut vars = Vec::new();
        let mut at = block.cast::<u16>().cast_const();
        while *at != 0 {
            let length = (0..).take_while(|i| *at.add(*i) != 0).count();
            let entry = std::slice::from_raw_parts(at, length);
            // Entries that start with '=' are cmd.exe's per-drive folders.
            if let Some(split) = entry.iter().skip(1).position(|c| *c == u16::from(b'='))
                && entry[0] != u16::from(b'=')
            {
                vars.push((OsString::from_wide(&entry[..=split]), OsString::from_wide(&entry[split + 2..])));
            }
            at = at.add(length + 1);
        }
        DestroyEnvironmentBlock(block);
        Some(vars)
    }
}

/// The program that a window belongs to.
pub fn program_of(window: isize) -> Option<PathBuf> {
    let mut process = 0;
    unsafe { GetWindowThreadProcessId(window as HWND, &mut process) };
    program(process)
}

/// The program that runs as this process.
pub fn program(process: u32) -> Option<PathBuf> {
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, process);
        if process.is_null() {
            return None;
        }
        let mut name = [0u16; 1024];
        let mut length = name.len() as u32;
        let found = QueryFullProcessImageNameW(process, 0, name.as_mut_ptr(), &mut length);
        CloseHandle(process);
        (found != 0).then(|| OsString::from_wide(&name[..length as usize]).into())
    }
}

/// The visible main windows of a program with their titles, the one on top first.
pub fn windows_of(program: &Path) -> Vec<(isize, String)> {
    unsafe extern "system" fn each(window: HWND, list: LPARAM) -> i32 {
        unsafe {
            if IsWindowVisible(window) != 0 && GetWindow(window, GW_OWNER).is_null() {
                (*(list as *mut Vec<isize>)).push(window as isize);
            }
        }
        1
    }
    let mut all: Vec<isize> = Vec::new();
    unsafe { EnumWindows(Some(each), (&raw mut all) as LPARAM) };
    all.into_iter()
        .filter(|w| program_of(*w).is_some_and(|p| same_path(&p, program)))
        .map(|w| {
            let mut title = [0u16; 512];
            let length = unsafe { GetWindowTextW(w as HWND, title.as_mut_ptr(), title.len() as i32) };
            (w, String::from_utf16_lossy(&title[..length.max(0) as usize]))
        })
        .filter(|(_, title)| !title.is_empty())
        .collect()
}

/// Where the overlay goes: over this window, or over the free part of its monitor when the window
/// is too small for it or is not one to cover.
pub fn stage(window: isize, cover: bool) -> Area {
    let window = window as HWND;
    unsafe {
        let mut info: MONITORINFO = zeroed();
        info.cbSize = size_of::<MONITORINFO>() as u32;
        let monitor = if window.is_null() {
            let mut at = POINT { x: 0, y: 0 };
            GetCursorPos(&mut at);
            MonitorFromPoint(at, MONITOR_DEFAULTTONEAREST)
        } else {
            MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST)
        };
        GetMonitorInfoW(monitor, &mut info);
        let free = Area::from(info.rcWork);
        if !cover || IsIconic(window) != 0 {
            return free;
        }
        let mut frame: RECT = zeroed();
        let data = (&raw mut frame).cast::<c_void>();
        if DwmGetWindowAttribute(window, DWMWA_EXTENDED_FRAME_BOUNDS as u32, data, size_of::<RECT>() as u32) < 0 {
            return free;
        }
        // Maximized, a window reaches a little beyond its monitor.
        let area = Area::from(frame).within(Area::from(info.rcMonitor));
        let dpi = GetDpiForWindow(window).max(96) as i32;
        if area.width * 96 < 760 * dpi || area.height * 96 < 520 * dpi { free } else { area }
    }
}

/// Shows the overlay there, above everything, with the keyboard.
pub fn raise(window: isize, area: Area) {
    let Area { x, y, width, height } = area;
    unsafe { SetWindowPos(window as HWND, HWND_TOPMOST, x, y, width, height, SWP_SHOWWINDOW) };
    focus(window);
}

pub fn hide(window: isize) {
    unsafe { ShowWindow(window as HWND, SW_HIDE) };
}

/// Brings a window to the front. Windows allows that to the program that had the last key press;
/// joining the front window's input makes it work without one.
pub fn focus(window: isize) {
    let window = window as HWND;
    unsafe {
        if IsIconic(window) != 0 {
            ShowWindow(window, SW_RESTORE);
        }
        SetForegroundWindow(window);
        let front = GetForegroundWindow();
        if front == window || front.is_null() {
            return;
        }
        let (me, other) = (GetCurrentThreadId(), GetWindowThreadProcessId(front, null_mut()));
        AttachThreadInput(me, other, 1);
        BringWindowToTop(window);
        SetForegroundWindow(window);
        AttachThreadInput(me, other, 0);
    }
}

/// Lets VS Code put a window of its own in front, which only the front program can allow.
pub fn let_others_focus() {
    unsafe { AllowSetForegroundWindow(ASFW_ANY) };
}

/// Calls `changed` when another window comes to the front. Needs the message loop of this thread.
pub fn on_foreground(changed: Box<dyn Fn() + Send + Sync>) {
    static CHANGED: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();
    unsafe extern "system" fn hook(_: HWINEVENTHOOK, _: u32, _: HWND, _: i32, _: i32, _: u32, _: u32) {
        if let Some(changed) = CHANGED.get() {
            changed();
        }
    }
    if CHANGED.set(changed).is_ok() {
        let event = EVENT_SYSTEM_FOREGROUND;
        unsafe { SetWinEventHook(event, event, null_mut(), Some(hook), 0, 0, WINEVENT_OUTOFCONTEXT) };
    }
}

/// A picture of this part of the screen as a .bmp, at half its size: it is shown blurred.
pub fn picture(area: Area) -> Vec<u8> {
    let (width, height) = (area.width / 2, area.height / 2);
    if width < 1 || height < 1 {
        return Vec::new();
    }
    let size = width as usize * height as usize * 4;
    unsafe {
        let mut info: BITMAPINFO = zeroed();
        info.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
        info.bmiHeader.biWidth = width;
        info.bmiHeader.biHeight = height;
        info.bmiHeader.biPlanes = 1;
        info.bmiHeader.biBitCount = 32;
        let screen = GetDC(null_mut());
        let memory = CreateCompatibleDC(screen);
        let mut bits = null_mut();
        let bitmap = CreateDIBSection(screen, &info, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
        let mut file = Vec::new();
        if !bitmap.is_null() {
            let before = SelectObject(memory, bitmap);
            SetStretchBltMode(memory, HALFTONE);
            StretchBlt(memory, 0, 0, width, height, screen, area.x, area.y, area.width, area.height, SRCCOPY);
            GdiFlush();
            file.extend(b"BM");
            file.extend((54 + size as u32).to_le_bytes());
            file.extend([0; 4]);
            file.extend(54u32.to_le_bytes());
            let header = (&raw const info.bmiHeader).cast::<u8>();
            file.extend(std::slice::from_raw_parts(header, 40));
            file.extend(std::slice::from_raw_parts(bits.cast::<u8>(), size));
            SelectObject(memory, before);
            DeleteObject(bitmap);
        }
        DeleteDC(memory);
        ReleaseDC(null_mut(), screen);
        file
    }
}

// ------------------------------------------------------------------ files

/// What is between the parts of a path.
pub const SLASH: char = '\\';

/// A path of the page, which has "/" between its parts, as Windows has it.
pub fn native(path: &str) -> String {
    path.replace('/', "\\")
}

/// And the other way round.
pub fn slashed(path: &str) -> String {
    path.replace('\\', "/")
}

/// Whether two paths are the same place. Windows ignores the case, and VS Code writes drives small.
pub fn same_path(a: &Path, b: &Path) -> bool {
    plain(a) == plain(b)
}

/// A path as it can be compared: small letters, backslashes, none at the end.
pub fn plain(path: &Path) -> String {
    path.to_string_lossy().replace('/', "\\").trim_end_matches('\\').to_lowercase()
}

/// Where a scan for projects begins: the drives that are built in, C:\, D:\ and so on. No disc, stick or share.
pub fn roots() -> Vec<PathBuf> {
    const FIXED: u32 = 3;
    let there = unsafe { GetLogicalDrives() };
    let all = (0..26u8).filter(|n| there & (1 << n) != 0).map(|n| format!("{}:\\", (b'A' + n) as char));
    all.filter(|root| unsafe { GetDriveTypeW(wide(root).as_ptr()) } == FIXED).map(PathBuf::from).collect()
}

/// Moves files and folders to the Recycle Bin. Windows asks first where there is none.
pub fn recycle(owner: isize, paths: &[PathBuf]) -> std::result::Result<(), String> {
    let mut from: Vec<u16> = paths.iter().flat_map(wide).collect();
    from.push(0);
    let code = unsafe {
        let mut job: SHFILEOPSTRUCTW = zeroed();
        job.hwnd = owner as HWND;
        job.wFunc = FO_DELETE;
        job.pFrom = from.as_ptr();
        job.fFlags = (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_WANTNUKEWARNING | FOF_SILENT) as u16;
        SHFileOperationW(&mut job)
    };
    if code == 0 { Ok(()) } else { Err(format!("Windows could not move this to the Recycle Bin (error {code:#x}).")) }
}

/// Asks for a folder with the dialog of Windows, and gives the keyboard back to the overlay.
pub fn pick_folder(owner: isize, title: &str, start: Option<PathBuf>) -> Option<PathBuf> {
    let mut dialog = rfd::FileDialog::new().set_title(title);
    if owner != 0 {
        dialog = dialog.set_parent(&Owner(owner));
    }
    if let Some(start) = start {
        dialog = dialog.set_directory(start);
    }
    let picked = dialog.pick_folder();
    if owner != 0 {
        focus(owner);
    }
    picked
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

/// Tells the user something, and waits until it was read.
pub fn tell(text: &str, level: Level) {
    let level = match level {
        Level::Info => rfd::MessageLevel::Info,
        Level::Warning => rfd::MessageLevel::Warning,
        Level::Error => rfd::MessageLevel::Error,
    };
    rfd::MessageDialog::new().set_level(level).set_title("enderpearl").set_description(text).show();
}

pub fn open(target: &Path) {
    let (verb, target) = (wide("open"), wide(target));
    unsafe { ShellExecuteW(null_mut(), verb.as_ptr(), target.as_ptr(), null(), null(), SW_SHOWNORMAL) };
}

// ---------------------------------------------------------------- sign-in

const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const RUN_VALUE: &str = "enderpearl";
/// Where Task Manager's Startup page keeps what was switched off there.
const APPROVED_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

/// Whether enderpearl starts when the user signs in.
pub fn login_item() -> bool {
    let read = |key: &str, kind| {
        let mut data = [0u8; 2048];
        let mut size = data.len() as u32;
        let (key, value) = (wide(key), wide(RUN_VALUE));
        let into = data.as_mut_ptr().cast();
        let code =
            unsafe { RegGetValueW(HKEY_CURRENT_USER, key.as_ptr(), value.as_ptr(), kind, null_mut(), into, &mut size) };
        (code == ERROR_SUCCESS).then_some(data[0])
    };
    // The first byte is odd for a program that Windows must not start.
    read(RUN_KEY, RRF_RT_REG_SZ).is_some() && read(APPROVED_KEY, RRF_RT_REG_BINARY).is_none_or(|first| first & 1 == 0)
}

pub fn set_login_item(on: bool) -> Result<()> {
    let (key, value) = (wide(RUN_KEY), wide(RUN_VALUE));
    let code = unsafe {
        // The latest choice counts, also over an older one in Task Manager.
        RegDeleteKeyValueW(HKEY_CURRENT_USER, wide(APPROVED_KEY).as_ptr(), value.as_ptr());
        if on {
            let data = wide(format!("\"{}\" --tray", std::env::current_exe()?.display()));
            let size = size_of_val(&data[..]) as u32;
            RegSetKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), value.as_ptr(), REG_SZ, data.as_ptr().cast(), size)
        } else {
            match RegDeleteKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), value.as_ptr()) {
                ERROR_FILE_NOT_FOUND => ERROR_SUCCESS,
                code => code,
            }
        }
    };
    if code == ERROR_SUCCESS { Ok(()) } else { Err(Error::from_raw_os_error(code as i32)) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hotkeys_are_read() {
        assert_eq!(parse_hotkey("Alt+E"), Some((MOD_ALT, u32::from(b'E'))));
        assert_eq!(parse_hotkey("ctrl + shift + f5"), Some((MOD_CONTROL | MOD_SHIFT, u32::from(VK_F5))));
        assert_eq!(parse_hotkey("Alt+Space"), Some((MOD_ALT, u32::from(VK_SPACE))));
        for bad in ["E", "", "Alt", "Alt+", "Alt+Foo", "Alt+F99"] {
            assert_eq!(parse_hotkey(bad), None, "{bad}");
        }
    }

    #[test]
    fn paths_compare_as_windows_does() {
        assert!(same_path(Path::new(r"F:\Beacon\"), Path::new("f:/beacon")));
        assert!(!same_path(Path::new(r"F:\beacon"), Path::new(r"F:\beacon2")));
    }

    #[test]
    fn a_fresh_environment_has_the_basics() {
        let env = user_env().unwrap();
        for name in ["PATH", "SystemRoot", "LOCALAPPDATA", "USERPROFILE"] {
            assert!(env.iter().any(|(k, v)| k.eq_ignore_ascii_case(name) && !v.is_empty()), "{name} is missing");
        }
    }

    #[test]
    fn a_pipe_carries_both_directions_at_once() {
        let name = format!("enderpearl-test-{}", std::process::id());
        let server = Pipe::accept(&name, true).unwrap();
        assert!(Pipe::accept(&name, true).is_err(), "the name is taken");
        let client = std::thread::spawn(move || {
            use std::io::{Read, Write};
            let mut file = connect(&name).unwrap();
            let mut got = [0; 5];
            file.read_exact(&mut got).unwrap(); // while the server is already waiting to read
            file.write_all(&got).unwrap();
        });
        server.wait().unwrap();
        std::thread::scope(|scope| {
            let reading = scope.spawn(|| {
                let mut got = [0; 5];
                let n = server.read(&mut got).unwrap();
                got[..n].to_vec()
            });
            std::thread::sleep(std::time::Duration::from_millis(50));
            server.write(b"hello").unwrap();
            assert_eq!(reading.join().unwrap(), b"hello");
        });
        client.join().unwrap();
    }
}
