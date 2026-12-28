# enderpearl

Alt+E: jump between VS Code projects, files and tabs. A small program in Rust for Windows, and for Linux with
KDE Plasma, with a tray icon and one overlay.

Install or update: `install.cmd` on Windows, `./install.sh` on Linux. To start it with the computer, tick "Start when I
sign in" in the tray menu.

## Keys

| Key | What it does |
|---|---|
| Alt+E | Open, from any program. Again: close. The keyboard is in the search of paths, or in the recent projects while VS Code is closed or has no tab open. Tab goes from there to the search |
| Esc | One step back. What is open closes: a card, a question, a menu, a marquee being drawn. Then the selection ends and the keyboard goes back to the search. In the search it empties the text, which Ctrl+Z brings back. From the empty search, Esc closes enderpearl |
| type | Search paths. The matches are listed under the field, the best first, and stand in the repository as a tree. Tab completes, Enter opens and leaves, Ctrl+Enter opens and stays |
| Ctrl+F | Search in all files, with VS Code's own ripgrep and its exclude settings. Ctrl+P: back to paths. The lines are listed under the field, and the repository shows the files that have them. The lines of a file fold: click its arrow, or ← → once ↓ has gone to a row. More than 10 are folded at the start |
| ↓ in the empty search | To the open tabs. ↑ on the first one goes back |
| ↑ in the search | From the first row up to the recent projects, with the cursor on the previous one: Alt+E, ↑, Enter goes back to it |
| Tab in the empty search | To the recent projects too. Another Tab goes back, unless you did something there in between |
| type in the projects | Find any project that VS Code remembers by a part of its name or path, and with the gear beside it every repository on this computer. ↑ ↓ Enter take one, Shift+Del takes it off VS Code's list. When nothing is found, Enter starts a new project of that name |
| Ctrl+N | New file. A name that ends with `/` is a folder |
| click, double click | Open and stay, open and leave |
| Space, Ctrl+click, Shift+click, marquee | Select: blue in the repository, red in the open tabs. Only one of the two has a selection: beginning one ends the other |
| Enter, Tab with a selection | Blue: open it, Enter leaves and Tab stays. Red: close it. With nothing selected, and in the search, the keys do what they always do |
| Ctrl+Z | Take back the last selection in this tree. In the open tabs, after that: open again what was closed last |
| Del | Move the selection to the Recycle Bin (on Linux: the Trash), after a question. In the open tabs: close them |
| middle click, ✕ | Close the tab of this file |
| Shift+Tab | From the search to the open tabs, to the repository and back |

At the bottom of the panel with the keyboard stands a list of the keys that work at this moment, and what each will do.
It follows what you do: another row, a selection, a marquee while you draw it, an open menu. A card has a list of its own.

## Preview

The panel on the left shows what the cursor or the resting mouse is on, before you open it. In a window narrower than
1180 pixels there is no room for it.

- A file: its text, or its picture. For a match of a search in files: the place of the match. It is the file as saved.
- A project or a folder: the start of its README, or else its last commits, or else that neither is there.
- With the cursor on nothing: the current project.

While the overlay is open, saving a file in the project updates its preview and runs the current search in files
again. The tree follows new files, renames and deletions. Changes in a tab that has yet to be saved stay in VS Code.

## Finding projects with git

The gear beside the projects lists the gits of this computer: the one of Windows and the one in WSL, and others that you
add, such as `wsl -d Debian git` or `"D:\my git\git.exe"`. The search of the projects goes through the repositories of
those that are ticked, all in one list.

- None is ticked at first, and a scan starts only for one that is. WSL needs memory: its first scan starts it. After that
  it is scanned again only while it runs anyway, or with "Scan now".
- git cannot list the repositories of a computer. So enderpearl looks for `.git` folders: on the built-in drives by
  itself, which takes about a second, and inside WSL through the git there. It leaves out hidden folders, `node_modules`,
  `AppData` and the folders of the system.
- What was found is kept in `repositories.json` beside the settings. Windows is looked through again after a minute, when
  you search the projects.
- The tick is for the scan only. For the commits in the preview, and for `git init`, enderpearl takes the first git of the
  list that fits the folder. It never starts WSL for a preview.
- A project in WSL opens in a window of VS Code's WSL extension, which has to be installed.

On Linux there is one git in the list at first, and what is said about WSL and Windows does not apply. The scan goes through your
home folder and the disks that are mounted below `/mnt`.

## Switching projects

The card asks what to start in the terminal and whether to close the project's old tabs, and keeps the answers.
Each agent is a label; a click on it (or → on its tick) unfolds the command, ready to edit. Enter is done, Shift+Enter
a new line. The commands are typed into VS Code's terminal exactly as they are written, one terminal each, so any agent
works. A label can be changed in settings.json (`name`).

- Switching in the same window ends the terminals of that window, as VS Code always does. The card says so.
- Files with unsaved changes are never dropped: VS Code asks about them before it leaves a project.
- "Close all open tabs" closes everything that the project had open, the Welcome page too, but no unsaved file. If VS Code
  had the project open before, since it was started, you can see the tabs for a moment before the helper closes them.
- A project that is open in another window is gone to, without the card.
- If that window closes just as you pick it, pick the project again to see the switch card.
- The warning about terminals and unsaved tabs follows changes in VS Code while the card is open.
- A folder that VS Code has never opened, and that is in no repository, brings a second question: `git init` first, or open
  it without git. Esc gives up the switch.
- Agents start as soon as VS Code begins to load its extensions, some seconds after the switch. In a project that VS Code does not
  trust yet, they wait for your answer.
- VS Code brings back the terminals of a project's last session, with their text but without what ran in them. What starts
  takes their place, and that of the empty one VS Code may open. With nothing ticked, they come back as always.

## A new project

Type its name in the projects and take "New project", which is lit when no project matches. A full path, such as
`D:\work\pawn`, says where it goes as well. Without a search, "New project…" stands under the recent ones.

One card asks for the rest, and nothing is made before Enter or "Create":

- The name, and the folder it goes in: beside the current project, unless you type or choose another. The line on top tells
  the whole path, or why it cannot go there.
- `git init`, ticked at first. It is out of use inside a repository, and where no git of the list works.
- A `README.md` with the name as its title, not ticked at first.
- What the switch card asks: the agents for the terminal, and whether to use a new window.

The ticks are kept for the next time. If a step fails, git for example, what was made is taken away again, and the card comes
back with the reason and with what you filled in. New projects cannot be made in WSL for now.

## How it works

| What | From where |
|---|---|
| Recent projects | `~/.vscode-shared/sharedStorage/state.vscdb` of VS Code. Older versions: `User/globalStorage/state.vscdb` |
| Open tabs, live | the helper, through VS Code's API |
| Open tabs without the helper | `User/workspaceStorage/<id>/state.vscdb`, read only |
| Open, close, create, delete, terminals | the helper. Without it, files are opened with VS Code's command line, and tabs cannot be closed |
| What to start after a switch, and whether to close the old tabs | `start.json` beside the settings. The helper of that project takes it away as it loads, within two minutes |
| Search in files | the ripgrep that comes with VS Code |
| Repositories | `.git` folders on the drives, and in WSL for a git that is ticked |
| Commits in the preview | `git log` |
| A new project | enderpearl makes the folder, and runs `git init` in it |

The helper (`helper/`) is a VS Code extension of one file without any interface. enderpearl installs it once per
version. It talks to enderpearl over a named pipe of this computer only, on Linux over a socket that only you can open. After a change in `helper/`, raise the version in its
package.json, or the new helper is not installed.
If VS Code asks for a reload after an update, reload the window to use the new helper. When it reconnects,
its live tabs take over from the cached list.

Settings are in `%LOCALAPPDATA%\enderpearl\settings.json`, on Linux in `~/.local/share/enderpearl/settings.json`; the key is
read at the start.

## On Linux

It needs KDE Plasma 6 on Wayland, and the packages `webkit2gtk-4.1` and `gtk-layer-shell`. Under another desktop it does not work:
Wayland lets no program see which window is in front or take a key for itself, so enderpearl asks KWin for both.

- Alt+E is a shortcut of KDE. System Settings, "Keyboard", "Shortcuts" shows it under enderpearl, and what you set there stays.
- The overlay is a layer above the windows (wlr-layer-shell), as large as the VS Code window in front. KWin blurs what is behind it.
- What enderpearl starts is a unit of its own under systemd, so VS Code stays when enderpearl ends.
- A message that is a window on Windows is a notification.
- To take it away: `enderpearl --quit`, then delete the files that `install.sh` names.

## Development

    cargo test
    node --test tests/model.test.js
    node --test tests/helper.test.cjs
    PLAYWRIGHT_CORE=<folder> CHROMIUM=<program> node --test tests/page.test.cjs
    cargo test this_computer -- --ignored --nocapture

The last one scans this computer and tells how long that takes. No test starts WSL.

On Linux you can see whether the version for Windows still compiles, without Windows. rusqlite needs a C compiler for
Windows: `x86_64-w64-mingw32-gcc`, or `zig cc -target x86_64-windows-gnu` in `CC_x86_64_pc_windows_gnu`.

    cargo check --tests --target x86_64-pc-windows-gnu

AGENTS.md tells where things are and what to keep to.

To try it beside the installed one, set `ENDERPEARL_HOME`, `ENDERPEARL_USER_DATA_DIR` and
`ENDERPEARL_EXTENSIONS_DIR` to empty folders: it then uses a VS Code profile of its own.
Give that copy another `hotkey` in its settings.json. If you start that VS Code by hand, add
`--shared-data-dir` with the folder `shared` in its profile, or its projects get into the list of the real one.
