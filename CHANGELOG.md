# Changelog

## Unreleased
- It runs on Linux with KDE Plasma 6 on Wayland: `./install.sh`. README.md, "On Linux", tells what is different there
- Fixed: the recent projects were empty with newer versions of VS Code, which keep that list in `~/.vscode-shared`
- Fixed: a trial copy with a VS Code profile of its own put its projects into the recent ones of the real VS Code
- Fixed: "Close all open tabs" did nothing in a project that VS Code had open before, since it was started
- Agents that start after a switch take the place of the terminals that VS Code brings back from the last session. Those stayed beside them, empty
- A tab that shows no file, such as the Welcome page or the settings, is a row of its own in the open tabs, with an icon of its own. It looked like a file in a folder "Elsewhere", which now has only files from outside of the project
- With no tab open in VS Code, or VS Code closed, Alt+E begins in the projects, not in the search of paths. Tab or Esc goes to the search
- Agents start seconds earlier after a switch: the helper starts them while it loads, and no longer waits for the other extensions of VS Code
- New projects: type a name in the project picker, or take "New project…". One card asks for the folder, `git init`, a README, the agents and the window, and then makes and opens it. Not in WSL for now
- Fixed stale tabs after a VS Code helper reconnect and stale open-window status in the project picker
- The switch card follows terminal and unsaved tab changes and waits for the latest settings before switching
- A save in the project refreshes the preview and search in files. An older search can no longer cancel a newer one
- Changing the workspace updates the repository and drops requests that belong to the previous project
- Fixed a selection under Elsewhere moving to a different tab when an earlier tab closed
- The projects, the search and the open tabs stand in the middle of the screen, and the repository pops out on the right
- What a search finds is listed under the field, for the keyboard, and stands in the repository as a tree, for the mouse
- The selection is blue in the repository, where Enter and Tab open it, and red in the open tabs, where they close it
- Ctrl+F searches in files, in place of Ctrl+Shift+F, and the matches in a file can be folded. The lines are in the list only; the repository shows the files that have them
- ↓ in the empty search goes to the open tabs, and Shift+Tab goes on to the repository
- A preview on the left: the text or picture of a file, the README or the last commits of a project
- The project search can find every repository on this computer, through the gits that are ticked behind the new gear. None is at first, so WSL is not started for it
- A folder that is new to VS Code and in no repository is asked about `git init` before it opens
- Projects in WSL are in the list, and open in a window of VS Code's WSL extension
- The panel with the keyboard lists the keys that work at this moment and what they will do, also while the marquee is drawn. Cards and questions do so too
- Clarified the wording of the live hotkey footnotes across panels, menus, selections, and cards
- How VS Code is stands in the project card, and the number of files, or of those selected, in the bar above them. They had a line at the bottom before
- The panel of the repository has the name of the project on top, in place of "Repository"
- Only one of the two lists has a selection: beginning a blue one ends the red one, and the other way round
- Tab in the empty search goes to the projects, as ↑ does, and Tab again goes back if nothing was done there
- Esc with a selection, or with the keyboard outside of the search, ends the selection and goes back to the search, and with text in the search it empties that. It closed enderpearl before
- The project card does not show its key, ↑, any more. The key works as before
- Fixed: in a search, a folder looked selected when only files that the search hides were

## 0.3.0 - 2026-12-26
- Type in the project picker to find a project by any part of its name or path, the older ones of VS Code's list too
- Shift+Del takes the lit project off the list

## 0.2.1 - 2026-12-26
- ↑ in the search goes to the projects, in place of Ctrl+O

## 0.2.0 - 2026-12-26
- The project card shows its key, Ctrl+O
- The switch card lists agents by label. A click on a label unfolds its command, ready to edit
- Fixed: Ctrl+O put the cursor on the project that is open already, not on the previous one

## 0.1.0 - 2026-12-26
- Alt+E opens an overlay over VS Code, or over the screen when VS Code is not in front
- The 10 most recent projects, from VS Code's own list, and a switch that can start agents and close tabs
- The project tree: search paths, search in files, select with the marquee, create, delete
- The open tabs as a small tree: go to them, close them
