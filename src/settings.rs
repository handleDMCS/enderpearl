//! What the user has chosen, kept in settings.json: in %LOCALAPPDATA%\enderpearl on Windows, and in
//! ~/.local/share/enderpearl on Linux.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    /// Opens enderpearl from anywhere. Read at the start only.
    pub hotkey: String,
    /// What the switch card offers to start in the terminal, typed there as it stands here.
    pub agents: Vec<Program>,
    /// The gits of this computer. A search of the projects goes through the repositories of those that
    /// are on. None is at first: a scan takes time, and one in WSL memory, too.
    pub git: Vec<Program>,
    /// Whether a project opens without the tabs it had the last time.
    pub clear_tabs: bool,
    pub new_window: bool,
    /// What a new project begins with: a repository, and a README with its name.
    pub git_init: bool,
    pub readme: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Program {
    /// The label on its card. Empty: the card names it after the program that it starts.
    #[serde(default)]
    pub name: String,
    pub command: String,
    #[serde(default)]
    pub on: bool,
}

impl Default for Settings {
    fn default() -> Settings {
        let off = |(name, command): (&str, &str)| Program { name: name.into(), command: command.into(), on: false };
        Settings {
            hotkey: "Alt+E".into(),
            agents: [("claude", "claude"), ("codex", "codex"), ("agy", "agy")].map(off).into(),
            git: if cfg!(windows) { vec![off(("Windows", "git")), off(("WSL", "wsl git"))] } else { vec![off(("Linux", "git"))] },
            clear_tabs: true,
            new_window: false,
            git_init: true,
            readme: false,
        }
    }
}

/// The folder that enderpearl keeps its own files in. A test sets ENDERPEARL_HOME.
pub fn home() -> PathBuf {
    let own = std::env::var_os("ENDERPEARL_HOME").map(PathBuf::from);
    let kept = std::env::var_os(if cfg!(windows) { "LOCALAPPDATA" } else { "XDG_DATA_HOME" }).map(PathBuf::from);
    own.unwrap_or_else(|| kept.unwrap_or_else(|| std::env::home_dir().unwrap_or_default().join(".local/share")).join("enderpearl"))
}

pub fn file(home: &Path) -> PathBuf {
    home.join("settings.json")
}

impl Settings {
    /// The settings, and what is wrong with the file when it cannot be read. It is then kept under
    /// another name, because the next save would write over it.
    pub fn load(home: &Path) -> (Settings, Option<String>) {
        let path = file(home);
        let Ok(text) = std::fs::read_to_string(&path) else { return (Settings::default(), None) };
        match serde_json::from_str(&text) {
            Ok(settings) => (settings, None),
            Err(error) => {
                let kept = path.with_extension("broken.json");
                let _ = std::fs::rename(&path, &kept);
                let text = format!("settings.json was not valid ({error}). It is now {}.", kept.display());
                (Settings::default(), Some(text))
            }
        }
    }

    pub fn save(&self, home: &Path) -> Result<(), String> {
        let write = || {
            std::fs::create_dir_all(home)?;
            let new = file(home).with_extension("tmp");
            std::fs::write(&new, serde_json::to_string_pretty(self)? + "\n")?;
            std::fs::rename(new, file(home))
        };
        write().map_err(|e: std::io::Error| format!("The settings could not be saved: {e}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_survive_a_round_trip_and_a_broken_file_is_kept() {
        let home = std::env::temp_dir().join(format!("enderpearl-settings-{}", std::process::id()));
        assert_eq!(Settings::load(&home), (Settings::default(), None));
        let mut settings = Settings::default();
        settings.agents.push(Program { name: "again".into(), command: "claude --resume".into(), on: true });
        settings.save(&home).unwrap();
        settings.git[0].on = true;
        settings.save(&home).unwrap();
        assert_eq!(Settings::load(&home).0, settings);
        std::fs::write(file(&home), r#"{"clearTabs": false}"#).unwrap();
        assert_eq!(Settings::load(&home).0, Settings { clear_tabs: false, ..Settings::default() });
        std::fs::write(file(&home), "{oops").unwrap();
        assert!(Settings::load(&home).1.is_some());
        assert_eq!(std::fs::read_to_string(home.join("settings.broken.json")).unwrap(), "{oops");
        std::fs::remove_dir_all(home).unwrap();
    }
}
