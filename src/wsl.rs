//! Folders inside WSL. enderpearl names them as Windows sees them: \\wsl.localhost\Ubuntu\home\me.
//!
//! Touching such a path starts its distro, and with it a virtual machine that takes gigabytes of
//! memory. That is for the user to decide. So before anything reads one on the side, for a preview
//! or to see whether it is still there, it asks `asleep`. On Linux nothing is in WSL.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use crate::sys;

/// A folder or file as its own distro knows it.
#[derive(Debug, PartialEq)]
pub struct Place {
    pub distro: String,
    /// With "/" between the parts, and one before the first.
    pub path: String,
}

/// None: the path is not in WSL.
pub fn place(path: &Path) -> Option<Place> {
    if cfg!(windows) { parse(path) } else { None }
}

fn parse(path: &Path) -> Option<Place> {
    let text = path.to_string_lossy().replace('/', "\\");
    let start = [r"\\wsl.localhost\", r"\\wsl$\"].into_iter().find(|s| text.get(..s.len()).is_some_and(|t| t.eq_ignore_ascii_case(s)))?;
    let (distro, path) = text[start.len()..].split_once('\\').unwrap_or((&text[start.len()..], ""));
    (!distro.is_empty()).then(|| Place { distro: distro.into(), path: format!("/{}", path.trim_end_matches('\\').replace('\\', "/")) })
}

pub fn windows(distro: &str, path: &str) -> PathBuf {
    PathBuf::from(format!(r"\\wsl.localhost\{distro}{}", path.trim_end_matches('/').replace('/', "\\")))
}

/// As VS Code names a folder in WSL, which it opens in a window of its Remote extension.
pub fn uri(place: &Place) -> String {
    let encode = |text: &str| -> String {
        let plain = |b: u8| b.is_ascii_alphanumeric() || b"-._~/".contains(&b);
        text.bytes().map(|b| if plain(b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
    };
    format!("vscode-remote://wsl%2B{}{}", encode(&place.distro), encode(&place.path))
}

/// The distros that run. Asking does not start any.
pub fn awake() -> Vec<String> {
    let mut command = Command::new("wsl.exe");
    command.args(["--list", "--running", "--quiet"]).env("WSL_UTF8", "1").stdin(Stdio::null());
    let output = sys::quiet(&mut command).output().ok().filter(|output| output.status.success());
    let text = output.map(|output| String::from_utf8_lossy(&output.stdout).replace('\0', "")).unwrap_or_default(); // it can be UTF-16
    text.lines().map(|line| line.trim().to_owned()).filter(|line| !line.is_empty()).collect()
}

/// The distro that reading this path would start.
pub fn asleep(path: &Path) -> Option<String> {
    let distro = place(path)?.distro;
    (!awake().iter().any(|other| other.eq_ignore_ascii_case(&distro))).then_some(distro)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_path_in_wsl_goes_there_and_back() {
        let path = Path::new(r"\\wsl.localhost\Ubuntu\home\me\a b");
        let there = parse(path).unwrap();
        assert_eq!((there.distro.as_str(), there.path.as_str()), ("Ubuntu", "/home/me/a b"));
        assert_eq!(windows(&there.distro, &there.path), path);
        assert_eq!(uri(&there), "vscode-remote://wsl%2BUbuntu/home/me/a%20b");
        assert_eq!(parse(Path::new(r"\\WSL$\Debian")).unwrap(), Place { distro: "Debian".into(), path: "/".into() });
        for other in [r"F:\wsl.localhost\x", r"\\server\share", r"\\wsl.localhost\"] {
            assert_eq!(parse(Path::new(other)), None, "{other}");
        }
    }
}
