//! Full-text search with the ripgrep that comes with VS Code, started as VS Code starts it.

use std::io::{BufRead, BufReader, Read};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::{Value, json};

const MAX_MATCHES: usize = 2000;
/// Results go to the page in batches this far apart.
const BATCH: Duration = Duration::from_millis(60);
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct Query {
    pub serial: u64,
    pub query: String,
    pub case: bool,
    pub word: bool,
    pub regex: bool,
}

#[derive(Default)]
pub struct Search(Mutex<Running>);

#[derive(Default)]
struct Running {
    serial: u64,
    stopped: bool,
    child: Option<Child>,
}

impl Search {
    pub fn stop(&self) {
        let mut running = self.0.lock().unwrap();
        running.stopped = true;
        let child = running.child.take();
        drop(running);
        Self::finish(child);
    }

    fn finish(child: Option<Child>) {
        if let Some(mut child) = child {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    // Requests run on separate threads. Even starting ripgrep can finish out of order.
    pub fn cancel_older(&self, serial: u64) -> bool {
        let mut running = self.0.lock().unwrap();
        if serial <= running.serial {
            return false;
        }
        running.serial = serial;
        running.stopped = false;
        let child = running.child.take();
        drop(running);
        Self::finish(child);
        true
    }

    /// Runs one search to its end, and stops the one before it. `found` gets the results.
    pub fn run(&self, ripgrep: &Path, root: &Path, excludes: &[String], q: &Query, found: impl Fn(Value)) -> Result<(), String> {
        use std::os::windows::process::CommandExt;
        if !self.cancel_older(q.serial) || q.query.trim().is_empty() {
            return Ok(());
        }
        let mut command = Command::new(ripgrep);
        command.args(["--json", "--no-config", "--no-messages", "--hidden", "--follow", "--crlf"]);
        // VS Code reads the project's own .gitignore files, not those above it nor the global one.
        command.args(["--no-require-git", "--no-ignore-parent", "--no-ignore-global"]);
        command.arg(if q.case { "--case-sensitive" } else { "--ignore-case" });
        command.args((!q.regex).then_some("--fixed-strings")).args(q.word.then_some("--word-regexp"));
        command.args(excludes.iter().map(|glob| format!("--glob=!{glob}")));
        command.args(["--regexp", &q.query, "--", "."]).current_dir(root);
        command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).creation_flags(CREATE_NO_WINDOW);
        let mut child = command.spawn().map_err(|e| format!("The search did not start: {e}"))?;
        let (output, mut errors) = (child.stdout.take().unwrap(), child.stderr.take().unwrap());
        let mut running = self.0.lock().unwrap();
        if running.serial != q.serial || running.stopped {
            drop(running);
            Self::finish(Some(child));
            return Ok(());
        }
        running.child = Some(child);
        drop(running);

        let current = || {
            let running = self.0.lock().unwrap();
            running.serial == q.serial && running.child.is_some()
        };
        let (mut batch, mut matches, mut total, mut sent) = (Vec::new(), Vec::new(), 0, Instant::now());
        for line in BufReader::new(output).lines() {
            let Ok(line) = line else { break };
            if !current() {
                return Ok(());
            }
            let Ok(event) = serde_json::from_str::<Value>(&line) else { continue };
            match event["type"].as_str() {
                Some("match") => {
                    total += 1;
                    matches.extend(preview(&event["data"]));
                }
                // The matches of a file come together, so a batch never splits them.
                Some("end") if !matches.is_empty() => {
                    let path = event["data"]["path"]["text"].as_str().unwrap_or_default().replace('\\', "/");
                    let path = path.strip_prefix("./").unwrap_or(&path);
                    batch.push(json!({ "path": path, "matches": std::mem::take(&mut matches) }));
                    if sent.elapsed() > BATCH && total < MAX_MATCHES {
                        found(json!({ "serial": q.serial, "files": std::mem::take(&mut batch) }));
                        sent = Instant::now();
                    }
                }
                _ => {}
            }
            if total >= MAX_MATCHES && matches.is_empty() {
                break;
            }
        }
        let mut running = self.0.lock().unwrap();
        if running.serial != q.serial || running.child.is_none() {
            return Ok(());
        }
        let mut child = running.child.take().unwrap();
        drop(running);
        let limited = total >= MAX_MATCHES;
        if limited {
            let _ = child.kill();
        }
        let mut problem = String::new();
        let _ = errors.read_to_string(&mut problem);
        let _ = child.wait();
        if total == 0 && !problem.trim().is_empty() {
            // Of a wrong regular expression, the last line says what is wrong.
            return Err(problem.trim().lines().last().unwrap_or_default().trim_start_matches("rg: ").to_owned());
        }
        found(json!({ "serial": q.serial, "files": batch, "done": true, "limited": limited }));
        Ok(())
    }
}

/// One matching line, short enough to show. Offsets count as JavaScript and VS Code do: in UTF-16.
fn preview(data: &Value) -> Option<Value> {
    const BEFORE: usize = 48;
    const LENGTH: usize = 260;
    let line = data["lines"]["text"].as_str()?.trim_end();
    let units = |text: &str| text.encode_utf16().count();
    let spans: Vec<(usize, usize)> = data["submatches"]
        .as_array()?
        .iter()
        .filter_map(|m| Some((m["start"].as_u64()? as usize, (m["end"].as_u64()? as usize).min(line.len()))))
        .filter(|(start, end)| start <= end && line.is_char_boundary(*start) && line.is_char_boundary(*end))
        .collect();
    let (first, last) = *spans.first()?;
    let mut from = line.len() - line.trim_start().len();
    let near = line[..first].char_indices().rev().nth(BEFORE).map_or(0, |(at, _)| at);
    let cut = near > from;
    from = from.max(near).min(first);
    let to = line[from..].char_indices().nth(LENGTH).map_or(line.len(), |(at, _)| from + at);
    let mark = if cut { "…" } else { "" };
    let shown: Vec<[usize; 2]> = spans
        .iter()
        .filter(|(start, end)| *start >= from && *end <= to)
        .map(|(start, end)| [start, end].map(|at| units(mark) + units(&line[from..*at])))
        .collect();
    Some(json!({
        "line": data["line_number"], "column": units(&line[..first]), "end": units(&line[..last]),
        "text": format!("{mark}{}", &line[from..to]), "spans": shown,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_late_request_cannot_cancel_a_newer_search() {
        let search = Search::default();
        assert!(search.cancel_older(3));
        assert!(!search.cancel_older(2));
        search.stop();
        assert!(!search.cancel_older(1));
        assert!(search.cancel_older(4));
    }

    fn line(text: &str, start: usize, end: usize) -> Value {
        preview(&json!({ "line_number": 7, "lines": { "text": text }, "submatches": [{ "start": start, "end": end }] })).unwrap()
    }

    #[test]
    fn a_match_is_shown_without_its_indent_and_counted_in_utf16() {
        assert_eq!(line("    let x = 1;\r\n", 8, 9), json!({ "line": 7, "column": 8, "end": 9, "text": "let x = 1;", "spans": [[4, 5]] }));
        // "é" is two bytes and one unit, "😀" four bytes and two units.
        assert_eq!(line("é😀x", 6, 7), json!({ "line": 7, "column": 3, "end": 4, "text": "é😀x", "spans": [[3, 4]] }));
    }

    #[test]
    fn a_long_line_is_cut_around_the_match() {
        let text = format!("{}needle{}", "a".repeat(5000), "b".repeat(5000));
        let shown = line(&text, 5000, 5006);
        let text = shown["text"].as_str().unwrap();
        let (start, end) = (shown["spans"][0][0].as_u64().unwrap() as usize, shown["spans"][0][1].as_u64().unwrap() as usize);
        assert!(text.chars().count() < 300);
        assert_eq!(text.chars().skip(start).take(end - start).collect::<String>(), "needle");
        assert_eq!(shown["column"], 5000);
    }

    /// With VS Code's own ripgrep, where VS Code is installed.
    #[test]
    fn it_searches_as_vs_code_does() {
        let Some(ripgrep) = crate::vscode::VsCode::find().and_then(|code| code.ripgrep()) else { return };
        let dir = std::env::temp_dir().join(format!("enderpearl-search-{}", std::process::id()));
        for (path, text) in [("a.txt", "Hello (world"), ("skip/b.txt", "hello"), ("sub/c.txt", "say hello\nhellos"), (".gitignore", "d.txt"), ("d.txt", "hello")] {
            let path = dir.join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        let run = |q: Query| {
            let all = Mutex::new(Vec::new());
            let result = Search::default().run(&ripgrep, &dir, &["**/skip".into()], &Query { serial: 1, ..q }, |v| all.lock().unwrap().push(v));
            let mut found: Vec<String> = all.into_inner().unwrap().iter().flat_map(|v| v["files"].as_array().unwrap().clone())
                .map(|f| format!("{}:{}", f["path"].as_str().unwrap(), f["matches"].as_array().unwrap().len())).collect();
            found.sort();
            result.map(|()| found)
        };
        let query = |text: &str| Query { query: text.into(), ..Query::default() };
        assert_eq!(run(query("hello")).unwrap(), ["a.txt:1", "sub/c.txt:2"]);
        assert_eq!(run(Query { case: true, ..query("hello") }).unwrap(), ["sub/c.txt:2"]);
        assert_eq!(run(Query { word: true, ..query("hello") }).unwrap(), ["a.txt:1", "sub/c.txt:1"]);
        assert_eq!(run(query("(world")).unwrap(), ["a.txt:1"]);
        assert_eq!(run(Query { regex: true, ..query("^hello.$") }).unwrap(), ["sub/c.txt:1"]);
        assert!(run(Query { regex: true, ..query("(world") }).unwrap_err().contains("unclosed group"));
        assert_eq!(run(query("-e")).unwrap(), [""; 0]);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
