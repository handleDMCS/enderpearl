// Opens the page in a headless browser with a stand-in for the program: window.ipc answers from
// `answers`, and window.asked keeps what the page asked. Needs playwright-core and a Chromium.
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const { readFileSync } = require('node:fs');
const { join, extname } = require('node:path');

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.woff2': 'font/woff2' };
const FILES = [
  'README.md', 'Cargo.toml', '.gitignore', 'src/main.rs', 'src/core.rs', 'src/net/pipe.rs', 'src/net/http.rs', 'src/net/README.md',
  'ui/app.js', 'ui/style.css', 'ui/skin/core.js', 'ui/skin/theme.css', 'docs/guide.md', 'docs/img/one.png', 'docs/img/two.png',
  ...Array.from({ length: 40 }, (_, i) => 'data/part' + i + '.json'),
];
const tab = (path, more) => ({ id: 'file:///f%3A/beacon/' + path, label: path.split('/').at(-1), file: 'F:\\beacon\\' + path.replaceAll('/', '\\'), active: false, dirty: false, inside: true, path, ...more });
const project = (path, more) => ({ path, name: path.split('\\').at(-1), open: false, ...more });
const STATE = {
  project: project('F:\\beacon'), code: 'live', dark: true, shot: 0,
  terminals: ['claude', 'PowerShell'],
  tabs: [tab('src/main.rs', { active: true }), tab('src/net/pipe.rs', { dirty: true }), tab('README.md'),
    { id: 'tab:Settings', label: 'Settings', file: null, active: false, dirty: false, inside: false, path: null }],
  recents: [project('F:\\beacon', { open: true }), project('F:\\google_demo', { open: true }), project('F:\\excalidraw'), project('F:\\SpecAdapt'),
    project('C:\\Users\\me\\Documents\\writing'), project('F:\\notebook'), project('F:\\wizard_cli')],
  settings: { hotkey: 'Alt+E', agents: ['claude', 'codex', 'agy'].map(name => ({ name, command: name, on: name === 'claude' })), clearTabs: true, newWindow: false },
};

const OLDER = [project('F:\\old\\wiz_tree'), project('F:\\google\\notes')];

module.exports = async function page({ width = 1440, height = 824, state = {}, files = FILES, folders = ['empty'] } = {}) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  const view = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1.25 });
  const errors = [];
  view.on('pageerror', error => errors.push(error));
  view.on('console', message => message.type() === 'error' && errors.push(Error(message.text())));
  await view.route('http://ender.localhost/**', route => {
    const path = new URL(route.request().url()).pathname;
    route.fulfill({ body: readFileSync(join(__dirname, '../ui', path)), contentType: TYPES[extname(path)] });
  });
  await view.addInitScript(({ files, folders, projects }) => {
    window.asked = [];
    window.answers = {
      projects: () => projects,
      tree: () => ({ root: 'beacon', stamp: 's' + files.length, files, folders }),
      search: ({ serial, query }) => {
        if (query) setTimeout(() => ender.emit('hits', window.hits(serial, query)), 5);
        return true;
      },
    };
    window.hits = (serial, query) => ({ serial, done: true, files: [
      { path: 'src/main.rs', matches: [12, 40].map(line => ({ line, column: 4, end: 4 + query.length, text: 'let ' + query + ' = Pipe::accept(&name, true)?;', spans: [[4, 4 + query.length]] })) },
      { path: 'docs/guide.md', matches: [{ line: 3, column: 0, end: query.length, text: query + ' is explained here', spans: [[0, query.length]] }] },
    ] });
    window.ipc = { async postMessage(text) {
      const { id, name, args } = JSON.parse(text);
      asked.push([name, args]);
      await 0;
      try { ender.reply(id, true, (await answers[name]?.(args)) ?? true); } catch (error) { ender.reply(id, false, error.message); }
    } };
  }, { files, folders, projects: [...STATE.recents, ...OLDER] });
  await view.goto('http://ender.localhost/index.html');
  const all = { ...STATE, ...state };
  const open = () => view.evaluate(state => ender.emit('open', state), all);
  await open();
  await view.waitForTimeout(450);
  return { view, errors, open, state: all, close: () => browser.close() };
};
