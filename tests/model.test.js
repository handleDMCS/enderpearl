// Run with: node --test tests/model.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const model = require('../ui/model.js');

const PATHS = ['README.md', 'src/app.js', 'src/lib/app.css', 'src/lib/util.js', 'src/file10.js', 'src/file2.js', 'empty/'];
const names = rows => rows.map(row => '  '.repeat(row.depth) + row.name);

test('the tree has folders first, numbers by value, and folders with nothing in them', () => {
  assert.deepEqual(names(model.rows(model.build(PATHS))), [
    'empty', 'src', '  lib', '    app.css', '    util.js', '  app.js', '  file2.js', '  file10.js', 'README.md',
  ]);
});

test('a search shows matches with their folders, and Enter takes the best one', () => {
  const nodes = model.build(PATHS);
  const best = query => {
    const rows = model.rows(nodes, query);
    return rows[model.best(rows, query)]?.path;
  };
  assert.deepEqual(names(model.rows(nodes, 'app')), ['src', '  lib', '    app.css', '  app.js']);
  assert.equal(best('app'), 'src/app.js');
  assert.equal(best('app.css'), 'src/lib/app.css');
  assert.equal(best('util'), 'src/lib/util.js');
  assert.equal(best('lib/'), 'src/lib/app.css');
  assert.equal(best('*.js'), 'src/app.js');
  assert.equal(best('nothing'), undefined);
});

test('what can be created', () => {
  const exists = new Set(['src', 'src/app.js']);
  const { creatable } = model;
  assert.deepEqual(creatable('src/new.js', exists), { path: 'src/new.js', directory: false });
  assert.deepEqual(creatable(' docs/api/ ', exists), { path: 'docs/api', directory: true });
  assert.deepEqual(creatable('a\\b.txt', exists), { path: 'a/b.txt', directory: false });
  assert.deepEqual(creatable('/x', exists), { path: 'x', directory: false });
  for (const bad of ['', ' ', '/', 'src', 'SRC/App.js', 'src/', '../x', 'a/../x', 'a//b', 'c:/x', 'a*', 'dot.', 'a /b']) {
    assert.equal(creatable(bad, exists), null, bad);
  }
});

test('deleting: a whole folder goes as one, but not once a file is taken out of it', () => {
  const selection = new model.Selection();
  selection.add(['src/', 'src/lib/', 'src/app.js', 'src/lib/util.js']);
  selection.add(['src/app.js', 'README.md']);
  assert.deepEqual(selection.events.map(event => [...event]), [['README.md'], ['src/', 'src/lib/', 'src/app.js', 'src/lib/util.js']]);
  assert.deepEqual(selection.targets().sort(), ['README.md', 'src']);
  selection.remove(['src/app.js']);
  assert.deepEqual(selection.targets().sort(), ['README.md', 'src/lib']);
  selection.remove(['src/lib/util.js']);
  assert.deepEqual(selection.targets(), ['README.md']);
  // All files of a folder selected one by one: the files go, the folder stays.
  selection.clear();
  selection.add(['src/lib/app.css', 'src/lib/util.js']);
  assert.deepEqual(selection.targets().sort(), ['src/lib/app.css', 'src/lib/util.js']);
});

test('a command without a label is named after its program', () => {
  const names = ['claude --resume', ' codex', '& "C:\\Program Files\\Agy\\agy.exe" -x', 'tools/run.ps1 a', ''];
  assert.deepEqual(names.map(model.program), ['claude', 'codex', 'agy', 'run', '']);
});

test('projects are found by name first, then by path', () => {
  const list = ['F:\\one\\my-app', 'F:\\app\\site', 'F:\\two\\App', 'F:\\Dự án\\x'].map(path => ({ path, name: path.split('\\').at(-1) }));
  const find = query => model.projects(list, query).map(({ project }) => project.name);
  assert.deepEqual(find('app'), ['App', 'my-app', 'site']);
  assert.deepEqual(find(' f:/two/ '), ['App']);
  assert.deepEqual(find('DỰ'), ['x']);
  assert.deepEqual(find('zz'), []);
  assert.deepEqual(model.projects(list, 'app')[1].marks, [[3, 6]]);
});

test('results of a full-text search stand under their files', () => {
  const match = (line, text) => ({ line, column: 0, end: 1, text, spans: [[0, 1]] });
  const rows = model.found([
    { path: 'src/lib/util.js', matches: [match(3, 'x = 1'), match(9, 'x()')] }, { path: 'a.txt', matches: [match(1, 'x')] },
  ]);
  assert.deepEqual(names(rows), ['src', '  lib', '    util.js', '      x = 1', '      x()', 'a.txt', '  x']);
  assert.deepEqual(rows.map(row => row.count), [undefined, undefined, 2, undefined, undefined, 1, undefined]);
  assert.equal(rows[3].path, 'src/lib/util.js');
});
