//! What the preview shows: a part of a file, a picture, or the README of a project.

use std::io::Read;
use std::path::{Path, PathBuf};

const MAX_LINES: usize = 400;
const MAX_WIDTH: usize = 400;
/// Lines shown before the one that a search has found.
const BEFORE: usize = 80;
/// Of a larger file only the start is read, and a larger picture is not shown.
const MAX_BYTES: u64 = 8 << 20;
const MAX_README: u64 = 64 << 10;

#[derive(Debug, PartialEq)]
pub enum Preview {
    /// The lines from `from` on, which counts from 1. `more`: others follow.
    Text { from: usize, lines: Vec<String>, more: bool },
    Picture { kind: &'static str, bytes: Vec<u8> },
    /// Why there is nothing to see.
    Nothing(&'static str),
}

pub fn file(path: &Path, line: Option<usize>) -> Result<Preview, String> {
    let about = std::fs::metadata(path).map_err(|_| "This file is not there any more.")?;
    if about.is_dir() {
        return Ok(Preview::Nothing("A folder."));
    }
    let whole = about.len() <= MAX_BYTES;
    if let Some(kind) = picture(path) {
        if !whole {
            return Ok(Preview::Nothing("This picture is too large for a preview."));
        }
        return Ok(Preview::Picture { kind, bytes: std::fs::read(path).map_err(|e| e.to_string())? });
    }
    let Some(text) = text(&read(path, MAX_BYTES)?) else { return Ok(Preview::Nothing("No preview: this is not a text file.")) };
    if text.trim().is_empty() {
        return Ok(Preview::Nothing("This file is empty."));
    }
    let from = line.map_or(1, |line| line.saturating_sub(BEFORE).max(1));
    let mut rest = text.lines().skip(from - 1);
    let lines = rest.by_ref().take(MAX_LINES).map(|line| line.chars().take(MAX_WIDTH).collect()).collect();
    Ok(Preview::Text { from, lines, more: !whole || rest.next().is_some() })
}

/// The README at the top of a project: the one in Markdown, if there are several.
pub fn readme(project: &Path) -> Option<String> {
    let rank = |path: &PathBuf| {
        let name = path.file_name()?.to_str()?.to_lowercase();
        let (stem, kind) = name.split_once('.').unwrap_or((&name, ""));
        (stem == "readme").then_some(())?;
        ["md", "markdown", "", "txt", "rst", "adoc"].iter().position(|known| *known == kind)
    };
    let files = std::fs::read_dir(project).ok()?.flatten().map(|entry| entry.path()).filter(|path| path.is_file());
    let (_, best) = files.filter_map(|path| Some((rank(&path)?, path))).min()?;
    text(&read(&best, MAX_README).ok()?).filter(|text| !text.trim().is_empty())
}

fn read(path: &Path, most: u64) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    let file = std::fs::File::open(path).map_err(|e| format!("This file cannot be read: {e}"))?;
    file.take(most).read_to_end(&mut bytes).map_err(|e| format!("This file cannot be read: {e}"))?;
    Ok(bytes)
}

/// None: these bytes are no text.
fn text(bytes: &[u8]) -> Option<String> {
    let wide = |order: fn([u8; 2]) -> u16| {
        let units: Vec<u16> = bytes[2..].chunks_exact(2).map(|pair| order([pair[0], pair[1]])).collect();
        Some(String::from_utf16_lossy(&units))
    };
    match bytes {
        [0xff, 0xfe, ..] => wide(u16::from_le_bytes),
        [0xfe, 0xff, ..] => wide(u16::from_be_bytes),
        _ if bytes.iter().take(8000).any(|byte| *byte == 0) => None,
        _ => Some(String::from_utf8_lossy(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes)).into_owned()),
    }
}

fn picture(path: &Path) -> Option<&'static str> {
    Some(match path.extension()?.to_str()?.to_lowercase().as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "svg" => "image/svg+xml",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_is_shown_around_the_line_that_was_found() {
        let dir = std::env::temp_dir().join(format!("enderpearl-preview-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("a.txt");
        std::fs::write(&path, (1..=1000).map(|n| format!("line {n}\r\n")).collect::<String>()).unwrap();
        let shown = |line| match file(&path, line).unwrap() {
            Preview::Text { from, lines, more } => (from, lines.first().cloned().unwrap(), lines.len(), more),
            other => panic!("{other:?}"),
        };
        assert_eq!(shown(None), (1, "line 1".into(), 400, true));
        assert_eq!(shown(Some(30)), (1, "line 1".into(), 400, true));
        assert_eq!(shown(Some(900)), (820, "line 820".into(), 181, false));
        for (bytes, what) in [(&b"a\0b"[..], "not a text"), (b" \n", "empty")] {
            std::fs::write(&path, bytes).unwrap();
            assert!(matches!(file(&path, None).unwrap(), Preview::Nothing(why) if why.contains(what)));
        }
        std::fs::write(&path, b"\xff\xfeh\0i\0").unwrap();
        assert!(matches!(file(&path, None).unwrap(), Preview::Text { lines, .. } if lines == ["hi"]));
        std::fs::write(dir.join("x.PNG"), [1, 2, 0]).unwrap();
        assert_eq!(file(&dir.join("x.PNG"), None).unwrap(), Preview::Picture { kind: "image/png", bytes: vec![1, 2, 0] });
        assert!(file(&dir.join("gone"), None).is_err());
        assert_eq!(readme(&dir), None);
        std::fs::write(dir.join("readme.txt"), "plain").unwrap();
        std::fs::write(dir.join("ReadMe.md"), "# marked").unwrap();
        assert_eq!(readme(&dir).as_deref(), Some("# marked"));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
