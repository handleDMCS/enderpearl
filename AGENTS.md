# Agent instructions

enderpearl is a tray program in Rust for Windows and Linux (KDE Plasma) with one overlay (WebView2 or
WebKitGTK, plain HTML, CSS and JavaScript): Alt+E jumps between VS Code projects, files and tabs. README.md has every key and what
each piece of data comes from. Read it first, and keep it true.

It stands alone. Do not add code, styles or paths that depend on another project on this computer.

## Where things are

| Path | What |
|---|---|
| `src/main.rs` | The start, the files of the page, and its line to the program |
| `src/app/windows.rs`, `src/app/linux.rs` | The window, the tray and the key, once for each system. `main.rs` picks one |
| `src/app/kwin.rs`, `src/app/layer.rs` | Linux: what KWin is asked for (window in front, focus, key), and the overlay as a layer with blur |
| `src/core.rs` | Every request the page can make (`Core::handle`) |
| `src/bridge.rs`, `src/helper.rs` | The line to VS Code (a named pipe, on Linux a socket), and the installer of the helper |
| `src/vscode.rs` | What VS Code keeps on disk. Works without the helper |
| `src/project.rs`, `src/search.rs` | The files of a project, and ripgrep |
| `src/git.rs`, `src/wsl.rs` | The gits in the settings and their scans, and the paths in WSL |
| `src/preview.rs` | What the preview reads |
| `src/sys/windows.rs`, `src/sys/linux.rs` | The same functions for each system: files, programs, dialogs, the line. The only place for calls of the Windows API |
| `install.cmd`, `install.sh`, `linux/` | The installers, and the icon and menu entry for Linux |
| `helper/` | The VS Code extension: one file, no interface |
| `ui/app.js` | Puts the page together, the global keys, and the line to the program |
| `ui/core.js`, `ui/theme.css` | How components work, the base style, the icons; the palette |
| `ui/model.js` | Logic without a page: matching, ranking, selections. Node can load it |
| `ui/tree.js` | The tree with the marquee, used by `tabs.js` and `repository.js` |
| `ui/search.js` | The search field and the list under it |
| `ui/projects.js`, `ui/switcher.js` | The project card: what is in it, and how it unfolds |
| `ui/preview.js` | The panel on the left. The other parts tell it what the user is on: `look()` |
| `ui/switch.js`, `ui/gits.js` | The card before a switch, and the one behind the gear. Both are a `ui/card.js` with `ui/commands.js` in it |
| `ui/create.js` | What the switch card asks of a new project |
| `ui/choice.js`, `ui/discard.js` | The plain questions |
| `ui/keys.js` | The list of the keys that work right now. `legend()` in `ui/app.js` fills it |

## How the overlay behaves

The owner chose these. Ask before changing one.

- The projects, the search and the open tabs stay in the middle of the screen. The repository pops
  out on the right, the preview on the left. In a window too narrow for that, the first two share the
  width and there is no preview.
- The selection is blue in the repository, where Enter and Tab open it, and red in the open tabs,
  where they close it.
- That holds only while the tree with the keyboard has something selected. With nothing selected,
  also after Ctrl+Z took back the last of it, and in the search field, Enter and Tab do what they
  always do.
- Only one of the two trees has a selection: beginning one ends the other. Ctrl+Z is for the tree with the
  keyboard.
- At the bottom of the panel with the keyboard is a bulleted list of the keys of that moment, also while the
  marquee is drawn. It names no key that would do something else, has at most six lines, and keeps its height, on
  the cards too: what moves between press and release of the mouse is not clicked. The other panel only says how to come there.
- Esc never closes enderpearl while something is open or selected, while the keyboard is outside of the search,
  or while the search has text. It steps back to the empty search first, and closes from there.
- What only informs has no line of its own at the bottom: how VS Code is stands in the project card, and the
  numbers of files and of what is selected in the title bars of the two lists.
- The keyboard begins in the search, or in the projects while VS Code is closed or has no tab open, as if Tab had gone there.
- Tab in the empty search goes to the projects, as ↑ does. Tab there goes back, but only if the user did
  nothing in between.
- Ctrl+F searches in files. Ctrl+Shift+F is not used. The lines that it finds are in the list under the
  field, and the repository shows only the tree of their files.
- **Nothing starts WSL but a tick or an open.** This computer has 8 GB of memory. Every git in the list is
  unticked at first, and an unticked one is never scanned. Reading `\\wsl.localhost\...` starts it too, even
  to see whether a file is there: ask `wsl::asleep` first.
- The preview of a project is its README, or else its last commits, or else it says that neither is there.
- A project that is new to VS Code and in no repository is asked about `git init`, after the switch card.
- A new project is made from one card, the switch card with more in it, and has no second question about git. Nothing
  is made before "Create". If it cannot be made, the card comes back with the reason and what was filled in. None can be
  made in WSL for now.
- Nothing is lost without a question: deleting asks and goes to the Recycle Bin, and VS Code asks
  about unsaved changes.

## Rules

- **Both systems stay whole.** What differs goes into `src/sys` or `src/app`, with the same name on both sides, and not into
  `cfg` lines all over. On the page: `Pearl.ui.windows`, and the functions for paths in `ui/model.js`.
- **The page runs in two engines.** WebKitGTK is not Chromium: it calls Shift+Tab "Unidentified" (`ui/core.js` corrects that). The
  page tests use Chromium, so try new keys in the program on Linux too.
- **No framework and no build step for the page.** A component is one file with its markup, style and
  behaviour, as the top of `ui/core.js` describes. What it needs is handed in through its props.
- **A new file in `ui/` goes in two lists:** `ui/index.html`, and `files!` in `src/main.rs`. Without the
  second the page stops and Alt+E does nothing. The page tests read the folder directly and do not notice:
  `cargo test` does.
- **Colours come from `ui/theme.css`**, each with a light and a dark value.
- **After a change in `helper/`, raise the version in `helper/package.json`**, or the new helper is
  not installed.
- **What starts after a switch starts while `helper/extension.js` loads**, from the file that `helper::leave` writes. Do not
  move it to `activate()` or to the pipe: VS Code runs other extensions before those, for seconds.
- **What VS Code keeps on disk about a project may not be what it goes by.** While it runs, it has the state of every
  project that it opened in memory, and does not see a change on the disk. The helper has to do it there too.
- **The overlay must work without the helper**, read only where it has to be.
- **A key that is new, or does something else now, is told in `keys()`** of the same component, beside the code
  that handles it. For Esc, that is the `what` of `onEscape()`.
- **Every letter typed must reach a field by itself.** Move the cursor and let the key land: do not
  insert the text by hand.
- Comments say why, in plain and short sentences. Match the ones around them.

## Before you finish

1. Run the tests. The page tests need `playwright-core`, installed in a folder outside this
   repository, and a Chromium such as the installed Chrome.

       cargo test
       node --test tests/model.test.js
       PLAYWRIGHT_CORE=<folder> CHROMIUM=<program> node --test tests/page.test.cjs

2. A change in behaviour gets a test. For a change in the look, take screenshots with
   `tests/page.cjs`, dark and light, wide and narrow, and look at them.
3. Update README.md, and CHANGELOG.md under "Unreleased".
4. Hot-install it so the owner can try it right away. On Linux that is `./install.sh`, and then
   `pgrep -x enderpearl; ls $XDG_RUNTIME_DIR/enderpearl-*.sock`. On Windows:
   - Run `install.cmd` by its full path (`cmd /c "F:\enderpearl\install.cmd"` in PowerShell, or
     `cmd //c 'F:\enderpearl\install.cmd'` in Git Bash). It builds, sends `--quit` to any running
     instance, installs the new binary, updates the Start menu shortcut, and starts `--tray`.
   - In a separate command, verify both the process and its named pipe are alive:

         Get-Process enderpearl; Get-ChildItem \\.\pipe\ | Where-Object Name -like '*enderpearl*'

   - Some agent runners reap child processes when a command exits, killing the `enderpearl.exe`
     started by `install.cmd`. If `Get-Process enderpearl` finds nothing, launch it in a
     long-running daemon/background task with `-Wait` (required because `enderpearl.exe` is a GUI
     binary, so PowerShell would otherwise return immediately and tear it down):

         $bin = if ($env:CARGO_HOME) { "$env:CARGO_HOME\bin" } else { "$env:USERPROFILE\.cargo\bin" }
         Start-Process -FilePath "$bin\enderpearl.exe" -ArgumentList '--tray' -Wait

     Then re-run the process and pipe check to confirm it is listening. On the next iteration,
     `install.cmd`'s `--quit` stops that daemon cleanly before replacing the binary.
5. Commit or push only when the owner asks.

The page tests answer for the program with made-up data. Say so when something was not tried with a
real VS Code. README.md, "Development", tells how to run a second copy beside the installed one.
