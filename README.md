# enderpearl

Alt+E: jump between VS Code projects, files and tabs. A small Windows program in Rust, with a tray icon
and one overlay. Its look and its tree started in an earlier overlay for Google AI Studio.

Install or update: `install.cmd`. To start it with Windows, tick "Start when I sign in" in the tray menu.

## Keys

| Key | What it does |
|---|---|
| Alt+E | Open, from any program. Again, or Esc: close |
| type | Search paths. Tab completes, Enter opens and leaves, Ctrl+Enter opens and stays |
| Ctrl+Shift+F | Search in all files, with VS Code's own ripgrep and its exclude settings. Ctrl+P: back to paths |
| ↑ in the search | From the first row up to the recent projects, with the cursor on the previous one: Alt+E, ↑, Enter goes back to it |
| type in the projects | Find any project that VS Code remembers by a part of its name or path. ↑ ↓ Enter take one, Shift+Del takes it off the list |
| Ctrl+N | New file. A name that ends with `/` is a folder |
| click, double click | Open and stay, open and leave |
| Space, Ctrl+click, Shift+click, marquee | Select. Enter opens the selection, Ctrl+Z takes back one step |
| Del | Move the selection to the Recycle Bin, after a question. In the open tabs: close them |
| middle click, ✕ | Close the tab of this file |
| Shift+Tab | To the open tabs and back |

## Switching projects

The card asks what to start in the terminal and whether to close the project's old tabs, and keeps the answers.
Each agent is a label; a click on it (or → on its tick) unfolds the command, ready to edit. Enter is done, Shift+Enter
a new line. The commands are typed into VS Code's terminal exactly as they are written, one terminal each, so any agent
works. A label can be changed in settings.json (`name`).

- Switching in the same window ends the terminals of that window, as VS Code always does. The card says so.
- Files with unsaved changes are never dropped: VS Code asks about them before it leaves a project.
- A project that is open in another window is gone to, without the card.
- Agents start once VS Code has loaded its extensions, some seconds after the project appears.

## How it works

| What | From where |
|---|---|
| Recent projects | `User/globalStorage/state.vscdb` of VS Code |
| Open tabs, live | the helper, through VS Code's API |
| Open tabs without the helper | `User/workspaceStorage/<id>/state.vscdb`, read only |
| Open, close, create, delete, terminals | the helper. Without it, files are opened with VS Code's command line, and tabs cannot be closed |
| Search in files | the `rg.exe` that comes with VS Code |

The helper (`helper/`) is a VS Code extension of one file without any interface. enderpearl installs it once per
version. It talks to enderpearl over a named pipe of this computer only. After a change in `helper/`, raise the version in its
package.json, or the new helper is not installed.

Settings are in `%LOCALAPPDATA%\enderpearl\settings.json`; the key is read at the start.

## Development

    cargo test
    node --test tests/model.test.js
    PLAYWRIGHT_CORE=<folder> CHROMIUM=<program> node --test tests/page.test.cjs

To try it beside the installed one, set `ENDERPEARL_HOME`, `ENDERPEARL_USER_DATA_DIR` and
`ENDERPEARL_EXTENSIONS_DIR` to empty folders: it then uses a VS Code profile of its own.
Give that copy another `hotkey` in its settings.json.
