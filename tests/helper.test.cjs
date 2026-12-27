// The VS Code events and the two ends of a reconnect, with the real helper between them.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { EventEmitter } = require('node:events');
const { runInNewContext } = require('node:vm');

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
  const helper = {};
  const modules = { 'node:net': net, vscode, './package.json': require('../helper/package.json') };
  runInNewContext(readFileSync(require.resolve('../helper/extension.js'), 'utf8'), {
    exports: helper, require: name => modules[name],
    setTimeout(fn) { timers.add(fn); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
  });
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
