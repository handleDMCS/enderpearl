// The VS Code events and the two ends of a reconnect, with the real helper between them.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { EventEmitter } = require('node:events');
const { runInNewContext } = require('node:vm');

// Loads the helper as VS Code does. start: the file in which the app leaves commands.
function load({ vscode, net = {}, timers = new Set(), start }) {
  const helper = {};
  const manifest = { ...require('../helper/package.json'), enderpearl: { pipe: 'test', start } };
  const modules = { 'node:fs': fs, 'node:net': net, vscode, './package.json': manifest };
  runInNewContext(fs.readFileSync(require.resolve('../helper/extension.js'), 'utf8'), {
    exports: helper, require: name => modules[name],
    setTimeout(fn) { timers.add(fn); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
  });
  return helper;
}

test('focus is reported immediately and an old answer never crosses a reconnect', async () => {
  let pipe, focus, finish;
  const timers = new Set();
  const net = {
    connect() {
      pipe = new EventEmitter();
      pipe.messages = [];
      pipe.setEncoding = () => {};
      pipe.write = text => pipe.messages.push(JSON.parse(text));
      pipe.destroy = () => pipe.emit('close');
      return pipe;
    },
  };
  const event = () => {};
  const vscode = {
    window: {
      state: { focused: false }, terminals: [],
      tabGroups: { all: [], onDidChangeTabs: event, onDidChangeTabGroups: event },
      onDidChangeWindowState: fn => { focus = fn; },
      onDidOpenTerminal: event, onDidCloseTerminal: event, onDidChangeActiveTerminal: event, onDidChangeTerminalState: event,
    },
    workspace: { onDidChangeWorkspaceFolders: event },
    commands: { executeCommand: () => new Promise(resolve => { finish = resolve; }) },
    Uri: { file: path => path },
  };
  const helper = load({ vscode, net, timers });
  helper.activate({ subscriptions: [] });
  pipe.emit('connect');
  vscode.window.state.focused = true;
  focus();
  assert.deepEqual(pipe.messages.map(message => message.state.focused), [false, true]);
  pipe.emit('data', JSON.stringify({ id: 1, name: 'forget', args: { path: 'F:\\old' } }) + '\n');
  pipe.destroy();
  for (const retry of timers) retry();
  pipe.emit('connect');
  finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pipe.messages.length, 1);
  assert.equal(pipe.messages[0].state.focused, true);
  helper.deactivate();
});

test('what the app has left starts while the helper loads: once, in its project, and when that is trusted', () => {
  const start = join(tmpdir(), 'enderpearl-start-' + process.pid + '.json');
  const leave = more => fs.writeFileSync(start, JSON.stringify({ folder: 'F:\\Beacon', commands: ['claude', 'codex'], until: Date.now() + 1000, ...more }));
  let typed, trust;
  const open = (folder, isTrusted = true) => {
    typed = [];
    load({ start, vscode: {
      window: { terminals: [], onDidOpenTerminal: () => ({ dispose() {} }), createTerminal: () => ({ show() {}, sendText: line => typed.push(line) }) },
      workspace: {
        isTrusted, workspaceFolders: folder && [{ uri: { scheme: 'file', fsPath: folder } }],
        onDidGrantWorkspaceTrust(fn) { trust = fn; return { dispose() {} }; },
      },
    } });
    return typed;
  };
  try {
    leave();
    assert.deepEqual(open('f:\\other'), []);
    assert.deepEqual(open(null), []);
    assert.deepEqual(open('f:\\beacon'), ['claude', 'codex']);
    assert.deepEqual(open('f:\\beacon'), [], 'only once');
    leave({ folder: '/home/me/Beacon' });
    assert.deepEqual(open('/home/me/beacon'), [], 'another folder on Linux');
    assert.deepEqual(open('/home/me/Beacon'), ['claude', 'codex']);
    leave({ until: Date.now() - 1 });
    assert.deepEqual(open('f:\\beacon'), [], 'the switch was given up');
    leave();
    assert.deepEqual(open('f:\\beacon', false), []);
    trust(); // the user has said yes
    assert.deepEqual(typed, ['claude', 'codex']);
  } finally { fs.rmSync(start, { force: true }); }
});

test('the old tabs close while the helper loads, but not an unsaved file, and only when that was left', () => {
  const start = join(tmpdir(), 'enderpearl-clear-' + process.pid + '.json');
  const leave = more => fs.writeFileSync(start, JSON.stringify({ folder: 'F:\\Beacon', commands: [], clear: true, until: Date.now() + 1000, ...more }));
  const groups = [{ tabs: [{ label: 'a', isDirty: false }, { label: 'b', isDirty: true }] }, { tabs: [{ label: 'Welcome', isDirty: false }] }];
  let closed, told, made;
  const open = all => {
    closed = [];
    told = null;
    made = 0;
    const tabGroups = {
      all, close: async list => { closed.push(...list.map(({ label }) => label)); },
      onDidChangeTabGroups(fn) { told = fn; return { dispose() { told = null; } }; },
    };
    load({ start, vscode: {
      window: { tabGroups, terminals: [], onDidOpenTerminal: () => ({ dispose() {} }), createTerminal: () => (made++, { show() {}, sendText() {} }) },
      workspace: { isTrusted: true, workspaceFolders: [{ uri: { scheme: 'file', fsPath: 'F:\\Beacon' } }] },
    } });
    return tabGroups;
  };
  try {
    leave();
    open(groups);
    assert.deepEqual([closed, told, made], [['a', 'Welcome'], null, 0], 'and no terminal is touched');
    leave({ clear: false, commands: ['claude'] });
    open(groups);
    assert.deepEqual([closed, told, made], [[], null, 1]);
    // VS Code can tell of its tabs only later.
    leave();
    const late = open([]);
    assert.deepEqual(closed, []);
    late.all = groups;
    told();
    assert.deepEqual([closed, told], [['a', 'Welcome'], null], 'once: what the user opens then stays');
  } finally { fs.rmSync(start, { force: true }); }
});

test('what starts takes the place of the terminals that VS Code brings back, and of no others', () => {
  const start = join(tmpdir(), 'enderpearl-old-' + process.pid + '.json');
  const timers = new Set();
  let shown, opened;
  const terminal = (name, creationOptions = {}) => {
    const it = { name, creationOptions, show() {}, sendText(line) { it.line = line; }, dispose() { shown = shown.filter(other => other !== it); } };
    shown.push(it);
    opened?.(it);
    return it;
  };
  const vscode = {
    window: {
      get terminals() { return [...shown]; },
      createTerminal: () => terminal(''),
      onDidOpenTerminal(fn) { opened = fn; return { dispose() { opened = null; } }; },
    },
    workspace: { isTrusted: true, workspaceFolders: [{ uri: { scheme: 'file', fsPath: 'F:\\Beacon' } }] },
  };
  const names = () => shown.map(({ line, name }) => line ?? name);
  const before = () => {
    shown = [];
    opened = null;
    terminal('powershell', { shellPath: 'powershell.exe' }); // brought back
    terminal('', { shellPath: 'cmd.exe' }); // opened for the panel
    terminal('watch', { name: 'watch' }); // a task
  };
  try {
    before();
    load({ start, vscode, timers });
    assert.deepEqual(names(), ['powershell', '', 'watch'], 'nothing starts, so all stay');
    fs.writeFileSync(start, JSON.stringify({ folder: 'F:\\Beacon', commands: ['claude'], until: Date.now() + 1000 }));
    load({ start, vscode, timers });
    assert.deepEqual(names(), ['watch', 'claude']);
    opened(shown[1]); // VS Code tells of ours too, maybe with a title by then
    shown[1].name = 'powershell';
    opened(shown[1]);
    terminal('server', { shellPath: 'cmd.exe' }); // brought back late
    terminal('', { shellPath: 'cmd.exe' }).line = 'the user';
    terminal('build', { name: 'build' });
    assert.deepEqual(names(), ['watch', 'claude', 'the user', 'build']);
    for (const fn of timers) fn();
    assert.equal(opened, null, 'later ones are left alone');
  } finally { fs.rmSync(start, { force: true }); }
});
