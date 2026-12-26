//! Packs helper/ as a VS Code extension and installs it, once per version. That is the version in
//! helper/package.json, not enderpearl's own: after an update VS Code asks to restart its extensions.

use std::path::Path;

use serde_json::Value;

use crate::vscode::VsCode;

const MANIFEST: &str = include_str!("../helper/package.json");
const CODE: &str = include_str!("../helper/extension.js");

/// The name of the pipe. A test with a home of its own gets a pipe of its own.
pub fn pipe_name(home: &Path) -> String {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let mut hasher = DefaultHasher::new();
    crate::win::plain(home).hash(&mut hasher);
    format!("enderpearl-{:016x}", hasher.finish())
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
    manifest["enderpearl"]["pipe"] = pipe_name(home).into();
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

    /// Windows' own tar reads .zip files too.
    #[test]
    fn the_package_can_be_unpacked() {
        let dir = std::env::temp_dir().join(format!("enderpearl-zip-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("x.zip"), zip(&[("a/one.txt", "first".into()), ("a/two.txt", "đôi".into())])).unwrap();
        let tar = Path::new(&std::env::var_os("SystemRoot").unwrap()).join(r"System32\tar.exe");
        let done = std::process::Command::new(tar).args(["-xf", "x.zip"]).current_dir(&dir).status().unwrap();
        assert!(done.success());
        assert_eq!(std::fs::read_to_string(dir.join("a/one.txt")).unwrap(), "first");
        assert_eq!(std::fs::read_to_string(dir.join("a/two.txt")).unwrap(), "đôi");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
