// What the page does with the mouse and the keyboard. Run with:
//   PLAYWRIGHT_CORE=<folder> CHROMIUM=<program> node --test tests/page.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const page = require('./page.cjs');

async function on(options, run) {
  const p = await page(options);
  const { view } = p;
  view.setDefaultTimeout(3000);
  const last = async name => (await view.evaluate(() => asked)).findLast(([asked]) => asked === name)?.[1];
  const count = async name => (await view.evaluate(() => asked)).filter(([asked]) => asked === name).length;
  const rows = side => view.locator(side + ' .file');
  const row = (name, side = 'main') => rows(side).filter({ has: view.getByText(name, { exact: true }) }).first();
  const names = side => rows(side).evaluateAll(list => list.map(line => line.querySelector('span').textContent));
  const key = (...keys) => keys.reduce((before, key) => before.then(() => view.keyboard.press(key)), Promise.resolve());
  // Draws a rectangle from beside one row to the middle of another.
  async function marquee(from, to, side = 'main') {
    const [a, b] = [await row(from, side).boundingBox(), await row(to, side).boundingBox()];
    await view.mouse.move(a.x - 6, a.y + 8);
    await view.mouse.down();
    await view.mouse.move(b.x + 160, b.y + b.height - 6, { steps: 5 });
    await view.mouse.up();
  }
  try {
    await run({ ...p, last, count, row, rows, names, key, marquee, text: selector => view.locator(selector).innerText(), pause: ms => view.waitForTimeout(ms) });
    assert.deepEqual(p.errors.map(String), []);
  } finally { await p.close(); }
}

test('a click opens and stays, a double click and Enter open and leave', () => on({}, async ({ row, last, count, key, view, pause }) => {
  await row('core.rs').click();
  assert.deepEqual(await last('open'), { files: [{ path: 'src/core.rs' }], leave: false });
  await pause(400);
  await row('core.rs').dblclick();
  assert.equal((await last('open')).leave, true);
  await view.keyboard.type('http');
  await key('Enter');
  assert.deepEqual(await last('open'), { files: [{ path: 'src/net/http.rs' }], leave: true });
  await key('Control+Enter');
  assert.equal((await last('open')).leave, false);
  assert.equal(await count('leave'), 0);
}));

test('Tab completes a path, and Ctrl+Z takes the completion back', () => on({}, async ({ view, key }) => {
  const field = view.locator('.filter input');
  await view.keyboard.type('ui/sk');
  await key('Tab');
  assert.equal(await field.inputValue(), 'ui/skin/');
  await key('Tab', 'ArrowDown', 'Enter');
  assert.equal(await field.inputValue(), 'ui/skin/theme.css');
  await key('Control+z');
  assert.equal(await field.inputValue(), 'ui/skin/');
}));

test('the marquee selects, Enter opens all of it, and Ctrl+Z undoes one selection', () => on({}, async ({ marquee, text, key, last, view, row }) => {
  await marquee('http.rs', 'README.md');
  assert.equal(await text('.undo footer > span:first-child'), '3 files selected');
  await marquee('core.rs', 'main.rs');
  assert.equal(await view.locator('.undo-event').count(), 2);
  await key('Control+z');
  assert.equal(await text('.undo footer > span:first-child'), '3 files selected');
  await row('.gitignore').click({ modifiers: ['Control'] });
  await key('Enter');
  assert.deepEqual((await last('open')).files.map(file => file.path), ['.gitignore', 'src/net/README.md', 'src/net/http.rs', 'src/net/pipe.rs']);
  assert.equal(await view.locator('.undo-event').count(), 0);
}));

test('a folder in the marquee goes to the Recycle Bin as a whole, after one question', () => on({}, async ({ marquee, key, last, count, text }) => {
  await marquee('net', 'pipe.rs');
  await key('Delete');
  assert.match(await text('.confirm'), /Move net to the Recycle Bin\?/);
  await key('Escape');
  assert.equal(await count('remove'), 0);
  assert.equal(await count('leave'), 0, 'Esc took back the question only');
  await key('Delete', 'Enter');
  assert.deepEqual(await last('remove'), { paths: ['src/net'] });
}));

test('in a search, a folder that only holds the matches does not bring the rest', () => on({}, async ({ view, marquee, key, last }) => {
  await view.keyboard.type('http');
  await marquee('src', 'http.rs');
  await key('Delete', 'Enter');
  assert.deepEqual(await last('remove'), { paths: ['src/net/http.rs'] });
}));

test('many files are not opened without asking', () => on({}, async ({ row, key, count, text, last }) => {
  await row('data').click({ modifiers: ['Control'] });
  await key('Enter');
  assert.match(await text('.ui-choice'), /Open 40 files in VS Code\?/);
  await key('Enter'); // the cursor is on Cancel
  assert.equal(await count('open'), 0);
  await key('Enter', 'ArrowLeft', 'Enter');
  assert.equal((await last('open')).files.length, 40);
}));

test('a new file is named in the search field', () => on({}, async ({ view, key, last, row, names }) => {
  await row('http.rs').hover();
  await view.keyboard.type('src/new/mod.rs');
  assert.deepEqual(await names('main'), ['New file src/new/mod.rs']);
  await key('Control+Enter');
  assert.deepEqual(await last('create'), { path: 'src/new/mod.rs', directory: false, open: true, leave: false });
  await key('Control+n');
  await view.keyboard.type('notes/');
  assert.equal((await names('main'))[0], 'New folder notes');
  await key('Enter');
  assert.deepEqual(await last('create'), { path: 'notes', directory: true, open: false, leave: false });
  await key('Control+n', 'Escape');
  assert.equal(await view.locator('.filter input').getAttribute('placeholder'), 'Search paths');
}));

test('full-text search: a line opens at its place, and results of an older search are dropped', () => on({}, async ({ view, key, last, names, pause, text }) => {
  await key('Control+Shift+F');
  await view.keyboard.type('pipe');
  await pause(250);
  const { serial, ...query } = await last('search');
  assert.deepEqual(query, { query: 'pipe', case: false, word: false, regex: false });
  assert.deepEqual(await names('main'), ['docs', 'guide.md', '3', 'src', 'main.rs', '12', '40']);
  await view.evaluate(() => ender.emit('hits', { ...hits(1, 'an older one'), done: true }));
  assert.equal(await text('.undo footer > span:first-child'), '3 results in 2 files');
  // A file that comes late and stands first takes the cursor, but not once the user has moved it.
  const late = path => view.evaluate(path => ender.emit('hits', { ...hits(asked.findLast(([name]) => name === 'search')[1].serial, 'pipe'), files: [{ path, matches: [{ line: 7, column: 0, end: 4, text: 'pipe', spans: [[0, 4]] }] }] }), path);
  await late('data/part1.json');
  await key('Control+Enter');
  assert.equal((await last('open')).files[0].path, 'data/part1.json');
  await key('ArrowDown', 'ArrowDown');
  await late('a/first.txt');
  await key('ArrowDown', 'ArrowDown', 'Enter');
  assert.deepEqual(await last('open'), { files: [{ path: 'src/main.rs', line: 12, column: 4, end: 8 }], leave: true });
  await view.getByTitle('Match case').click();
  await pause(250);
  assert.equal((await last('search')).case, true);
}));

test('the open tabs: go to one, close one, close several, and Ctrl+Z opens them again', () => on({}, async ({ view, row, names, last, key, marquee, open, state }) => {
  assert.deepEqual(await names('nav'), ['src', 'net', 'pipe.rs', 'main.rs', 'README.md', 'Elsewhere', 'Settings']);
  await row('main.rs', 'nav').click();
  assert.deepEqual(await last('focus'), { tab: state.tabs[0].id, leave: false });
  await row('README.md', 'nav').hover();
  await row('README.md', 'nav').locator('.shut').click();
  assert.deepEqual(await last('close'), { tabs: [state.tabs[2].id] });
  await view.evaluate(tabs => ender.emit('state', { tabs }), state.tabs.filter((_, i) => i !== 2));
  assert.equal((await names('nav')).includes('README.md'), false);
  await key('Control+z');
  assert.deepEqual(await last('open'), { files: [{ path: state.tabs[2].file }] });
  await marquee('src', 'main.rs', 'nav');
  await key('Delete');
  assert.deepEqual((await last('close')).tabs.sort(), [state.tabs[0].id, state.tabs[1].id]);
  // In the repository the same files carry the same ✕.
  await row('main.rs').click({ button: 'middle' });
  assert.deepEqual(await last('close'), { tabs: [state.tabs[0].id] });
}));

test('Shift+Tab goes to the tabs and back, and typing there searches', () => on({}, async ({ view, key, last, state }) => {
  await key('Shift+Tab', 'Enter');
  assert.deepEqual(await last('focus'), { tab: state.tabs[0].id, leave: true });
  await view.keyboard.type('core');
  assert.equal(await view.locator('.filter input').inputValue(), 'core');
}));

test('a switch asks once, keeps the answers, and says what ends', () => on({}, async ({ view, key, last, count, text }) => {
  await key('ArrowUp', 'ArrowDown', 'Enter');
  assert.match(await text('.ui-switch'), /Switch to excalidraw\?[^]*2 terminals open \(claude, PowerShell\)[^]*ask about a file with unsaved changes/);
  await view.getByLabel('Start codex').check();
  await view.getByText('Add a command').click();
  await view.keyboard.type('claude --resume');
  await key('Enter');
  await view.getByText('Use a new window').click();
  assert.equal(await view.locator('.ui-switch .warn').isVisible(), false);
  const saved = await last('settings');
  assert.deepEqual(saved.agents, [
    { name: 'claude', command: 'claude', on: true }, { name: 'codex', command: 'codex', on: true }, { name: 'agy', command: 'agy', on: false },
    { name: 'claude --resume', command: 'claude --resume', on: true }, // "claude" is taken
  ]);
  assert.equal(saved.newWindow, true);
  assert.equal(await count('switch'), 0);
  await view.getByRole('button', { name: 'Switch', exact: true }).click();
  assert.deepEqual(await last('switch'), { path: 'F:\\excalidraw' });
}));

test('a command is folded away under its label, and can be edited as soon as it shows', () => on({}, async ({ view, key, last, count, text }) => {
  const agent = name => view.locator('.ui-switch .agent').filter({ has: view.getByRole('button', { name, exact: true }) });
  const command = name => agent(name).locator('.command');
  const label = name => agent(name).locator('.name');
  await key('ArrowUp', 'ArrowDown', 'Enter');
  for (const name of ['claude', 'codex', 'agy']) assert.equal(await command(name).isVisible(), false);
  await label('codex').click();
  assert.equal(await command('codex').evaluate(node => node === document.activeElement), true);
  await view.keyboard.type(' --full-auto');
  await key('Shift+Enter');
  await view.keyboard.type('echo done');
  assert.equal(await count('settings'), 0);
  await key('Enter');
  assert.deepEqual((await last('settings')).agents[1], { name: 'codex', command: 'codex --full-auto\necho done', on: false }, 'the label and the tick stay');
  await view.waitForTimeout(300);
  assert.equal(await command('codex').isVisible(), false);
  assert.equal(await count('switch'), 0, 'Enter in the command does not switch');
  // Esc folds the command only. An empty command is no change.
  await label('agy').click();
  await command('agy').fill('');
  await key('Escape');
  assert.match(await text('.ui-switch'), /Switch to excalidraw/);
  assert.equal(await command('agy').inputValue(), 'agy');
  assert.equal(await count('settings'), 1);
  // A click on the label folds it too, and → on the tick unfolds it.
  await key('ArrowRight');
  assert.equal(await command('agy').isVisible(), true);
  await label('agy').click();
  await view.waitForTimeout(300);
  assert.equal(await command('agy').isVisible(), false);
  // A command that was added and left empty is gone, and nothing is saved.
  await view.getByText('Add a command').click();
  await key('Escape');
  assert.equal(await view.locator('.ui-switch .agent').count(), 3);
  assert.equal(await count('settings'), 1);
  // Typing without Enter counts as well: here enderpearl closes meanwhile.
  await label('claude').click();
  await view.keyboard.type(' -c');
  await view.evaluate(() => ender.emit('leave'));
  assert.equal((await last('settings')).agents[0].command, 'claude -c');
}));

// Where the keyboard is: in the file search, or on this project of the picker.
const at = view => view.evaluate(() => {
  const field = document.activeElement;
  if (!field.closest('.history')) return field.closest('.filter') ? 'SEARCH' : field.tagName;
  return document.querySelector('.history .lit span')?.textContent ?? 'NONE';
});
const listed = view => view.locator('.history .recent-open span').allTextContents();

test('typing in the picker finds projects by any part of their name or path', () => on({}, async ({ view, key, last, count }) => {
  await key('ArrowUp');
  assert.equal(await count('projects'), 0);
  await view.keyboard.type('wiz');
  // The name that starts with it, from the ten, then an older one that VS Code still knows.
  assert.deepEqual(await listed(view), ['wizard_cli', 'wiz_tree', 'Open folder…']);
  assert.equal(await at(view), 'wizard_cli');
  assert.deepEqual(await view.locator('.history mark').allTextContents(), ['wiz', 'wiz']);
  await key('ArrowDown');
  assert.equal(await at(view), 'wiz_tree');
  await view.keyboard.type('_'); // typing goes on where the cursor is, and lights the best one again
  assert.deepEqual([await listed(view), await at(view)], [['wiz_tree', 'Open folder…'], 'wiz_tree']);
  await key('Enter');
  assert.match(await view.locator('.ui-switch .card').innerText(), /Switch to wiz_tree\?/);
  assert.equal(await count('projects'), 1);
  await key('Escape', 'ArrowUp');
  assert.equal((await listed(view)).length, 8, 'the search is over');
  await view.keyboard.type('OOGLE');
  assert.deepEqual(await listed(view), ['google_demo', 'notes', 'Open folder…'], 'the path counts too, after the names');
  assert.deepEqual(await view.locator('.history small mark').allTextContents(), ['oogle']);
  await view.keyboard.press('Control+a');
  await view.keyboard.type('f:/be');
  assert.equal(await at(view), 'beacon', 'the current project, when nothing else is found');
  await view.keyboard.type('xx');
  assert.equal(await at(view), 'NONE');
  assert.match(await view.locator('.history .recents').innerText(), /No matching projects/);
  await key('Enter');
  assert.equal(await count('pick'), 0, 'Enter without a match does nothing');
  assert.equal(await view.locator('.filter input').inputValue(), '', 'no letter went to the file search');
  assert.equal(await count('switch'), 0);
  // Shift+Del takes the lit one off the list, and the next one is lit.
  await key('Escape', 'ArrowUp', 'ArrowDown', 'Shift+Delete');
  assert.deepEqual(await last('forget'), { path: 'F:\\excalidraw' });
  assert.equal(await at(view), 'SpecAdapt');
  await key('Escape');
  assert.equal(await at(view), 'SEARCH');
  assert.equal(await count('leave'), 0);
}));

test('the picker with the mouse: it unfolds under it, and a click takes a project', () => on({}, async ({ view, count, key }) => {
  const entry = name => view.locator('.history .recent-open').filter({ hasText: name });
  await view.locator('.history .current').hover();
  await view.waitForTimeout(400);
  assert.equal(await entry('excalidraw').isVisible(), true);
  await view.locator('.history .current input').click();
  await view.keyboard.type('spec');
  assert.deepEqual(await listed(view), ['SpecAdapt', 'Open folder…']);
  await entry('SpecAdapt').click();
  assert.match(await view.locator('.ui-switch .card').innerText(), /Switch to SpecAdapt\?/);
  await key('Escape');
  assert.equal(await at(view), 'SEARCH');
}));

test('↑ in the search goes to the projects, after the rows above the cursor', () => on({}, async ({ view, key }) => {
  assert.equal(await view.locator('.history input').getAttribute('placeholder'), 'beacon');
  await key('ArrowUp');
  assert.equal(await at(view), 'google_demo', 'the previous project');
  await key('Escape');
  assert.equal(await at(view), 'SEARCH');
  await key('ArrowDown', 'ArrowDown', 'ArrowUp');
  assert.equal(await at(view), 'SEARCH', 'back on the first row');
  await key('ArrowUp');
  assert.equal(await at(view), 'google_demo');
  await key('Escape', 'ArrowDown', 'ArrowDown', 'ArrowDown');
  for (let i = 0; i < 6; i++) await view.keyboard.down('ArrowUp');
  await view.keyboard.up('ArrowUp');
  assert.equal(await at(view), 'SEARCH', 'held down, it stops at the first row');
}));

test('a project that is open in another window is gone to without a question', () => on({}, async ({ key, last }) => {
  await key('ArrowUp', 'Enter');
  assert.deepEqual(await last('switch'), { path: 'F:\\google_demo' });
}));

test('Esc closes what is open first, then leaves; opening again starts clean', () => on({}, async ({ view, key, count, open, names }) => {
  await view.keyboard.type('pipe');
  await key('ArrowUp', 'Escape');
  assert.equal(await count('leave'), 0);
  await key('ArrowUp', 'ArrowDown', 'Enter', 'Escape');
  assert.equal(await count('leave'), 0);
  await key('Escape');
  assert.equal(await count('leave'), 1);
  await view.evaluate(() => ender.emit('leave'));
  await view.waitForTimeout(350);
  assert.equal(await count('hidden'), 1);
  assert.equal(await view.locator('.panel').isVisible(), false);
  await open();
  assert.equal(await view.locator('.filter input').inputValue(), '');
  assert.equal((await names('main')).length > 8, true);
}));

test('an error is shown, and VS Code without its helper is said to be read only', () => on({ state: { code: 'cached' } }, async ({ view, row, text }) => {
  assert.match(await text('nav footer'), /read only/);
  await view.evaluate(() => { answers.close = () => { throw Error('No helper.'); }; });
  await row('main.rs', 'nav').hover();
  await row('main.rs', 'nav').locator('.shut').click();
  assert.equal(await text('.notice'), 'No helper.');
}));
