//! What only KWin can do under Wayland: tell where the user is, put a window in front, and listen for a key
//! wherever the keyboard is. The first two are small scripts that KWin runs and that answer over D-Bus, the
//! key is a global shortcut of KDE.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::path::PathBuf;
use std::rc::Rc;
use std::time::Duration;

use gtk::gio::{self, BusType, Cancellable, DBusCallFlags, DBusConnection, DBusNodeInfo, DBusSignalFlags};
use gtk::glib::{self, Variant, prelude::*};
use serde_json::{Value, json};

use super::layer::Area;
use crate::{Fault, sys};

const KWIN: &str = "org.kde.KWin";
const KEYS: &str = "org.kde.kglobalaccel";
/// How long a window of VS Code may take to open or to change its project.
const SWITCH: Duration = Duration::from_secs(20);

/// Before each script. isCode: the names that VS Code's packages give its windows.
const BEGIN: &str = r#"
const answer = value => callDBus(to, '/org/enderpearl', 'org.enderpearl', 'Answer', serial, JSON.stringify(value));
const isCode = w => w.normalWindow && /(^|\.)(vs)?code(-oss)?$/i.test(w.resourceClass);
const go = w => { w.minimized = false; workspace.activeWindow = w; };
"#;

const FRONT: &str = r#"
const w = workspace.activeWindow, screen = w ? w.output : workspace.activeScreen;
const area = w ? workspace.clientArea(KWin.MaximizeArea, w) : workspace.clientArea(KWin.MaximizeArea, screen, workspace.currentDesktop);
const box = r => [r.x, r.y, r.width, r.height].map(Math.round);
answer({ id: w ? String(w.internalId) : '', pid: w ? w.pid : 0, code: !!w && isCode(w),
  window: box(w ? w.frameGeometry : area), area: box(area), screen: box(screen.geometry) });
"#;

const ACTIVATE: &str = r#"
const w = workspace.stackingOrder.find(w => String(w.internalId) === args.id);
if (w) go(w);
answer(!!w);
"#;

/// The window with this project in its title. `wait`: until it opens, or until one changes to it.
/// Otherwise the one on top will do.
const ACTIVATE_CODE: &str = r#"
const all = [...workspace.stackingOrder].reverse().filter(isCode);
const named = w => args.name && w.caption.includes(args.name);
const there = all.find(named) || (!args.wait && all[0]);
const found = w => { go(w); answer(true); };
if (there) found(there);
else if (!args.wait) answer(false);
else {
  for (const w of all) w.captionChanged.connect(() => { if (named(w)) found(w); });
  workspace.windowAdded.connect(w => { if (isCode(w)) found(w); });
}
"#;

/// The window that the user is in.
#[derive(Clone, Debug, Default, PartialEq, serde::Deserialize)]
pub struct Front {
    pub id: String,
    pub pid: u32,
    /// It is one of VS Code.
    pub code: bool,
    pub window: Area,
    /// Its screen without the panel, and the whole of it.
    pub area: Area,
    pub screen: Area,
}

impl Front {
    /// Where the overlay goes: over a window of VS Code that is not too small for it.
    pub fn stage(&self) -> Area {
        let [_, _, width, height] = self.window;
        if self.code && width >= 760 && height >= 520 { self.window } else { self.area }
    }
}

type Waiting = Rc<RefCell<HashMap<String, Box<dyn FnOnce(Option<Value>)>>>>;

pub struct Kwin {
    bus: DBusConnection,
    /// The scripts that have yet to answer, and what to do then.
    waiting: Waiting,
    serial: Cell<u32>,
}

impl Kwin {
    pub fn new() -> Result<Kwin, Fault> {
        let bus = gio::bus_get_sync(BusType::Session, Cancellable::NONE)?;
        let waiting = Waiting::default();
        let about = "<node><interface name='org.enderpearl'><method name='Answer'>\
                     <arg type='s' direction='in'/><arg type='s' direction='in'/></method></interface></node>";
        let about = DBusNodeInfo::for_xml(about)?;
        let interface = about.lookup_interface("org.enderpearl").ok_or("no interface")?;
        let asked = waiting.clone();
        bus.register_object("/org/enderpearl", &interface)
            .method_call(move |_, _, _, _, _, answer, call| {
                call.return_value(None);
                let Some((serial, text)) = answer.get::<(String, String)>() else { return };
                let then = asked.borrow_mut().remove(&serial);
                if let Some(then) = then {
                    then(serde_json::from_str(&text).ok());
                }
            })
            .build()?;
        Ok(Kwin { bus, waiting, serial: Cell::new(0) })
    }

    /// Runs a script and hands over its answer, or None after this time.
    fn run(&self, script: &str, args: Value, patience: Duration, then: impl FnOnce(Option<Value>) + 'static) {
        self.serial.set(self.serial.get() + 1);
        let serial = self.serial.get().to_string();
        let name = format!("enderpearl-{}-{serial}", std::process::id());
        let file: PathBuf = sys::runtime().join(format!("{name}.js"));
        let to = self.bus.unique_name().unwrap_or_default();
        let head = format!("const to = {}, serial = {}, args = {args};", json!(to.as_str()), json!(serial));
        if let Err(error) = std::fs::write(&file, format!("{{{head}{BEGIN}{script}}}")) {
            eprintln!("enderpearl: no script for KWin: {error}");
            return then(None);
        }
        // Whatever comes first, the answer or the end of the patience, takes the script away again.
        let (bus, path, plugin) = (self.bus.clone(), file.clone(), name.clone());
        self.waiting.borrow_mut().insert(
            serial.clone(),
            Box::new(move |answer| {
                call(&bus, "/Scripting", "org.kde.kwin.Scripting", "unloadScript", &(plugin,).to_variant(), |_| {});
                let _ = std::fs::remove_file(path);
                then(answer);
            }),
        );
        let waiting = self.waiting.clone();
        glib::timeout_add_local_once(patience, move || {
            let then = waiting.borrow_mut().remove(&serial);
            if let Some(then) = then {
                then(None);
            }
        });
        let bus = self.bus.clone();
        let load = (file.to_string_lossy().as_ref(), name).to_variant();
        call(&self.bus, "/Scripting", "org.kde.kwin.Scripting", "loadScript", &load, move |loaded| {
            let id = loaded.and_then(|loaded| loaded.child_value(0).get::<i32>()).filter(|id| *id >= 0);
            if let Some(id) = id {
                call(&bus, &format!("/Scripting/Script{id}"), "org.kde.kwin.Script", "run", &().to_variant(), |_| {});
            }
        });
    }

    pub fn front(&self, patience: Duration, then: impl FnOnce(Option<Front>) + 'static) {
        self.run(FRONT, Value::Null, patience, |answer| {
            then(answer.and_then(|answer| serde_json::from_value(answer).ok()))
        });
    }

    pub fn activate(&self, window: &str) {
        self.run(ACTIVATE, json!({ "id": window }), Duration::from_secs(2), |_| {});
    }

    /// The window of VS Code with this project. `wait`: it may have yet to open.
    pub fn activate_code(&self, project: &str, wait: bool) {
        self.run(
            ACTIVATE_CODE,
            json!({ "name": project, "wait": wait }),
            if wait { SWITCH } else { Duration::from_secs(2) },
            |_| {},
        );
    }

    // ------------------------------------------------------------- the key

    /// Calls `pressed` with true for each press and with false for each release, whichever window has the
    /// keyboard. False when the key is no key or taken. The user can choose another one in System Settings,
    /// and that counts until the one in settings.json changes.
    pub fn on_hotkey(&self, text: &str, pressed: impl Fn(bool) + 'static) -> bool {
        const DEFAULT: u32 = 8;
        const PRESENT: u32 = 2;
        const NEW: u32 = 4;
        let Some(key) = parse_hotkey(text) else { return false };
        let keys = vec![([key, 0, 0, 0].to_vec(),)];
        let ask = |method: &str, args: Variant| {
            let (path, none) = ("/kglobalaccel", Cancellable::NONE);
            self.bus.call_sync(
                Some(KEYS),
                path,
                "org.kde.KGlobalAccel",
                method,
                Some(&args),
                None,
                DBusCallFlags::NONE,
                2000,
                none,
            )
        };
        let action = action();
        let before =
            ask("defaultShortcutKeys", (&action,).to_variant()).ok().and_then(|old| old.get::<(Vec<(Vec<i32>,)>,)>());
        let changed = before.is_some_and(|(before,)| {
            before.first().is_some_and(|(old,)| old.first().is_some_and(|old| *old != 0 && *old != key))
        });
        let _ = ask("doRegister", (&action,).to_variant());
        let _ = ask("setShortcutKeys", (&action, &keys, DEFAULT).to_variant());
        let flags = if changed { PRESENT | NEW } else { PRESENT };
        let now = ask("setShortcutKeys", (&action, &keys, flags).to_variant())
            .ok()
            .and_then(|now| now.get::<(Vec<(Vec<i32>,)>,)>());
        let Some(component) = ask("getComponent", ("enderpearl",).to_variant())
            .ok()
            .and_then(|path| path.child_value(0).get::<glib::variant::ObjectPath>())
        else {
            return false;
        };
        let pressed = Rc::new(pressed);
        for (signal, down) in [("globalShortcutPressed", true), ("globalShortcutReleased", false)] {
            let pressed = pressed.clone();
            let listening = self.bus.subscribe_to_signal(
                Some(KEYS),
                Some("org.kde.kglobalaccel.Component"),
                Some(signal),
                Some(component.as_str()),
                Some("enderpearl"),
                DBusSignalFlags::NONE,
                move |_| pressed(down),
            );
            std::mem::forget(listening); // as long as enderpearl runs
        }
        now.is_some_and(|(now,)| now.iter().any(|(keys,)| keys.first().is_some_and(|key| *key != 0)))
    }

    /// Gives the key back, so that it does what it did without enderpearl.
    pub fn forget_hotkey(&self) {
        let (path, args) = ("/kglobalaccel", (&action(),).to_variant());
        let _ = self.bus.call_sync(
            Some(KEYS),
            path,
            "org.kde.KGlobalAccel",
            "setInactive",
            Some(&args),
            None,
            DBusCallFlags::NONE,
            500,
            Cancellable::NONE,
        );
    }
}

/// The name of the shortcut: of its group and its own, for KDE and then for the user.
fn action() -> Vec<String> {
    ["enderpearl", "open", "enderpearl", "Jump between VS Code projects, files and tabs"].map(str::to_owned).into()
}

fn call(
    bus: &DBusConnection,
    path: &str,
    interface: &str,
    method: &str,
    args: &Variant,
    then: impl FnOnce(Option<Variant>) + 'static,
) {
    bus.call(
        Some(KWIN),
        path,
        interface,
        method,
        Some(args),
        None,
        DBusCallFlags::NONE,
        2000,
        Cancellable::NONE,
        |answer| {
            then(answer.map_err(|error| eprintln!("enderpearl: KWin: {error}")).ok());
        },
    );
}

/// Reads "Alt+E" as Qt's number for it.
fn parse_hotkey(text: &str) -> Option<i32> {
    let mut modifiers = 0;
    let mut key = None;
    for part in text.split('+').map(|p| p.trim().to_ascii_uppercase()) {
        match part.as_str() {
            "ALT" => modifiers |= 0x0800_0000,
            "CTRL" | "CONTROL" => modifiers |= 0x0400_0000,
            "SHIFT" => modifiers |= 0x0200_0000,
            "WIN" | "META" | "SUPER" => modifiers |= 0x1000_0000,
            "SPACE" => key = Some(0x20),
            _ => {
                let byte = *part.as_bytes().first()?;
                let function =
                    part.strip_prefix('F').and_then(|n| n.parse::<i32>().ok()).filter(|n| (1..25).contains(n));
                key = Some(match function {
                    Some(n) => 0x0100_0030 + n - 1,
                    None if part.len() == 1 && byte.is_ascii_alphanumeric() => i32::from(byte),
                    None => return None,
                });
            }
        }
    }
    key.filter(|_| modifiers != 0).map(|key| modifiers | key)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hotkeys_are_read() {
        assert_eq!(parse_hotkey("Alt+E"), Some(0x0800_0045));
        assert_eq!(parse_hotkey("ctrl + shift + f5"), Some(0x0600_0000 | 0x0100_0034));
        assert_eq!(parse_hotkey("Win+Space"), Some(0x1000_0020));
        for bad in ["E", "", "Alt", "Alt+", "Alt+Foo", "Alt+F99"] {
            assert_eq!(parse_hotkey(bad), None, "{bad}");
        }
    }

    #[test]
    fn the_overlay_covers_vs_code_unless_that_is_small() {
        let front = Front { code: true, window: [100, 50, 1200, 900], area: [0, 0, 1920, 1040], ..Front::default() };
        assert_eq!(front.stage(), front.window);
        assert_eq!(Front { code: false, ..front.clone() }.stage(), front.area);
        assert_eq!(Front { window: [0, 0, 700, 900], ..front.clone() }.stage(), front.area);
    }
}
