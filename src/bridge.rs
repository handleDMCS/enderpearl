//! The line to the helper in each VS Code window (helper/extension.js): JSON, one message per line,
//! over a named pipe. A helper tells the state of its window whenever that changes, and answers
//! requests. The pipe also takes "show" and "quit" from a second start of enderpearl.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::{Value, json};

use crate::vscode::Tab;
use crate::win::Pipe;

/// How long VS Code may take for something. It can be busy for a while after a window opens.
const PATIENCE: Duration = Duration::from_secs(20);

pub enum News {
    /// A window told its state, for the first time when `new`.
    State { window: Arc<Window>, new: bool },
    Gone(u64),
    Show,
    Quit,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct State {
    pub folder: Option<PathBuf>,
    pub focused: bool,
    pub tabs: Vec<Tab>,
    pub terminals: Vec<String>,
}

pub struct Window {
    pub id: u64,
    pipe: Pipe,
    writing: Mutex<()>,
    state: Mutex<State>,
    /// When it last had the focus: the greatest number is the window used last.
    focused: AtomicU64,
    waiting: Mutex<HashMap<u64, Sender<Result<(), String>>>>,
}

#[derive(Default)]
pub struct Bridge {
    windows: Mutex<Vec<Arc<Window>>>,
    clock: AtomicU64,
}

impl Read for &Window {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        self.pipe.read(buffer)
    }
}

impl Window {
    pub fn folder(&self) -> Option<PathBuf> {
        self.state.lock().unwrap().folder.clone()
    }

    pub fn state(&self) -> State {
        self.state.lock().unwrap().clone()
    }

    fn write(&self, message: &Value) -> Result<(), String> {
        let _turn = self.writing.lock().unwrap();
        self.pipe.write(format!("{message}\n").as_bytes()).map_err(|_| "VS Code has closed this window.".into())
    }

    /// Asks for something without waiting for it: a switch ends the helper that should answer.
    pub fn tell(&self, name: &str, args: Value) -> Result<(), String> {
        self.write(&json!({ "id": 0, "name": name, "args": args }))
    }

    pub fn ask(&self, name: &str, args: Value) -> Result<(), String> {
        static SERIAL: AtomicU64 = AtomicU64::new(1);
        let id = SERIAL.fetch_add(1, Ordering::Relaxed);
        let (answer, answered) = channel();
        self.waiting.lock().unwrap().insert(id, answer);
        let result = self.write(&json!({ "id": id, "name": name, "args": args })).and_then(|()| {
            let start = Instant::now();
            answered.recv_timeout(PATIENCE).unwrap_or_else(|_| {
                Err(if start.elapsed() >= PATIENCE { "VS Code does not answer." } else { "VS Code has closed this window." }.into())
            })
        });
        self.waiting.lock().unwrap().remove(&id);
        result
    }
}

impl Bridge {
    /// Listens from now on. Fails when another enderpearl does already.
    pub fn serve(self: &Arc<Self>, name: String, news: impl Fn(News) + Send + Sync + 'static) -> std::io::Result<()> {
        let mut next = Pipe::accept(&name, true)?;
        let (bridge, news) = (self.clone(), Arc::new(news));
        std::thread::spawn(move || {
            loop {
                if next.wait().is_ok() {
                    // The next one listens before this one is served, so nobody finds the pipe missing.
                    let after = accept(&name);
                    let (bridge, news, pipe) = (bridge.clone(), news.clone(), std::mem::replace(&mut next, after));
                    std::thread::spawn(move || bridge.follow(pipe, &*news));
                } else {
                    next = accept(&name);
                }
            }
        });
        Ok(())
    }

    fn follow(&self, pipe: Pipe, news: &(impl Fn(News) + ?Sized)) {
        let window = Arc::new(Window {
            id: self.clock.fetch_add(1, Ordering::Relaxed) + 1,
            pipe,
            writing: Mutex::default(),
            state: Mutex::default(),
            focused: AtomicU64::new(0),
            waiting: Mutex::default(),
        });
        let mut new = true;
        for line in BufReader::new(&*window).lines() {
            let Some(message) = line.ok().and_then(|l| serde_json::from_str::<Value>(&l).ok()) else { break };
            if message["show"] == true {
                news(News::Show);
            } else if message["quit"] == true {
                news(News::Quit);
            } else if let Some(id) = message["id"].as_u64() {
                let answer = match message["ok"] == true {
                    true => Ok(()),
                    false => Err(message["error"].as_str().unwrap_or("VS Code could not do this.").to_owned()),
                };
                if let Some(asked) = window.waiting.lock().unwrap().remove(&id) {
                    let _ = asked.send(answer);
                }
            } else if let Ok(state) = State::deserialize(&message["state"]) {
                if state.focused {
                    window.focused.store(self.clock.fetch_add(1, Ordering::Relaxed) + 1, Ordering::Relaxed);
                }
                *window.state.lock().unwrap() = state;
                if new {
                    self.windows.lock().unwrap().push(window.clone());
                }
                news(News::State { window: window.clone(), new });
                new = false;
            }
        }
        window.waiting.lock().unwrap().clear(); // which ends their waiting
        self.windows.lock().unwrap().retain(|other| other.id != window.id);
        if !new {
            news(News::Gone(window.id));
        }
    }

    pub fn windows(&self) -> Vec<Arc<Window>> {
        self.windows.lock().unwrap().clone()
    }

    /// The window that the user was in last. Among windows that never had the focus, the newest.
    pub fn last_used(&self) -> Option<Arc<Window>> {
        self.windows().into_iter().max_by_key(|w| (w.focused.load(Ordering::Relaxed), w.id))
    }
}

fn accept(name: &str) -> Pipe {
    loop {
        match Pipe::accept(name, false) {
            Ok(pipe) => return pipe,
            Err(_) => std::thread::sleep(Duration::from_secs(1)),
        }
    }
}

/// Tells the enderpearl that is running to "show" itself or to "quit".
pub fn tell_running(name: &str, what: &str) -> std::io::Result<()> {
    use std::io::Write;
    std::fs::OpenOptions::new().write(true).open(format!(r"\\.\pipe\{name}"))?.write_all(format!("{{\"{what}\":true}}\n").as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::File;
    use std::io::Write;

    fn connect(name: &str) -> (File, BufReader<File>) {
        let path = format!(r"\\.\pipe\{name}");
        let file = (0..50)
            .find_map(|_| {
                std::thread::sleep(Duration::from_millis(20));
                std::fs::OpenOptions::new().read(true).write(true).open(&path).ok()
            })
            .unwrap();
        (file.try_clone().unwrap(), BufReader::new(file))
    }

    #[test]
    fn windows_come_answer_and_go() {
        let name = format!("enderpearl-bridge-{}", std::process::id());
        let bridge = Arc::new(Bridge::default());
        let (tell, told) = channel();
        let tell = Mutex::new(tell);
        bridge.serve(name.clone(), move |news| drop(tell.lock().unwrap().send(news))).unwrap();
        assert!(Arc::new(Bridge::default()).serve(name.clone(), |_| {}).is_err(), "only one enderpearl listens");
        let next = || told.recv_timeout(Duration::from_secs(5)).unwrap();

        let (mut a, mut a_in) = connect(&name);
        a.write_all(b"{\"state\":{\"folder\":\"F:\\\\a\",\"focused\":true}}\n").unwrap();
        assert!(matches!(next(), News::State { new: true, .. }));
        let (mut b, b_in) = connect(&name);
        b.write_all(b"{\"state\":{\"folder\":null,\"focused\":false}}\n").unwrap();
        next();
        assert_eq!(bridge.last_used().unwrap().state().folder, Some(PathBuf::from(r"F:\a")));

        let window = bridge.last_used().unwrap();
        let asking = std::thread::spawn(move || (window.ask("open", json!({ "x": 1 })), window.ask("open", json!({}))));
        for reply in ["{\"id\":ID,\"ok\":true}\n", "{\"id\":ID,\"ok\":false,\"error\":\"no\"}\n"] {
            let mut line = String::new();
            a_in.read_line(&mut line).unwrap();
            let id = serde_json::from_str::<Value>(&line).unwrap()["id"].to_string();
            a.write_all(reply.replace("ID", &id).as_bytes()).unwrap();
        }
        assert_eq!(asking.join().unwrap(), (Ok(()), Err("no".into())));

        // A window that closes ends the waiting at once.
        let window = bridge.last_used().unwrap();
        let asking = std::thread::spawn(move || window.ask("open", json!({})));
        a_in.read_line(&mut String::new()).unwrap();
        drop((a, a_in));
        assert!(asking.join().unwrap().unwrap_err().contains("closed"));
        assert!(matches!(next(), News::Gone(_)));
        assert_eq!(bridge.windows().len(), 1);
        tell_running(&name, "show").unwrap();
        assert!(matches!(next(), News::Show));
        drop((b, b_in));
    }
}
