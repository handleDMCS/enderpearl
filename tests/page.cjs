// Opens the page in a headless browser with a stand-in for the program: window.ipc answers from
// `answers`, and window.asked keeps what the page asked. Needs playwright-core and a Chromium.
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const { readFileSync } = require('node:fs');
const { join, extname } = require('node:path');

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.woff2': 'font/woff2' };
const FILES = [
  'README.md', 'Cargo.toml', '.gitignore', 'src/main.rs', 'src/core.rs', 'src/net/pipe.rs', 'src/net/http.rs', 'src/net/README.md',
  'ui/app.js', 'ui/style.css', 'ui/kit/core.js', 'ui/kit/theme.css', 'docs/guide.md', 'docs/img/one.png', 'docs/img/two.png',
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
  settings: { hotkey: 'Alt+E', agents: ['claude', 'codex', 'agy'].map(name => ({ name, command: name, on: name === 'claude' })),
    git: [{ name: 'Windows', command: 'git', on: false }, { name: 'WSL', command: 'wsl git', on: false }], clearTabs: true, newWindow: false, gitInit: true, readme: false },
};
const PICTURE = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#87a9ff"/></svg>';
const README = `<!-- a note -->
[![build](https://x/badge.svg)](https://x)

# Beacon

A *small* program that **finds** the [nearest](https://x) \`pipe\`.

- Starts with Windows
- Needs no <b>settings</b>

Start it with:

    cargo run

| Key | What it does |
|---|---|
| Alt+B | Shows it |
`;

const OLDER = [project('F:\\old\\wiz_tree'), project('F:\\google\\notes')];

// The same on Linux: F:\beacon is /home/me/beacon there.
const onLinux = value => JSON.parse(JSON.stringify(value).replace(/[A-Z]:((?:\\\\[^"\\]+)+)/g, (_, path) => '/home/me' + path.replaceAll('\\\\', '/')));

module.exports = async function page({ width = 1440, height = 824, state = {}, files = FILES, folders = ['empty'], linux = false } = {}) {
  const here = linux ? onLinux : value => value;
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  const view = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1.25 });
  const errors = [];
  view.on('pageerror', error => errors.push(error));
  view.on('console', message => message.type() === 'error' && errors.push(Error(message.text())));
  await view.route('http://ender.localhost/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/preview') return route.fulfill({ body: PICTURE, contentType: 'image/svg+xml' });
    route.fulfill({ body: readFileSync(join(__dirname, '../ui', path)), contentType: TYPES[extname(path)] });
  });
  await view.addInitScript(({ files, folders, projects, readme, saved, linux }) => {
    window.asked = [];
    // The tests say which system it is, and not the computer that they run on.
    Object.defineProperty(navigator, 'platform', { get: () => (linux ? 'Linux x86_64' : 'Win32') });
    const join = (folder, name) => folder.replace(/[\\/]+$/, '') + (linux ? '/' : '\\') + name;
    // How it stands with the gits as they were saved last. scans: what is known of each command.
    window.scans = {};
    const gits = () => (asked.findLast(([name]) => name === 'settings')?.[1].git ?? saved)
      .map(({ command, on }) => ({ command, on, wsl: command.startsWith('wsl'), count: 0, scanned: false, busy: false, error: null, ...scans[command] }));
    window.answers = {
      projects: () => ({ list: projects, git: gits() }),
      fresh: () => false,
      // Where a new project can go: F:\\mono is a repository, and what VS Code knows is there already.
      room: ({ folder, name }) => {
        const path = join(folder, name);
        if (projects.some(project => project.path.toLowerCase() === path.toLowerCase())) return { problem: path + ' is there already.' };
        return { path, git: folder.startsWith('F:\\mono') ? 'inside' : 'free' };
      },
      make: ({ folder, name }) => ({ path: join(folder, name), name }),
      about: ({ path }) => ({ readme: /[\\/]beacon$/.test(path) ? readme : null }),
      commits: ({ path }) => (path.includes('excalidraw') ? [
        { id: '1f2e3d4', who: 'Kim', when: '2 days ago', what: 'Draw the arrows first' }, { id: '5a6b7c8', who: 'Lee', when: '3 weeks ago', what: 'First version' },
      ] : Promise.reject(Error('fatal: not a git repository (or any of the parent directories): .git'))),
      preview: ({ path, line = 1 }) => (path.endsWith('.png') ? { picture: true } : {
        from: Math.max(1, line - 80), more: true,
        lines: Array.from({ length: 200 }, (_, i) => (i + Math.max(1, line - 80) === line ? 'let pipe = Pipe::accept(&name, true)?;' : '// ' + path)),
      }),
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
  }, { files, folders, projects: here([...STATE.recents, ...OLDER]), readme: README, saved: STATE.settings.git, linux });
  await view.goto('http://ender.localhost/index.html');
  const all = here({ ...STATE, ...state });
  const open = () => view.evaluate(state => ender.emit('open', state), all);
  await open();
  await view.waitForTimeout(450);
  return { view, errors, open, state: all, close: () => browser.close() };
};
