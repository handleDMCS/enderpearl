//! Packs helper/ as a VS Code extension and installs it, once per version. That is the version in
//! helper/package.json, not enderpearl's own: after an update VS Code asks to restart its extensions.

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use serde_json::{Value, json};

use crate::sys;
use crate::vscode::VsCode;

const MANIFEST: &str = include_str!("../helper/package.json");
const CODE: &str = include_str!("../helper/extension.js");

/// What was left counts only if the project opens within this time. Later, a switch was given up.
const SWITCH: Duration = Duration::from_secs(120);

/// The name of the pipe. A test with a home of its own gets a pipe of its own.
pub fn pipe_name(home: &Path) -> String {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let mut hasher = DefaultHasher::new();
    sys::plain(home).hash(&mut hasher);
    format!("enderpearl-{:016x}", hasher.finish())
}

fn start_file(home: &Path) -> PathBuf {
    home.join("start.json")
}

/// What the helper of this project types into terminals when its window opens, and whether it closes the
/// tabs first. It is a file, because that is there as soon as the helper loads: an answer over the pipe
/// comes seconds later, after the other extensions. Nothing to do: what was left for another project is
/// taken back.
pub fn leave(home: &Path, folder: &Path, commands: &[String], clear: bool) -> Result<(), String> {
    let file = start_file(home);
    let done = if commands.is_empty() && !clear {
        std::fs::remove_file(&file).or_else(|e| if e.kind() == std::io::ErrorKind::NotFound { Ok(()) } else { Err(e) })
    } else {
        let until = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap_or_default() + SWITCH;
        let text = json!({ "folder": folder, "commands": commands, "clear": clear, "until": until.as_millis() as u64 }).to_string();
        std::fs::create_dir_all(home).and_then(|()| std::fs::write(&file, text))
    };
    done.map_err(|e| format!("The switch could not be prepared: {e}"))
}

/// Installs the helper, unless this version was installed before: a user who removes it in VS Code
/// does not get it back at the next start. `again` installs it all the same.
pub fn install(code: &VsCode, home: &Path, again: bool) -> Result<bool, String> {
    let mut manifest: Value = serde_json::from_str(MANIFEST).expect("helper/package.json");
    let version = manifest["version"].as_str().unwrap_or_default().to_owned();
    let note = home.join("helper.txt");
    if !again && std::fs::read_to_string(&note).is_ok_and(|installed| installed.trim() == version) {
        return Ok(false);
    }
    let vsix = home.join("enderpearl-helper.vsix");
    manifest["enderpearl"] = json!({ "pipe": sys::address(&pipe_name(home)), "start": start_file(home) });
    let files = [("extension/package.json", manifest.to_string()), ("extension/extension.js", CODE.to_owned())];
    std::fs::create_dir_all(home).and_then(|()| std::fs::write(&vsix, zip(&files))).map_err(|e| e.to_string())?;
    // VS Code's command line can crash at its end, after it has installed the helper.
    code.install(&vsix).or_else(|_| code.install(&vsix))?;
    std::fs::write(note, version).map_err(|e| e.to_string())?;
    Ok(true)
}

/// A .zip file that holds these texts as they are, without compression.
fn zip(files: &[(&str, String)]) -> Vec<u8> {
    let (mut out, mut directory) = (Vec::new(), Vec::new());
    for (name, text) in files {
        let start = out.len() as u32;
        let mut about = Vec::new();
        about.extend([20u8, 0, 0, 0, 0, 0, 0, 0, 0x21, 0]); // version 2.0, no flags, stored, 1980-01-01
        about.extend(crc32(text.as_bytes()).to_le_bytes());
        about.extend([text.len() as u32; 2].iter().flat_map(|n| n.to_le_bytes()));
        about.extend((name.len() as u32).to_le_bytes()); // the length of the name, and no extra field
        out.extend(b"PK\x03\x04");
        out.extend(&about);
        out.extend(name.as_bytes());
        out.extend(text.as_bytes());
        directory.extend(b"PK\x01\x02\x14\0");
        directory.extend(&about);
        directory.extend([0; 10]);
        directory.extend(start.to_le_bytes());
        directory.extend(name.as_bytes());
    }
    let (start, count) = (out.len() as u32, files.len() as u16);
    out.extend(&directory);
    out.extend(b"PK\x05\x06\0\0\0\0");
    out.extend([count; 2].iter().flat_map(|n| n.to_le_bytes()));
    out.extend((directory.len() as u32).to_le_bytes());
    out.extend(start.to_le_bytes());
    out.extend([0; 2]);
    out
}

fn crc32(data: &[u8]) -> u32 {
    !data.iter().fold(!0, |crc, byte| {
        (0..8).fold(crc ^ u32::from(*byte), |c, _| if c & 1 == 1 { c >> 1 ^ 0xedb8_8320 } else { c >> 1 })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_checksum_is_the_one_of_zip() {
        assert_eq!(crc32(b"123456789"), 0xcbf4_3926);
    }

    #[test]
    fn what_to_do_is_left_for_one_project_and_taken_back() {
        let home = std::env::temp_dir().join(format!("enderpearl-start-{}", std::process::id()));
        let project = Path::new(r"F:\Dự án");
        let read = || serde_json::from_str::<Value>(&std::fs::read_to_string(start_file(&home)).unwrap()).unwrap();
        leave(&home, project, &[], false).unwrap();
        leave(&home, project, &["claude".into(), "codex \"a b\"".into()], false).unwrap();
        let left = read();
        assert_eq!((&left["folder"], &left["commands"]), (&json!(project), &json!(["claude", "codex \"a b\""])));
        assert_eq!(left["clear"], false);
        let now = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_millis() as u64;
        assert!((now..=now + 120_000).contains(&left["until"].as_u64().unwrap()));
        leave(&home, project, &[], true).unwrap();
        assert_eq!((&read()["commands"], &read()["clear"]), (&json!([]), &json!(true)), "only the tabs");
        leave(&home, project, &[], false).unwrap();
        assert!(!start_file(&home).exists());
        std::fs::remove_dir_all(home).unwrap();
    }

    /// Windows' own tar reads .zip files too, and so does the one of Arch's package manager.
    #[test]
    fn the_package_can_be_unpacked() {
        let dir = std::env::temp_dir().join(format!("enderpearl-zip-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("x.zip"), zip(&[("a/one.txt", "first".into()), ("a/two.txt", "đôi".into())])).unwrap();
        let tar = std::env::var_os("SystemRoot").map_or("bsdtar".into(), |root| Path::new(&root).join(r"System32\tar.exe"));
        let done = std::process::Command::new(tar).args(["-xf", "x.zip"]).current_dir(&dir).status().unwrap();
        assert!(done.success());
        assert_eq!(std::fs::read_to_string(dir.join("a/one.txt")).unwrap(), "first");
        assert_eq!(std::fs::read_to_string(dir.join("a/two.txt")).unwrap(), "đôi");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
