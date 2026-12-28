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
  const row = (name, side = 'aside') => rows(side).filter({ has: view.getByText(name, { exact: true }) }).first();
  const names = side => rows(side).evaluateAll(list => list.map(line => line.querySelector('span').textContent));
  const found = () => view.locator('.completions .choice').evaluateAll(list => list.map(line => [...line.querySelectorAll('span:not(.tag)')].map(part => part.textContent).join(' ')));
  const key = (...keys) => keys.reduce((before, key) => before.then(() => view.keyboard.press(key)), Promise.resolve());
  // Draws a rectangle from beside one row to the middle of another.
  async function marquee(from, to, side = 'aside') {
    await view.waitForTimeout(60); // the rows are drawn anew when the selections come under them
    const [a, b] = [await row(from, side).boundingBox(), await row(to, side).boundingBox()];
    await view.mouse.move(a.x - 6, a.y + 8);
    await view.mouse.down();
    await view.mouse.move(b.x + 160, b.y + b.height - 6, { steps: 5 });
    await view.mouse.up();
  }
  try {
    await run({ ...p, last, count, row, rows, names, found, key, marquee, text: selector => view.locator(selector).innerText(), pause: ms => view.waitForTimeout(ms) });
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
  await view.keyboard.type('ui/ki');
  await key('Tab');
  assert.equal(await field.inputValue(), 'ui/kit/');
  await key('Tab', 'ArrowDown', 'Enter');
  assert.equal(await field.inputValue(), 'ui/kit/theme.css');
  await key('Control+z');
  assert.equal(await field.inputValue(), 'ui/kit/');
}));

test('the marquee selects, Enter opens all of it, and Ctrl+Z undoes one selection', () => on({}, async ({ marquee, text, key, last, view, row }) => {
  await marquee('http.rs', 'README.md');
  assert.equal(await text('aside .count'), '3 files selected');
  await marquee('core.rs', 'main.rs');
  assert.equal(await view.locator('.undo-event').count(), 2);
  await key('Control+z');
  assert.equal(await text('aside .count'), '3 files selected');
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
  assert.deepEqual(await names('aside'), ['New file src/new/mod.rs']);
  await key('Control+Enter');
  assert.deepEqual(await last('create'), { path: 'src/new/mod.rs', directory: false, open: true, leave: false });
  await key('Control+n');
  await view.keyboard.type('notes/');
  assert.equal((await names('aside'))[0], 'New folder notes');
  await key('Enter');
  assert.deepEqual(await last('create'), { path: 'notes', directory: true, open: false, leave: false });
  await key('Control+n', 'Escape');
  assert.equal(await view.locator('.filter input').getAttribute('placeholder'), 'Search paths');
}));

test('full-text search: a line opens at its place, and results of an older search are dropped', () => on({}, async ({ view, key, last, names, pause, text }) => {
  await key('Control+f');
  await view.keyboard.type('pipe');
  await pause(250);
  const { serial, ...query } = await last('search');
  assert.deepEqual(query, { query: 'pipe', case: false, word: false, regex: false });
  assert.deepEqual(await names('aside'), ['docs', 'guide.md', 'src', 'main.rs'], 'the lines are in the list only');
  assert.deepEqual(await view.locator('aside .file .tag').allTextContents(), ['1', '2']);
  await view.evaluate(() => ender.emit('hits', { ...hits(1, 'an older one'), done: true }));
  assert.equal(await text('aside .count'), '3 results in 2 files');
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

test('the matches in a file fold, and many of them are folded at the start', () => on({}, async ({ view, key, last, pause, found, names, rows }) => {
  await view.evaluate(() => {
    const match = line => ({ line, column: 2, end: 6, text: 'a pipe', spans: [[2, 6]] });
    window.hits = serial => ({ serial, done: true, files: [
      { path: 'src/core.rs', matches: Array.from({ length: 11 }, (_, i) => match(i + 1)) }, { path: 'src/main.rs', matches: [match(12), match(40)] },
    ] });
  });
  await key('Control+f');
  await view.keyboard.type('pipe');
  await pause(250);
  const folded = ['src/core.rs', 'src/main.rs', '12 a pipe', '40 a pipe'];
  assert.deepEqual(await found(), folded);
  assert.deepEqual(await names('aside'), ['src', 'core.rs', 'main.rs']);
  await key('Control+Enter');
  assert.deepEqual(await last('open'), { files: [{ path: 'src/core.rs', line: 1, column: 2, end: 6 }], leave: false }, 'the first match');
  // ← and → belong to the text until ↑ or ↓ has gone to a row.
  await key('ArrowLeft', 'ArrowDown', 'ArrowDown', 'ArrowLeft', 'ArrowLeft');
  assert.deepEqual(await found(), ['src/core.rs', 'src/main.rs']);
  await key('ArrowRight', 'ArrowRight', 'ArrowDown', 'Control+Enter');
  assert.equal((await last('open')).files[0].line, 40);
  assert.equal(await view.locator('aside .cursor').getAttribute('title'), 'src/main.rs', 'the tree shows the file of the line');
  // With the mouse: left of the icon it folds, elsewhere it opens.
  await view.locator('.completions .choice svg').first().click();
  assert.equal((await found()).length, 15);
  // In the tree a click anywhere on a file opens it, at its first match.
  await rows('aside').nth(2).locator('svg').first().click();
  assert.deepEqual((await last('open')).files, [{ path: 'src/main.rs', line: 12, column: 2, end: 6 }]);
  assert.deepEqual(await names('aside'), ['src', 'core.rs', 'main.rs']);
  await view.keyboard.type('s');
  await pause(250);
  assert.deepEqual(await found(), folded, 'another search starts anew');
}));

test('the open tabs: go to one, close one, close several, and Ctrl+Z opens them again', () => on({}, async ({ view, row, names, last, key, marquee, open, state }) => {
  assert.deepEqual(await names('nav'), ['src', 'net', 'pipe.rs', 'main.rs', 'README.md', 'Settings']);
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

test('Shift+Tab goes to the tabs, to the repository and back, and typing there searches', () => on({}, async ({ view, key, last, state }) => {
  const field = view.locator('.filter input');
  await key('Shift+Tab', 'Enter');
  assert.deepEqual(await last('focus'), { tab: state.tabs[0].id, leave: true });
  await view.keyboard.type('core');
  assert.equal(await field.inputValue(), 'core');
  await key('Shift+Tab', 'Shift+Tab');
  assert.equal(await view.evaluate(() => !!document.activeElement.closest('aside')), true);
  await view.keyboard.type('.rs');
  assert.equal(await field.inputValue(), 'core.rs');
  await key('Shift+Tab', 'Shift+Tab', 'Shift+Tab');
  assert.equal(await at(view), 'SEARCH');
}));

test('the first card stays in the middle of the screen, the repository beside it', async () => {
  for (const width of [1920, 1440, 1200]) {
    await on({ width }, async ({ view }) => {
      const [main, side] = [await view.locator('main').boundingBox(), await view.locator('aside').boundingBox()];
      assert.ok(Math.abs(main.x + main.width / 2 - width / 2) < 1, 'in the middle at ' + width);
      assert.ok(side.x > main.x + main.width && side.x + side.width <= width, 'beside it at ' + width);
      assert.equal(Math.round(side.y), Math.round(main.y));
    });
  }
  // Too narrow for that, both still fit.
  await on({ width: 900 }, async ({ view }) => {
    const [main, side] = [await view.locator('main').boundingBox(), await view.locator('aside').boundingBox()];
    assert.ok(main.x >= 0 && side.x > main.x + main.width && side.x + side.width <= 900 && side.width > 400);
    assert.equal(await view.locator('section').isVisible(), false, 'there is no room for the preview');
  });
  await on({ state: { project: null, tabs: [] } }, async ({ view, text }) => {
    assert.equal(await view.locator('aside').isVisible(), false);
    assert.match(await text('nav'), /Pick a project/);
  });
});

test('the matches are listed under the search, the best first, while the cursor is there', () => on({}, async ({ view, key, last, found, names, row }) => {
  assert.deepEqual(await found(), []);
  await view.keyboard.type('core');
  assert.deepEqual(await found(), ['src/core.rs', 'ui/kit/core.js']);
  assert.deepEqual(await names('aside'), ['src', 'core.rs', 'ui', 'kit', 'core.js'], 'the same ones as a tree');
  await key('ArrowDown');
  assert.equal(await view.locator('aside .cursor').getAttribute('title'), 'ui/kit/core.js', 'the tree follows');
  await key('Control+Enter');
  assert.deepEqual(await last('open'), { files: [{ path: 'ui/kit/core.js' }], leave: false });
  await view.locator('.completions .choice').first().click();
  assert.deepEqual(await last('open'), { files: [{ path: 'src/core.rs' }], leave: false });
  await row('core.rs').click();
  assert.equal(await view.locator('.completions').isVisible(), false, 'it does not cover the tabs');
}));

test('with no tab open in VS Code the keyboard begins in the projects, and Tab or Esc goes on to the search', async () => {
  for (const state of [{ tabs: [] }, { code: 'closed' }]) {
    await on({ state }, async ({ view, key, count, open }) => {
      assert.equal(await at(view), 'google_demo', 'the one before is lit, as after ↑');
      assert.equal(await view.locator('.recents').isVisible(), true);
      await key('Tab');
      assert.equal(await at(view), 'SEARCH');
      await open();
      await key('Escape');
      assert.deepEqual([await at(view), await count('leave')], ['SEARCH', 0]);
      await open();
      await view.keyboard.type('exca');
      assert.equal(await view.locator('.current input').inputValue(), 'exca', 'every letter lands there');
      await key('Control+f');
      assert.equal(await at(view), 'SEARCH');
    });
  }
  await on({}, async ({ view }) => {
    assert.equal(await at(view), 'SEARCH');
    await view.evaluate(() => ender.emit('state', { tabs: [] }));
    assert.equal(await at(view), 'SEARCH', 'closing the last tab does not move the keyboard');
  });
});

test('↓ in the empty search goes to the open tabs, and ↑ back', () => on({}, async ({ view, key, last, state }) => {
  await key('ArrowDown', 'ArrowDown', 'ArrowDown', 'Control+Enter');
  assert.deepEqual(await last('focus'), { tab: state.tabs[1].id, leave: false });
  await key('ArrowUp', 'ArrowUp');
  assert.equal(await at(view), 'DIV');
  await key('ArrowUp');
  assert.equal(await at(view), 'SEARCH');
}));

test('Enter and Tab open what is selected in the repository, and close what is selected in the tabs', () => on({}, async ({ view, marquee, key, last, count, state, row }) => {
  const ids = (...list) => list.map(i => state.tabs[i].id).sort();
  const closed = async () => (await last('close')).tabs.sort();
  await marquee('core.rs', 'main.rs');
  await key('Tab');
  assert.deepEqual(await last('open'), { files: [{ path: 'src/core.rs' }, { path: 'src/main.rs' }], leave: false });
  await marquee('core.rs', 'main.rs');
  await key('Enter');
  assert.equal((await last('open')).leave, true);
  assert.equal(await count('open'), 2);

  await marquee('pipe.rs', 'main.rs', 'nav');
  await key('Tab');
  assert.deepEqual(await closed(), ids(0, 1));
  await marquee('main.rs', 'README.md', 'nav');
  await key('Enter');
  assert.deepEqual(await closed(), ids(0, 2));
  assert.equal(await count('close'), 2);
  assert.equal(await count('focus'), 0);

  // Ctrl+Z takes back the last one of several, and Enter opens the rest.
  await marquee('core.rs', 'core.rs');
  await marquee('main.rs', 'main.rs');
  await key('Control+z', 'Enter');
  assert.deepEqual((await last('open')).files, [{ path: 'src/core.rs' }]);
  assert.equal(await count('close'), 2);
  await marquee('core.rs', 'core.rs');
  // In the search they jump and complete, whatever is selected.
  await view.keyboard.type('http');
  assert.equal(await view.locator('aside [aria-selected=true]').count(), 0, 'src is not lit up for a file that the search hides');
  await key('Enter');
  assert.deepEqual((await last('open')).files, [{ path: 'src/net/http.rs' }]);
  assert.equal(await view.locator('aside .count').innerText(), '1 file selected');
}));

test('only one of the two trees has a selection: beginning one ends the other', () => on({}, async ({ view, marquee, row, key, count }) => {
  const selected = side => view.locator(side + ' [aria-selected=true]');
  const colour = side => selected(side).first().evaluate(node => getComputedStyle(node).color);
  await marquee('pipe.rs', 'main.rs', 'nav');
  const red = await colour('nav');
  // It ends as soon as the new rectangle covers something, not when the mouse lets go.
  const [from, to] = [await row('core.rs').boundingBox(), await row('main.rs').boundingBox()];
  await view.mouse.move(from.x - 6, from.y + 8);
  await view.mouse.down();
  await view.mouse.move(to.x + 160, to.y + 12, { steps: 4 });
  assert.deepEqual([await selected('nav').count(), await selected('aside').count() > 0], [0, true]);
  await view.mouse.up();
  assert.notEqual(await colour('aside'), red);
  await row('README.md', 'nav').click({ modifiers: ['Control'] });
  assert.deepEqual([await selected('nav').count(), await selected('aside').count()], [1, 0], 'without the marquee too');
  assert.equal(await view.locator('.undo-event').count(), 0);
  await row('core.rs').click();
  assert.equal(await selected('nav').count(), 1, 'a plain click selects nothing');
  assert.equal(await count('close'), 0);
}));

// The list of keys at the bottom of a panel or a card, as { key: what it does }.
const told = async (view, host = 'main') => {
  await view.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))); // it follows with the next picture
  return view.locator(host + ' .ui-keys li').evaluateAll(list => Object.fromEntries(list.map(line => {
    const keys = [...line.querySelectorAll('kbd')].map(key => key.textContent);
    return [keys.join(' '), line.textContent.slice(keys.join('').length)];
  })));
};

test('the panel with the keyboard lists its keys, and the other one how to come there', () => on({}, async ({ view, key, row }) => {
  assert.deepEqual(await told(view), { Tab: 'recent projects', '↓': 'open tabs', 'Ctrl+F': 'search in files', 'Ctrl+N': 'new file or folder', Esc: 'close enderpearl' });
  assert.deepEqual(await told(view, 'aside'), { 'Shift+Tab': 'press twice to focus repository' });
  await view.keyboard.type('r');
  assert.deepEqual(await told(view), {
    Enter: 'open', 'Ctrl+Enter': 'open & stay', '↑ ↓': 'navigate', Tab: 'complete path', 'Ctrl+F': 'search in files', Esc: 'clear search',
  });
  await key('Control+a');
  await view.keyboard.type('docs/new.md');
  assert.equal((await told(view)).Enter, 'create & open');
  await key('Escape', 'Tab');
  assert.deepEqual(await told(view), { Enter: 'focus window', '↑ ↓': 'navigate', 'Shift+Del': 'remove from list', Tab: 'back to search', Esc: 'back to search' });
  await key('ArrowDown');
  assert.deepEqual(Object.keys(await told(view)), ['Enter', '↑ ↓', 'Shift+Del', 'Esc'], 'Tab goes back only when nothing was done');
  await key('Escape', 'Shift+Tab');
  assert.deepEqual(await told(view), { Enter: 'switch to tab', 'Ctrl+Enter': 'show & stay', Space: 'select tab', Del: 'close tab', Esc: 'back to search' });
  assert.deepEqual(await told(view, 'aside'), { 'Shift+Tab': 'focus repository' });
  await key('Home');
  assert.equal((await told(view)).Enter, 'collapse');
  await row('core.rs').click();
  assert.deepEqual(await told(view), { 'Shift+Tab': 'focus search' });
  assert.deepEqual(await told(view, 'aside'), {
    Enter: 'open', 'Ctrl+Enter': 'open & stay', Space: 'select', Del: 'move to Recycle Bin', 'Ctrl+N': 'new file or folder', Esc: 'back to search',
  });
}));

test('with a selection the list tells what it is for, also while the marquee is drawn', () => on({}, async ({ view, marquee, row, key, state }) => {
  const count = side => view.locator(side + ' .count').textContent();
  const place = () => view.locator('aside > .ui-keys').boundingBox().then(box => box.y);
  const before = await place();
  const [from, to] = [await row('http.rs').boundingBox(), await row('core.rs').boundingBox()];
  await view.mouse.move(from.x - 6, from.y + 8);
  await view.mouse.down();
  await view.mouse.move(from.x + 160, from.y + 12, { steps: 3 });
  assert.equal(await count('aside'), '1 file selected');
  assert.deepEqual(await told(view, 'aside'), { Enter: 'open selected', Tab: 'open & stay', Esc: 'cancel drag' });
  assert.equal(await view.locator('.undo').isVisible(), false, 'the tree keeps its height until the mouse lets go');
  await view.mouse.move(to.x + 160, to.y + 12, { steps: 3 });
  assert.match(await count('aside'), /^[2-9] files selected$/);
  await view.mouse.up();
  const blue = { Enter: 'open selected', Tab: 'open & stay', Del: 'move to Recycle Bin', 'Ctrl+Z': 'undo selection', 'Shift+↑ ↓': 'select more', Esc: 'clear selection' };
  assert.deepEqual(await told(view, 'aside'), blue);
  assert.equal(await place(), before, 'nothing moves');
  await key('Delete');
  assert.deepEqual(await told(view, 'aside'), { Enter: 'Delete', Esc: 'cancel' });
  await key('Escape', 'Escape');
  await row('data').click({ modifiers: ['Control'] });
  assert.equal(await count('aside'), '40 files selected · asks first');
  // In the search the keys are for the search, but Esc still ends the selection.
  await view.locator('.filter input').focus();
  assert.deepEqual([(await told(view)).Tab, (await told(view)).Esc], ['recent projects', 'clear selection']);
  await key('Escape');
  await row('empty').click({ modifiers: ['Control'] });
  assert.equal((await told(view, 'aside')).Enter, 'expand', 'a folder alone is not opened');

  await marquee('pipe.rs', 'main.rs', 'nav');
  assert.equal(await count('nav'), '2 selected · VS Code asks to save');
  assert.deepEqual(await told(view), { 'Enter Tab': 'close 2 tabs', 'Ctrl+Z': 'undo selection', 'Shift+↑ ↓': 'select more', Esc: 'clear selection' });
  // Without the helper no tab can be closed, and VS Code comes to the front with what it opens.
  await view.evaluate(state => ender.emit('open', { ...state, code: 'cached' }), state);
  await marquee('README.md', 'README.md', 'nav');
  assert.equal(await count('nav'), '1 selected · not connected');
  assert.equal('Enter Tab' in await told(view), false);
  await marquee('core.rs', 'core.rs');
  assert.equal((await told(view, 'aside'))['Enter Tab'], 'open selected');
}));

test('a card lists its own keys, and the panels behind it none', () => on({}, async ({ view, key, row }) => {
  await key('ArrowUp', 'ArrowDown', 'Enter');
  assert.deepEqual(await told(view, '.ui-switch'), { Enter: 'Switch', '↑ ↓': 'navigate', Esc: 'close' });
  assert.deepEqual([await told(view), await told(view, 'aside')], [{}, {}]);
  await view.waitForTimeout(350); // the card has come in
  const place = () => view.locator('.ui-switch .card').boundingBox();
  const before = await place();
  await key('ArrowDown');
  assert.deepEqual(await told(view, '.ui-switch'), { Space: 'uncheck', Enter: 'Switch', '→': 'edit command', '↑ ↓': 'navigate', Esc: 'close' });
  assert.deepEqual(await place(), before, 'a longer list does not move the card: a click would miss');
  await key('Space');
  assert.equal((await told(view, '.ui-switch')).Space, 'check');
  await key('ArrowRight');
  assert.deepEqual(await told(view, '.ui-switch'), { Enter: 'save', 'Shift+Enter': 'new line', Esc: 'save & back' });
  await key('Escape', 'Escape');
  assert.equal((await told(view)).Esc, 'close enderpearl');
  await row('data').click({ modifiers: ['Control'] });
  await key('Enter');
  assert.deepEqual(await told(view, '.ui-choice'), { Enter: 'Cancel', '← →': 'choose option', Esc: 'cancel' });
}));

test('Tab in the empty search goes to the projects, and back when nothing was done there', () => on({}, async ({ view, key, count }) => {
  const field = view.locator('.filter input');
  await key('Tab');
  assert.equal(await at(view), 'google_demo', 'the previous project is lit, as with ↑');
  await key('Tab');
  assert.equal(await at(view), 'SEARCH');
  await key('Tab', 'Tab', 'Tab');
  assert.equal(await at(view), 'google_demo', 'again and again');
  // Whatever is done there ends it: Tab goes on, as anywhere else.
  await key('ArrowDown', 'Tab');
  assert.notEqual(await at(view), 'SEARCH');
  await key('Escape');
  await field.focus();
  await key('Tab', 'w', 'Backspace', 'Tab');
  assert.notEqual(await at(view), 'SEARCH', 'also when the text is gone again');
  await field.focus();
  // ↑ came another way, so Tab does not go back.
  await key('ArrowUp', 'Tab');
  assert.notEqual(await at(view), 'SEARCH');
  await field.focus();
  // Held down it does not flicker between the two.
  await view.keyboard.down('Tab');
  for (let i = 0; i < 4; i++) await view.keyboard.down('Tab');
  await view.keyboard.up('Tab');
  assert.equal(await at(view), 'google_demo');
  await key('Tab', 'Control+f', 'Tab');
  assert.equal(await at(view), 'google_demo', 'from the search in files too');
  await key('Tab', 'Control+p');
  await view.keyboard.type('ui/ki');
  await key('Tab');
  assert.equal(await field.inputValue(), 'ui/kit/', 'with text in the search it completes');
  assert.equal(await count('switch'), 0);
}));

test('once Ctrl+Z has emptied the selection, Enter and Tab do what they always do', () => on({}, async ({ view, row, marquee, key, last, count, state }) => {
  await marquee('core.rs', 'main.rs');
  await key('Control+z', 'Tab');
  assert.equal(await count('open'), 0);
  assert.equal(await view.evaluate(() => !!document.activeElement.closest('aside .files')), false, 'Tab went on');
  await marquee('main.rs', 'main.rs', 'nav');
  await key('Control+z', 'Tab');
  await row('main.rs', 'nav').click();
  await marquee('main.rs', 'main.rs', 'nav');
  await key('Control+z', 'Enter');
  assert.deepEqual(await last('focus'), { tab: state.tabs[0].id, leave: true });
  assert.equal(await count('close'), 0);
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
  await view.evaluate(() => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', 'pasted');
    document.querySelector('.ui-switch .go').dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true }));
  });
  assert.equal(await view.locator('.filter input').inputValue(), '', 'what is pasted on the card does not reach the search');
  await view.getByRole('button', { name: 'Switch', exact: true }).click();
  assert.deepEqual(await last('switch'), { path: 'F:\\excalidraw' });
}));

test('a command is folded away under its label, and can be edited as soon as it shows', () => on({}, async ({ view, key, last, count, text }) => {
  const agent = name => view.locator('.ui-switch .item').filter({ has: view.getByRole('button', { name, exact: true }) });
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
  assert.equal(await view.locator('.ui-switch .item').count(), 3);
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
  assert.deepEqual(await listed(view), ['wizard_cli', 'wiz_tree', 'New project wiz', 'Open folder…']);
  assert.equal(await at(view), 'wizard_cli');
  assert.deepEqual(await view.locator('.history mark').allTextContents(), ['wiz', 'wiz']);
  await key('ArrowDown');
  assert.equal(await at(view), 'wiz_tree');
  await view.keyboard.type('_'); // typing goes on where the cursor is, and lights the best one again
  assert.deepEqual([await listed(view), await at(view)], [['wiz_tree', 'New project wiz_', 'Open folder…'], 'wiz_tree']);
  await key('Enter');
  assert.match(await view.locator('.ui-switch .card').innerText(), /Switch to wiz_tree\?/);
  assert.equal(await count('projects'), 1);
  await key('Escape', 'ArrowUp');
  assert.equal((await listed(view)).length, 9, 'the search is over');
  await view.keyboard.type('OOGLE');
  assert.deepEqual(await listed(view), ['google_demo', 'notes', 'New project OOGLE', 'Open folder…'], 'the path counts too, after the names');
  assert.deepEqual(await view.locator('.history small mark').allTextContents(), ['oogle']);
  await view.keyboard.press('Control+a');
  await view.keyboard.type('f:/be');
  assert.equal(await at(view), 'beacon', 'the current project, when nothing else is found');
  await view.keyboard.type('xx/');
  assert.equal(await at(view), 'New project bexx', 'nothing is found, so it can be a new one');
  assert.match(await view.locator('.history .recents').innerText(), /No matching projects/);
  await view.keyboard.type('?');
  assert.equal(await at(view), 'NONE', 'that is no name for one');
  await key('Enter');
  assert.equal(await count('pick') + await view.locator('.ui-switch .card:visible').count(), 0, 'Enter without a match does nothing');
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
  assert.deepEqual(await listed(view), ['SpecAdapt', 'New project spec', 'Open folder…']);
  await entry('SpecAdapt').click();
  assert.match(await view.locator('.ui-switch .card').innerText(), /Switch to SpecAdapt\?/);
  await key('Escape');
  assert.equal(await at(view), 'SEARCH');
}));

test('↑ in the search goes to the projects, after the rows above the cursor', () => on({}, async ({ view, key }) => {
  assert.equal(await view.locator('.history input').getAttribute('placeholder'), 'beacon');
  assert.equal(await view.locator('.history kbd').count(), 0, 'the key is not written on the card');
  await key('ArrowUp');
  assert.equal(await at(view), 'google_demo', 'the previous project');
  await key('Escape');
  assert.equal(await at(view), 'SEARCH');
  await view.keyboard.type('part');
  await key('ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp');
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
  assert.deepEqual(await last('switch'), { path: 'F:\\google_demo', focusOnly: true });
}));

test('a live window wins over a late cache read, including in the project search and switch card', () => on({}, async ({ view, key, text, state, count }) => {
  await key('ArrowUp');
  await view.keyboard.type('google_demo');
  await view.evaluate(() => {
    ender.emit('state', { revision: 3, openFolders: ['f:\\beacon'], tabs: [], terminals: [] });
    ender.emit('state', { revision: 2, code: 'cached', openFolders: ['f:\\google_demo'] });
  });
  assert.equal(await text('.history .state'), 'VS Code');
  await key('Enter');
  assert.equal(await count('switch'), 0);
  const warning = view.locator('.ui-switch .warn');
  assert.equal(await warning.isVisible(), false);
  await view.evaluate(tabs => ender.emit('state', { revision: 4, tabs, terminals: ['build'] }), state.tabs);
  assert.match(await warning.innerText(), /build.*unsaved changes/s);
  await key('Escape', 'ArrowUp');
  await view.evaluate(() => ender.emit('state', { revision: 5, openFolders: ['f:\\GOOGLE_DEMO'] }));
  await key('Enter');
  assert.equal(await count('switch'), 1);
}));

test('a save refreshes the preview and active search without reading the tree again', () => on({}, async ({ view, key, count }) => {
  const before = await count('tree');
  await view.evaluate(() => {
    answers.about = () => ({ readme: '# Saved' });
    ender.emit('files', { root: 'F:\\beacon', tree: false, paths: ['README.md'] });
  });
  await view.getByText('Saved', { exact: true }).waitFor();
  await key('Control+f');
  await view.keyboard.type('pipe');
  await view.waitForFunction(() => document.querySelector('aside .count').textContent === '3 results in 2 files');
  await view.evaluate(() => {
    window.hits = serial => ({ serial, done: true, files: [] });
    ender.emit('files', { root: 'F:\\beacon', tree: false, paths: ['src/main.rs'] });
  });
  await view.waitForFunction(() => document.querySelector('aside .count').textContent === '0 results in 0 files');
  assert.equal(await count('tree'), before);
  assert.equal(await view.locator('.filter input').inputValue(), 'pipe');
  await key('Control+p');
  await view.evaluate(() => ender.emit('files', { root: 'F:\\other', tree: true, paths: [] }));
  assert.equal(await count('tree'), before);
}));

test('switching the workspace drops the old listing, selection and pending search', () => on({}, async ({ view, key, row, names, count }) => {
  await row('main.rs').click({ modifiers: ['Control'] });
  await key('Control+f');
  await view.evaluate(() => {
    answers.search = () => true;
    answers.tree = () => ({ root: 'next', stamp: 's2', files: ['new.txt'], folders: [] });
  });
  await view.keyboard.type('pipe');
  await view.waitForFunction(() => asked.some(([name, args]) => name === 'search' && args.query));
  await view.evaluate(() => {
    const serial = asked.findLast(([name]) => name === 'search')[1].serial;
    ender.emit('state', { project: { path: 'F:\\next', name: 'next' }, tabs: [] });
    ender.emit('hits', hits(serial, 'pipe'));
  });
  assert.deepEqual(await names('aside'), ['new.txt']);
  assert.equal(await view.locator('.undo').isVisible(), false);
  assert.equal(await view.locator('.filter input').inputValue(), '');
  assert.equal(await count('open'), 0);
}));

test('a tab without a file is a row of its own, in no folder, and Elsewhere is for files', () => on({}, async ({ view, row, key, last, names, state }) => {
  const welcome = { ...state.tabs[3], id: 'tab:Welcome', label: 'Welcome' };
  const look = () => row('Welcome', 'nav').evaluate(line => [line.style.paddingLeft, line.querySelector('path').getAttribute('d') === Pearl.ui.icons.page]);
  await view.evaluate(tabs => ender.emit('state', { tabs }), [welcome]);
  assert.deepEqual([await names('nav'), await look()], [['Welcome'], ['6px', true]]);
  await view.evaluate(tabs => ender.emit('state', { tabs }), [welcome, { ...welcome, id: 'x', label: 'notes.txt', file: 'C:\\notes.txt' }, state.tabs[0]]);
  assert.deepEqual([await names('nav'), await look()], [['src', 'main.rs', 'Welcome', 'Elsewhere', 'notes.txt'], ['6px', true]]);
  await row('Elsewhere', 'nav').click({ modifiers: ['Control'] });
  await key('Enter');
  assert.deepEqual(await last('close'), { tabs: ['x'] }, 'the folder has only the file');
  await row('Welcome', 'nav').click();
  assert.deepEqual(await last('focus'), { tab: 'tab:Welcome', leave: false });
}));

test('a tab selected under Elsewhere keeps its identity when another tab closes', () => on({}, async ({ view, row, key, last, state }) => {
  const others = ['one', 'two', 'three'].map(label => ({ ...state.tabs[3], id: 'tab:' + label, label, file: 'C:\\' + label }));
  await view.evaluate(tabs => ender.emit('state', { tabs }), others);
  await row('two', 'nav').click({ modifiers: ['Control'] });
  await view.evaluate(tabs => ender.emit('state', { tabs }), others.slice(1));
  await key('Enter');
  assert.deepEqual(await last('close'), { tabs: ['tab:two'] });
}));

test('a failed removal stays in recent projects and a switch waits for the last setting', () => on({}, async ({ view, key, count, last }) => {
  await view.evaluate(() => {
    answers.forget = () => { throw Error('Still open'); };
    answers.settings = () => new Promise(resolve => { window.kept = resolve; });
  });
  await key('ArrowUp', 'ArrowDown', 'Shift+Delete');
  assert.ok((await listed(view)).includes('excalidraw'));
  await key('Escape', 'ArrowUp', 'ArrowDown', 'Enter');
  const tick = view.locator('.ui-switch .row input').last();
  await tick.check();
  await tick.uncheck();
  await key('Enter');
  assert.equal(await count('switch'), 0);
  assert.equal(await count('settings'), 1);
  await view.evaluate(() => kept(true));
  assert.equal((await last('settings')).newWindow, false);
  assert.equal(await count('switch'), 0);
  await view.evaluate(() => kept(true));
  assert.equal(await count('switch'), 1);
}));

test('no git is searched until it is ticked, and the ticks are kept', () => on({}, async ({ view, key, last, count, text }) => {
  const card = view.locator('.ui-gits .card');
  await key('ArrowUp');
  await view.keyboard.type('wiz');
  assert.deepEqual(await last('projects'), { scan: 'due' });
  await key('Escape');
  await view.locator('.history').getByRole('button', { name: /Which gits/ }).click();
  assert.deepEqual(await last('projects'), { scan: '' }, 'to look at the list starts nothing');
  const ticks = card.locator('input[type=checkbox]');
  assert.deepEqual(await ticks.evaluateAll(list => list.map(box => box.checked)), [false, false]);
  assert.match(await card.innerText(), /WSL\s+A scan starts WSL, which takes memory/);
  assert.equal(await card.getByText('Scan now').isDisabled(), true);
  assert.equal(await count('settings'), 0);

  await view.evaluate(() => { scans.git = { count: 3, busy: true }; });
  await card.getByLabel('Search Windows').check();
  assert.deepEqual((await last('settings')).git, [{ name: 'Windows', command: 'git', on: true }, { name: 'WSL', command: 'wsl git', on: false }]);
  assert.deepEqual(await last('projects'), { scan: 'due' });
  assert.match(await card.innerText(), /Windows\s+Scanning… 3 repositories/);
  // The scan tells of what it finds, and at its end.
  await view.evaluate(async () => { scans.git = { count: 27, scanned: true }; ender.emit('projects', await answers.projects()); });
  assert.match(await card.innerText(), /Windows\s+27 repositories/);
  await card.getByText('Scan now').click();
  assert.deepEqual(await last('projects'), { scan: 'all' });

  // Another git. It is not ticked either.
  await card.getByText('Add a git').click();
  await view.keyboard.type('wsl -d Debian git');
  await key('Enter');
  assert.deepEqual((await last('settings')).git[2], { name: 'wsl -d Debian git', command: 'wsl -d Debian git', on: false });
  await view.evaluate(async () => { scans['wsl git'] = { error: 'wsl did not start' }; });
  await card.getByLabel('Search WSL', { exact: true }).check();
  assert.match(await card.innerText(), /WSL\s+wsl did not start/);
  await key('Escape');
  assert.equal(await card.isVisible(), false);
  assert.equal(await count('leave'), 0);
  assert.equal(await at(view), 'SEARCH');
}));

test('the repositories that git finds come into the project search while it runs', () => on({}, async ({ view, key, last, count }) => {
  await view.evaluate(() => {
    const { projects } = answers;
    window.more = [];
    scans.git = { busy: true, on: true };
    answers.projects = () => ({ ...projects(), list: [...projects().list, ...more] });
  });
  await key('ArrowUp');
  await view.keyboard.type('pawn');
  assert.match(await view.locator('.history .recents').innerText(), /No matching projects[^]*Looking for repositories/);
  await view.evaluate(() => {
    more.push({ path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\pawnarchy', name: 'pawnarchy', open: false, found: true });
    scans.git = { count: 1, scanned: true, on: true };
    ender.emit('projects', answers.projects());
  });
  assert.deepEqual(await listed(view), ['pawnarchy', 'New project pawn', 'Open folder…']);
  assert.doesNotMatch(await view.locator('.history .recents').innerText(), /Looking/);
  await key('Shift+Delete');
  assert.equal(await count('forget'), 0, 'VS Code has no such entry');
  await key('Enter', 'Enter');
  assert.deepEqual(await last('switch'), { path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\pawnarchy' });
}));

test('news of a scan that overtakes the answer to the search is not lost', () => on({}, async ({ view, key, pause }) => {
  await view.evaluate(() => {
    const { projects } = answers;
    answers.projects = async () => {
      const old = projects();
      ender.emit('projects', { list: [...old.list, { path: 'D:\\new\\pawn', name: 'pawn', found: true }], git: old.git });
      await new Promise(resolve => setTimeout(resolve, 60));
      return old;
    };
  });
  await key('ArrowUp');
  await view.keyboard.type('pawn');
  await pause(120);
  assert.deepEqual(await listed(view), ['pawn', 'New project pawn', 'Open folder…']);
}));

test('a new project is asked about git init, after the switch card', () => on({}, async ({ view, key, last, count, text }) => {
  await view.evaluate(() => { answers.fresh = () => true; });
  const pick = async () => {
    await view.waitForFunction(() => document.activeElement.closest('.filter')); // the card before has closed
    await key('ArrowUp', 'ArrowDown', 'Enter', 'Enter');
    await view.locator('.ui-choice').waitFor();
  };
  await pick();
  assert.match(await text('.ui-choice'), /Start git in excalidraw\?/);
  assert.equal(await count('switch'), 0);
  await key('Escape');
  assert.equal(await count('switch') + await count('init') + await count('leave'), 0, 'Esc gives up the whole switch');
  assert.equal(await at(view), 'SEARCH');
  await pick();
  await key('ArrowLeft', 'Enter');
  assert.deepEqual([await count('init'), await last('switch')], [0, { path: 'F:\\excalidraw' }]);
  await pick();
  await key('Enter');
  assert.deepEqual(await last('init'), { path: 'F:\\excalidraw' });
  assert.equal(await count('switch'), 2);
  // When git cannot do it, the project does not open as if it had.
  await view.evaluate(() => { answers.init = () => { throw Error('git did not start'); }; });
  await pick();
  await key('Enter');
  assert.equal(await text('.notice'), 'git did not start');
  assert.equal(await count('switch'), 2);
}));

// The card of a new project, by its parts.
const making = view => {
  const card = view.locator('.ui-switch .card');
  return { card, name: card.getByLabel('Name', { exact: true }), folder: card.getByLabel('Folder', { exact: true }), place: card.locator('.place'),
    go: card.locator('.go'), init: card.getByLabel('git init'), readme: card.getByLabel('README.md') };
};

test('a new project: its name is typed in the picker, one card asks for the rest, and it opens', () => on({}, async ({ view, key, last, count }) => {
  const { card, name, folder, place, go, init, readme } = making(view);
  await key('ArrowUp');
  await view.keyboard.type('pawn');
  assert.equal(await at(view), 'New project pawn');
  assert.equal((await told(view)).Enter, 'new project');
  await key('Enter');
  assert.deepEqual([await name.inputValue(), await folder.inputValue(), await place.innerText()], ['pawn', 'F:\\', 'F:\\pawn'], 'beside the current one');
  assert.deepEqual([await init.isChecked(), await readme.isChecked()], [true, false]);
  assert.match(await card.innerText(), /2 terminals[^]*Use a new window/);
  assert.doesNotMatch(await card.innerText(), /Close all open tabs/, 'it has none');
  assert.deepEqual(await told(view, '.ui-switch'), { Enter: 'Create', '↑ ↓': 'navigate', Esc: 'close' });
  await key('Escape');
  assert.equal(await count('make') + await count('switch') + await count('leave'), 0, 'Esc gives it up');
  assert.equal(await at(view), 'SEARCH');

  await key('ArrowUp');
  await view.keyboard.type('pawn');
  await key('Enter');
  await view.keyboard.type(' 2'); // the cursor is behind the name
  await key('ArrowDown', 'ArrowDown', 'ArrowDown', 'Space');
  assert.equal((await last('settings')).readme, true);
  await key('Enter');
  assert.deepEqual(await last('make'), { folder: 'F:\\', name: 'pawn 2', init: true, readme: true });
  assert.deepEqual(await last('switch'), { path: 'F:\\pawn 2' });
  assert.equal(await count('fresh') + await count('init'), 0, 'there is no second question');
}));

test('a new project goes only where there is room, and starts git only where it can', () => on({}, async ({ view, key, last, count, pause }) => {
  const { name, folder, place, go, init } = making(view);
  // The entry is there without a search, too. It has no name yet.
  await key('ArrowUp', 'ArrowUp', 'ArrowUp', 'ArrowUp');
  assert.equal(await at(view), 'New project…');
  await key('Enter');
  assert.equal(await place.innerText(), 'Type a name for it.');
  assert.equal(await go.isDisabled(), true);
  assert.equal('Enter' in await told(view, '.ui-switch'), false);
  await view.keyboard.type('Notebook');
  await view.waitForFunction(() => document.querySelector('.place.error')?.textContent === 'F:\\Notebook is there already.');
  assert.equal(await go.isDisabled(), true);
  await key('Enter');
  assert.equal(await count('make'), 0);
  // The next letter takes the reason away, at once.
  await view.keyboard.type('s');
  assert.deepEqual([await place.innerText(), await go.isDisabled()], ['F:\\Notebooks', false]);

  await folder.fill('F:\\mono\\');
  await pause(200);
  assert.equal(await place.innerText(), 'F:\\mono\\Notebooks');
  assert.deepEqual([await init.isDisabled(), await init.isChecked()], [true, false]);
  assert.match(await making(view).card.innerText(), /In a repository already/);
  await view.evaluate(() => { answers.pick = () => ({ path: 'D:\\work', name: 'work', open: false }); });
  await making(view).card.getByRole('button', { name: 'Choose another folder' }).click();
  await view.waitForFunction(() => document.querySelector('.place').textContent === 'D:\\work\\Notebooks');
  assert.deepEqual(await last('pick'), { folder: 'F:\\mono\\' });
  await pause(50);
  assert.equal(await init.isChecked(), true, 'the tick was only out of use there');
  assert.equal(await count('settings'), 0);
  // An answer about an older name says nothing about this one.
  await view.evaluate(() => {
    const { room } = answers;
    answers.room = async place => {
      if (place.name !== 'slow') return room(place);
      await new Promise(resolve => setTimeout(resolve, 250));
      return { problem: 'too late' };
    };
  });
  await name.fill('slow');
  await pause(180);
  await name.fill('quick');
  await pause(400);
  assert.equal(await place.innerText(), 'D:\\work\\quick');
  await key('Enter');
  assert.deepEqual(await last('make'), { folder: 'D:\\work', name: 'quick', init: true, readme: false });
}));

test('from a project in WSL, a new one goes beside the last project that is not there', () => on({}, async ({ view, key, state }) => {
  const { folder, place } = making(view);
  const project = { path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\site', name: 'site', open: true };
  await view.evaluate(state => ender.emit('open', state), { ...state, project, recents: [project, state.recents[4], ...state.recents] });
  await key('ArrowUp');
  await view.keyboard.type('pawn');
  await key('Enter');
  assert.deepEqual([await folder.inputValue(), await place.innerText()], ['C:\\Users\\me\\Documents', 'C:\\Users\\me\\Documents\\pawn']);
}));

test('a new project that could not be made comes back with the reason and what was filled in', () => on({}, async ({ view, key, last, count, text }) => {
  const { name, place, init } = making(view);
  await view.evaluate(() => {
    const { make } = answers;
    answers.make = wanted => { if (wanted.init) throw Error('git did not start'); return make(wanted); };
  });
  await key('ArrowUp');
  await view.keyboard.type('d:/work/pawn');
  await key('Enter', 'Enter');
  await view.waitForFunction(() => document.querySelector('.place.error')?.textContent === 'git did not start');
  await view.waitForTimeout(100);
  assert.equal(await place.innerText(), 'git did not start', 'also when there is room for it');
  assert.equal(await name.inputValue(), 'pawn');
  assert.equal(await count('switch'), 0);
  await init.click();
  assert.equal(await place.innerText(), 'd:\\work\\pawn');
  await key('Enter');
  assert.deepEqual(await last('make'), { folder: 'd:\\work', name: 'pawn', init: false, readme: false });
  assert.deepEqual(await last('switch'), { path: 'd:\\work\\pawn' });
  // It is there now, so what is left to go wrong is told as for any other project.
  await view.evaluate(() => { answers.switch = () => { throw Error('VS Code is busy'); }; });
  await key('ArrowUp');
  await view.keyboard.type('rook');
  await key('Enter', 'Enter');
  await view.waitForFunction(() => document.querySelector('.notice').textContent);
  assert.equal(await text('.notice'), 'VS Code is busy');
  assert.equal(await count('make'), 3);
}));

test('the preview: the README of the project, or its commits, or that there is nothing', () => on({}, async ({ view, key, pause, text, count }) => {
  const [main, left, side] = [await view.locator('main').boundingBox(), await view.locator('section').boundingBox(), await view.locator('aside').boundingBox()];
  assert.ok(left.x > 0 && left.x + left.width < main.x);
  assert.equal(Math.round(left.width), Math.round(side.width));
  assert.match(await text('section header'), /beacon\s+README/);
  assert.match(await text('section .sheet'), /^Beacon\s+A small program that finds the nearest pipe\.\s+•\s+Starts with Windows\s+•\s+Needs no settings\s+Start it with:\s+cargo run\s+Key/);
  await key('ArrowUp', 'ArrowDown');
  await pause(200);
  assert.match(await text('section'), /excalidraw\s+Recent commits\s+Draw the arrows first\s+1f2e3d4 · Kim · 2 days ago/);
  await key('ArrowDown');
  await pause(200);
  assert.match(await text('section'), /SpecAdapt\s+Not available: there is no README here, and no commits\./);
  // Back again: that is known, and not read twice.
  const asked = await count('about');
  await key('ArrowUp');
  await pause(200);
  assert.match(await text('section'), /Draw the arrows first/);
  assert.equal(await count('about'), asked);
  await key('Escape');
  await pause(200);
  assert.match(await text('section header'), /beacon/, 'the current project when the user is on none');
  await view.evaluate(() => { answers.about = () => ({ asleep: 'Ubuntu' }); });
  await key('ArrowUp');
  await pause(200);
  assert.match(await text('section'), /Ubuntu is not running\. A preview does not start it/);
}));

test('the preview of a file follows the keyboard and the mouse', () => on({}, async ({ view, key, last, row, pause, text, count }) => {
  const title = () => text('section header strong');
  await view.keyboard.type('core');
  await pause(200);
  assert.deepEqual(await last('preview'), { path: 'src/core.rs' });
  assert.equal(await title(), 'core.rs');
  await key('ArrowDown');
  await pause(200);
  assert.deepEqual(await last('preview'), { path: 'ui/kit/core.js' });
  await view.mouse.move(9, 9);
  await row('core.rs').hover();
  await pause(300);
  assert.equal(await title(), 'core.rs', 'the mouse goes first');
  await view.locator('main > .ui-keys').hover();
  await pause(300);
  assert.equal(await title(), 'core.js', 'and gives it back');
  // Nothing is read for rows that are only passed.
  const asked = await count('preview');
  await key('Control+a', 'Delete', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown');
  await pause(200);
  assert.ok(await count('preview') - asked <= 1);
  assert.equal(await title(), 'main.rs', 'the open tabs');
  await key('ArrowUp');
  await pause(200);
  assert.match(await text('section .note'), /changes that are not/);
  await key('End');
  await pause(200);
  assert.match(await text('section'), /Settings\s+This tab shows no file\./);
  await row('docs').click();
  await row('img').click();
  await row('one.png').hover();
  await pause(300);
  assert.match(await text('section header'), /one\.png\s+320 × 180/);
}));

test('the preview of a match shows its line, and a late answer does not replace a newer one', () => on({}, async ({ view, key, last, pause, text }) => {
  await key('Control+f');
  await view.keyboard.type('pipe');
  await pause(400);
  assert.deepEqual(await last('preview'), { path: 'docs/guide.md', line: 3 });
  await key('ArrowDown', 'ArrowDown', 'ArrowDown');
  await pause(200);
  assert.deepEqual(await last('preview'), { path: 'src/main.rs', line: 40 });
  assert.match(await text('section header'), /main\.rs\s+line 40/);
  const hit = await view.locator('section .hit').boundingBox(), sheet = await view.locator('section .sheet').boundingBox();
  assert.ok(Math.abs(hit.y + hit.height / 2 - sheet.y - sheet.height / 2) < 30, 'in the middle');
  assert.equal(await text('section mark'), 'pipe');
  await view.evaluate(() => {
    const { preview } = answers;
    answers.preview = async args => {
      if (args.line === 12) await new Promise(resolve => setTimeout(resolve, 300));
      return preview(args);
    };
  });
  await key('ArrowUp');
  await pause(120);
  await key('ArrowDown', 'ArrowUp', 'ArrowUp', 'ArrowUp');
  await pause(500);
  assert.match(await text('section header'), /guide\.md/);
}));

test('Esc ends the selection and goes back to the search, and only leaves from there', () => on({}, async ({ view, row, marquee, key, count }) => {
  const selected = () => view.locator('.file[aria-selected=true]').count();
  // Each of these is one Esc away from the search, and two from leaving.
  const cases = {
    'a selection in the repository': () => marquee('core.rs', 'main.rs'),
    'several of them': async () => { await marquee('core.rs', 'core.rs'); await marquee('main.rs', 'main.rs'); },
    'a selection in the tabs': () => marquee('main.rs', 'main.rs', 'nav'),
    'a selection, with the keyboard in the search': async () => { await marquee('core.rs', 'core.rs'); await view.locator('.filter input').focus(); },
    'the keyboard in the tabs': () => key('Shift+Tab'),
    'the keyboard in the repository': () => key('Shift+Tab', 'Shift+Tab'),
    'a file that was clicked': () => row('core.rs').click(),
    'a button': () => view.getByLabel('Reload repository').focus(),
  };
  let left = 0;
  for (const [name, begin] of Object.entries(cases)) {
    await begin();
    await key('Escape');
    assert.deepEqual([await selected(), await at(view), await count('leave')], [0, 'SEARCH', left], name);
    await key('Escape');
    assert.equal(await count('leave'), ++left, name + ', then leave');
  }
  // One step at a time: the marquee, then the selection that was there before it.
  await marquee('README.md', 'README.md');
  await view.waitForTimeout(60); // the selections have come under the tree, as in marquee()
  const box = await row('core.rs').boundingBox();
  await view.mouse.move(box.x - 6, box.y + 8);
  await view.mouse.down();
  await view.mouse.move(box.x + 100, box.y + 12, { steps: 3 });
  assert.equal(await selected(), 2);
  await key('Escape');
  await view.mouse.up();
  assert.equal(await selected(), 1);
  await key('Escape');
  assert.deepEqual([await selected(), await at(view)], [0, 'SEARCH']);
  // Held down, it is one step only.
  await marquee('core.rs', 'core.rs');
  await view.keyboard.down('Escape');
  for (let i = 0; i < 4; i++) await view.keyboard.down('Escape');
  await view.keyboard.up('Escape');
  assert.equal(await count('leave'), left);
}));

test('Esc empties the search before it leaves, and Ctrl+Z brings the text back', () => on({}, async ({ view, key, count, names, found, marquee, last, pause }) => {
  const field = view.locator('.filter input'), all = await names('aside');
  await view.keyboard.type('core');
  assert.deepEqual(await names('aside'), ['src', 'core.rs', 'ui', 'kit', 'core.js']);
  await key('Escape');
  assert.deepEqual([await field.inputValue(), await at(view), await count('leave')], ['', 'SEARCH', 0]);
  assert.deepEqual([await names('aside'), await found()], [all, []], 'the whole repository is back');
  await key('Control+z');
  assert.equal(await field.inputValue(), 'core');
  assert.deepEqual(await names('aside'), ['src', 'core.rs', 'ui', 'kit', 'core.js']);
  await key('Escape', 'Escape');
  assert.equal(await count('leave'), 1);

  // In the search in files too, which stays what it is.
  await key('Control+f');
  await view.keyboard.type('pipe');
  await pause(250);
  await key('Escape');
  assert.deepEqual([await field.inputValue(), await field.getAttribute('placeholder'), await count('leave')], ['', 'Search in files', 1]);
  assert.equal((await last('search')).query, '', 'the program stops searching');
  await key('Control+p');

  // From a list that the text has narrowed: the selection, the text, then out.
  await view.keyboard.type('core');
  await marquee('core.rs', 'core.rs');
  await key('Escape');
  assert.deepEqual([await field.inputValue(), await at(view), await view.locator('.file[aria-selected=true]').count()], ['core', 'SEARCH', 0]);
  await key('Escape');
  assert.deepEqual([await field.inputValue(), await count('leave')], ['', 1]);
  await key('Escape');
  assert.equal(await count('leave'), 2);
  // With the keyboard in the search its text goes first.
  await marquee('core.rs', 'core.rs');
  await view.keyboard.type('m');
  await key('Escape');
  assert.deepEqual([await field.inputValue(), await view.locator('.file[aria-selected=true]').count()], ['', 1]);
}));

test('Esc closes what is open first, then leaves; opening again starts clean', () => on({}, async ({ view, key, count, open, names }) => {
  await view.keyboard.type('pipe');
  await key('ArrowUp', 'Escape');
  assert.equal(await count('leave'), 0);
  await key('ArrowUp', 'ArrowDown', 'Enter', 'Escape');
  assert.equal(await count('leave'), 0);
  await key('Escape'); // the text
  assert.equal(await count('leave'), 0);
  await key('Escape');
  assert.equal(await count('leave'), 1);
  await view.evaluate(() => ender.emit('leave'));
  await view.waitForTimeout(350);
  assert.equal(await count('hidden'), 1);
  assert.equal(await view.locator('.panel').isVisible(), false);
  await open();
  assert.equal(await view.locator('.filter input').inputValue(), '');
  assert.equal((await names('aside')).length > 8, true);
}));

test('the bars on top tell how VS Code is, how many files there are, and what is selected', () => on({}, async ({ view, row, text, key, state, marquee, pause }) => {
  assert.deepEqual([await text('.history .state'), await text('aside .count'), await text('nav .count')], ['VS Code', '55 files', '']);
  assert.equal(await view.locator('.panel footer:visible').count(), 0, 'no line for them at the bottom');
  // The repository has its own name on top. A very long one leaves room for the count.
  const name = view.locator('aside header strong');
  assert.deepEqual([await name.innerText(), await name.getAttribute('title')], ['beacon', 'F:\\beacon']);
  const other = 'a-very-long-name-for-a-repository-that-nobody-would-want-to-type-twice';
  await view.evaluate(name => ender.emit('state', { project: { path: 'F:\\' + name, name, open: false } }), other);
  assert.equal(await name.innerText(), other);
  assert.equal(await view.locator('aside .count').evaluate(node => node.scrollWidth <= node.clientWidth), true);
  await view.evaluate(project => ender.emit('state', { project }), state.project);
  const all = view.getByLabel('Close all tabs'), shut = view.locator('nav header .link');
  assert.deepEqual([await all.isVisible(), await shut.isVisible()], [true, false]);
  await row('README.md', 'nav').click({ modifiers: ['Control'] });
  assert.deepEqual([await all.isVisible(), await shut.isVisible()], [false, true], 'one of the two closes what is selected, or all');
  await marquee('core.rs', 'main.rs');
  assert.deepEqual([await text('aside .count'), await text('nav .count')], ['2 files selected', '']);
  // The question whether to delete has its line for itself, and all of it can be read.
  await key('Delete');
  await pause(250);
  const words = view.locator('.confirm > span').first();
  assert.equal(await words.innerText(), 'Move 2 files to the Recycle Bin?');
  assert.equal(await words.evaluate(node => node.scrollWidth <= node.clientWidth), true, 'it is not cut off');
  assert.equal(await view.locator('.undo footer strong').isVisible(), false);
  await key('Escape', 'Escape');
  assert.equal(await view.locator('.undo').isVisible(), false);
  await view.evaluate(state => ender.emit('open', { ...state, code: 'closed', tabs: [] }), state);
  assert.deepEqual([await text('.history .state'), await all.isVisible()], ['VS Code is closed', false]);
}));

test('an error is shown, and VS Code without its helper is said to be read only', () => on({ state: { code: 'cached' } }, async ({ view, row, text }) => {
  assert.match(await text('.history .state'), /read only/);
  await view.evaluate(() => { answers.close = () => { throw Error('No helper.'); }; });
  await row('main.rs', 'nav').hover();
  await row('main.rs', 'nav').locator('.shut').click();
  assert.equal(await text('.notice'), 'No helper.');
}));

test('on Linux: the trash, new projects by their path, and a preview that follows a save', () => on({ linux: true }, async ({ view, key, last, text }) => {
  await key('Shift+Tab', 'Shift+Tab', 'ArrowDown', 'Delete');
  assert.match(await text('.confirm'), / to the Trash\?/);
  await key('Escape', 'Escape');
  await key('ArrowUp');
  await view.keyboard.type('~/new app');
  await key('Enter');
  await view.waitForTimeout(300);
  assert.deepEqual((await last('room')), { folder: '~', name: 'new app' });
  assert.match(await text('.ui-create .place'), /^~\/new app$/);
  await key('Escape', 'Escape', 'Escape');
  await view.keyboard.type('pipe.rs');
  await view.waitForTimeout(300);
  assert.deepEqual((await last('preview')).path, 'src/net/pipe.rs');
  const before = await view.evaluate(() => asked.filter(([name]) => name === 'preview').length);
  await view.evaluate(() => ender.emit('files', { root: '/home/me/beacon', tree: false, paths: ['src/net/pipe.rs'] }));
  await view.waitForTimeout(300);
  assert.equal(await view.evaluate(() => asked.filter(([name]) => name === 'preview').length), before + 1);
}));

test('Shift+Tab goes on to the repository, also by the name that WebKitGTK gives it', () => on({ linux: true }, async ({ view }) => {
  const press = () => view.evaluate(() => document.activeElement.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Unidentified', code: 'Tab', shiftKey: true, bubbles: true, cancelable: true })));
  await press();
  assert.equal(await view.evaluate(() => !!document.activeElement.closest('.ui-tabs')), true);
  await press();
  assert.equal(await view.evaluate(() => !!document.activeElement.closest('.ui-repository')), true);
}));
