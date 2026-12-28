//! enderpearl: Alt+E opens an overlay to jump between VS Code projects, files and tabs. This file
//! starts it and answers for the page. What is on screen, the overlay and the tray icon, is in src/app.
#![cfg_attr(windows, windows_subsystem = "windows")]

#[cfg_attr(windows, path = "app/windows.rs")]
#[cfg_attr(not(windows), path = "app/linux.rs")]
mod app;
mod bridge;
mod core;
mod git;
mod helper;
mod icon;
mod preview;
mod project;
mod search;
mod settings;
#[cfg_attr(windows, path = "sys/windows.rs")]
#[cfg_attr(not(windows), path = "sys/linux.rs")]
mod sys;
mod vscode;
mod wsl;

use std::borrow::Cow;
use std::path::Path;
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use wry::http::{Request, Response};
use wry::{NewWindowResponse, WebContext, WebViewBuilder};

use crate::core::{Core, Ui};
use crate::settings::Settings;

type Fault = Box<dyn std::error::Error>;

fn main() {
    if let Err(error) = run() {
        sys::tell(&error.to_string(), sys::Level::Error);
        std::process::exit(1);
    }
}

fn run() -> Result<(), Fault> {
    // Started by hand it shows itself; at sign-in it stays in the tray.
    let option = std::env::args().nth(1).unwrap_or_default();
    let home = settings::home();
    if option == "--quit" {
        let _ = bridge::tell_running(&helper::pipe_name(&home), "quit"); // or it does not run
        return Ok(());
    }
    let (settings, problem) = Settings::load(&home);
    app::run(home, settings, problem, option != "--tray")
}

/// Makes the core, which listens from now on. None: enderpearl is running already, so that one shows itself.
fn start(home: &Path, settings: &Settings, ui: impl Fn(Ui) + Send + Sync + 'static) -> Result<Option<Arc<Core>>, Fault> {
    let core = Core::new(home.to_owned(), settings.clone(), ui);
    if core.listen().is_ok() {
        return Ok(Some(core));
    }
    bridge::tell_running(&helper::pipe_name(home), "show").map_err(|e| format!("enderpearl cannot open its pipe: {e}"))?;
    Ok(None)
}

/// The page of the overlay, ready to be put into its window.
fn page<'a>(context: &'a mut WebContext, core: &Arc<Core>, picture: &Arc<Mutex<Vec<u8>>>, answer: impl Fn(Ui) + Send + Sync + 'static) -> WebViewBuilder<'a> {
    // WebView2 has a scheme of its own only as a host.
    const PAGE: &str = if cfg!(windows) { "http://ender.localhost/" } else { "ender://localhost/" };
    let (asked, looked, shown, answer) = (core.clone(), core.clone(), picture.clone(), Arc::new(answer));
    WebViewBuilder::new_with_web_context(context)
        .with_transparent(true)
        .with_custom_protocol("ender".into(), move |_, request| serve(&request, &shown, &looked))
        .with_url("ender://localhost/index.html")
        .with_ipc_handler(move |message| receive(message.body(), &asked, &answer))
        // The page is part of the program. Nothing may lead it elsewhere.
        .with_navigation_handler(|url| url.starts_with(PAGE))
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        .with_drag_drop_handler(|_| true)
}

/// One request of the page: { id, name, args, project }. Each runs on its own thread, so a slow one never
/// freezes the overlay.
fn receive(body: &str, core: &Arc<Core>, answer: &Arc<impl Fn(Ui) + Send + Sync + 'static>) {
    let Ok(mut message) = serde_json::from_str::<Value>(body) else { return };
    let (core, answer) = (core.clone(), answer.clone());
    std::thread::spawn(move || {
        let args = message["args"].take();
        let reply = core.handle(message["name"].as_str().unwrap_or_default(), args, message["project"].as_str());
        let (ok, value) = match reply {
            Ok(value) => (true, value),
            Err(error) => (false, json!(error)),
        };
        answer(Ui::Script(format!("ender.reply({}, {ok}, {value})", message["id"])));
    });
}

/// A file of the page. One that is missing here stops the page, and then Alt+E does nothing: the test
/// below compares this list with the folder.
fn file(name: &str) -> Option<&'static [u8]> {
    macro_rules! files {
        ($($name:literal),* $(,)?) => {
            match name {
                $($name => Some(&include_bytes!(concat!("../ui/", $name))[..]),)*
                _ => None,
            }
        };
    }
    files!(
        "index.html", "overlay.css", "theme.css", "app.js", "card.js", "choice.js", "commands.js", "core.js", "create.js", "discard.js",
        "gits.js", "keys.js", "model.js", "preview.js", "projects.js", "repository.js", "search.js", "switch.js", "switcher.js", "tabs.js",
        "tree.js", "font/inter-latin.woff2", "font/inter-vietnamese.woff2",
    )
}

/// The files of the page, which are part of the program, the picture behind the overlay, and the one
/// in the preview.
fn serve(request: &Request<Vec<u8>>, picture: &Mutex<Vec<u8>>, core: &Core) -> Response<Cow<'static, [u8]>> {
    let name = request.uri().path().trim_start_matches('/');
    let (pictured, bytes) = if name == "preview" { core.pictured.lock().unwrap().clone() } else { Default::default() };
    let body = match name {
        "shot.bmp" => Some(Cow::Owned(picture.lock().unwrap().clone())),
        "preview" => Some(Cow::Owned(bytes)),
        _ => file(name).map(Cow::Borrowed),
    };
    let kind = match request.uri().path().rsplit('.').next().unwrap_or_default() {
        "html" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" => "text/javascript; charset=utf-8",
        "woff2" => "font/woff2",
        "/preview" => pictured,
        _ => "image/bmp",
    };
    let status = if body.is_some() { 200 } else { 404 };
    Response::builder()
        .status(status)
        .header("Content-Type", kind)
        .header("Cache-Control", "no-store")
        .body(body.unwrap_or_default())
        .expect("a valid response")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_file_of_the_page_is_in_the_program() {
        let page = String::from_utf8_lossy(file("index.html").unwrap());
        for folder in ["", "font/"] {
            for entry in std::fs::read_dir(format!("ui/{folder}")).unwrap().flatten() {
                let name = format!("{folder}{}", entry.file_name().to_string_lossy());
                if ![".html", ".css", ".js", ".woff2"].iter().any(|kind| name.ends_with(kind)) {
                    continue; // the folder of the fonts, and their licence
                }
                let used = !name.ends_with(".js") || page.contains(&format!("src=\"{name}\""));
                assert!(file(&name).is_some(), "{name} is not in files!");
                assert!(used, "{name} is not in ui/index.html");
            }
        }
    }
}
