// The part of enderpearl that runs inside VS Code: one per window. It tells the app
// which project, tabs and terminals the window has, and does what the app asks through
// VS Code's own API. No interface, no settings, and nothing happens while the app is off.
const net = require('node:net');
const vscode = require('vscode');
const manifest = require('./package.json');

const { window, workspace, commands, Uri } = vscode;
const PIPE = '\\\\.\\pipe\\' + manifest.enderpearl.pipe;
const RETRY = 2000; // ms between looks for the app
const GROUPS = ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth'];

let socket = null, timer = null, soon = null, ended = false;

// The app names what is in WSL as Windows sees it: \\wsl.localhost\Ubuntu\home\me. VS Code has a
// name of its own for it, and opens it in a window of its Remote extension.
const WSL = /^\\\\wsl(?:\.localhost|\$)\\([^\\]+)(.*)$/i;
function toRemote(path) {
  const [, distro, rest] = WSL.exec(path) ?? [];
  return distro ? Uri.from({ scheme: 'vscode-remote', authority: 'wsl+' + distro, path: rest.replaceAll('\\', '/') || '/' }) : Uri.file(path);
}
// A window without that extension can show such a file as well, under its name in Windows.
const toUri = path => (vscode.env.remoteName === 'wsl' ? toRemote(path) : Uri.file(path));
function toPath(uri) {
  if (uri?.scheme === 'file') return uri.fsPath;
  const [, distro] = (uri?.scheme === 'vscode-remote' && /^wsl\+(.+)$/i.exec(uri.authority)) || [];
  return distro ? '\\\\wsl.localhost\\' + distro + uri.path.replaceAll('/', '\\') : null;
}

const tabs = () => window.tabGroups.all.flatMap(group => group.tabs);
// What a tab shows. Some show no file: the settings, a web view, a terminal.
const uriOf = ({ input }) => input?.uri ?? input?.modified ?? input?.textDiffs?.[0]?.modified;
function idOf(tab) {
  const uri = uriOf(tab);
  if (!uri) return (tab.input?.viewType ?? 'tab') + ':' + tab.label;
  return (tab.input.modified ? 'diff:' : '') + uri.toString();
}

function state() {
  const folder = workspace.workspaceFolders?.map(({ uri }) => toPath(uri)).find(Boolean);
  return {
    version: manifest.version,
    folder: folder ?? null,
    focused: window.state.focused,
    tabs: tabs().map(tab => {
      const uri = uriOf(tab);
      return {
        id: idOf(tab), label: tab.label, file: toPath(uri),
        active: tab.isActive && tab.group.isActive, dirty: tab.isDirty,
      };
    }),
    terminals: window.terminals.filter(({ exitStatus }) => !exitStatus).map(({ name }) => name),
  };
}

const send = (message, line = socket) => {
  if (line && line === socket && !line.destroyed) line.write(JSON.stringify(message) + '\n');
};
// Alt+E can come right after switching windows, before a burst of tab events settles.
function report() {
  clearTimeout(soon);
  if (socket) send({ state: state() });
}
// One event of VS Code is often several: tell once, when they are over.
function tell() {
  clearTimeout(soon);
  if (socket) soon = setTimeout(report, 30);
}

const todo = {
  // leave: the user goes to the last of these files, so it takes the cursor.
  async open({ files, leave }) {
    for (const [i, { path, line, column, end }] of files.entries()) {
      const preserveFocus = !(leave && i === files.length - 1);
      if (line) {
        const selection = new vscode.Range(line - 1, column, line - 1, end);
        await window.showTextDocument(toUri(path), { preview: false, preserveFocus, selection });
      } else await commands.executeCommand('vscode.open', toUri(path), { preview: false, preserveFocus });
    }
  },
  async focus({ tab: id }) {
    const tab = tabs().find(tab => idOf(tab) === id);
    if (!tab) throw Error('That tab is closed already.');
    const group = window.tabGroups.all.indexOf(tab.group);
    if (GROUPS[group]) await commands.executeCommand('workbench.action.focus' + GROUPS[group] + 'EditorGroup');
    await commands.executeCommand('workbench.action.openEditorAtIndex', tab.group.tabs.indexOf(tab));
  },
  async close({ tabs: ids }) {
    await window.tabGroups.close(tabs().filter(tab => ids.includes(idOf(tab))), true);
  },
  // Both as the Explorer does them: it shows them at once and its Ctrl+Z takes them back.
  async create({ path, directory }) {
    if (directory) return workspace.fs.createDirectory(toUri(path));
    const edit = new vscode.WorkspaceEdit();
    edit.createFile(toUri(path), { overwrite: false, ignoreIfExists: false });
    if (!(await workspace.applyEdit(edit))) throw Error('VS Code could not make this file.');
  },
  async remove({ paths }) {
    for (const path of paths) await workspace.fs.delete(toUri(path), { recursive: true, useTrash: true });
  },
  forget: ({ path }) => commands.executeCommand('vscode.removeFromRecentlyOpened', toRemote(path).toString()),
  switch: ({ path, newWindow }) =>
    commands.executeCommand('vscode.openFolder', toRemote(path), newWindow ? { forceNewWindow: true } : { forceReuseWindow: true }),
  // Types each command into a terminal of its own. Not before the user trusts the project.
  async run({ commands: lines }) {
    if (!workspace.isTrusted) {
      await new Promise(resolve => {
        const wait = workspace.onDidGrantWorkspaceTrust(() => { wait.dispose(); resolve(); });
      });
    }
    for (const line of lines) {
      const terminal = window.createTerminal();
      terminal.show();
      terminal.sendText(line);
    }
  },
};

async function receive(line, { id, name, args }) {
  try {
    if (!todo[name]) throw Error('The helper in VS Code is older than enderpearl. Reload this window.');
    await todo[name](args);
    // A restarted app on a new pipe can already be using this same request number.
    send({ id, ok: true }, line);
  } catch (error) {
    send({ id, ok: false, error: String(error?.message ?? error) }, line);
  }
}

function connect() {
  if (ended) return;
  let rest = '';
  const line = net.connect(PIPE);
  line.setEncoding('utf8');
  line.on('connect', () => {
    socket = line;
    report();
  });
  line.on('data', data => {
    const parts = (rest + data).split('\n');
    rest = parts.pop();
    for (const part of parts) if (part) receive(line, JSON.parse(part));
  });
  line.on('error', () => {}); // the app is not running; 'close' follows
  line.on('close', () => {
    if (socket === line) socket = null;
    if (!ended) timer = setTimeout(connect, RETRY);
  });
}

exports.activate = context => {
  context.subscriptions.push(
    window.tabGroups.onDidChangeTabs(tell), window.tabGroups.onDidChangeTabGroups(tell),
    window.onDidChangeWindowState(report), window.onDidOpenTerminal(tell), window.onDidCloseTerminal(tell),
    window.onDidChangeActiveTerminal(tell), window.onDidChangeTerminalState(tell),
    workspace.onDidChangeWorkspaceFolders(report),
  );
  connect();
};
exports.deactivate = () => {
  ended = true;
  clearTimeout(timer);
  clearTimeout(soon);
  socket?.destroy();
};
