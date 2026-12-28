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
  const ranked = query => model.ranked(model.rows(nodes, query), query).map(row => row.path);
  const best = query => ranked(query)[0];
  assert.deepEqual(names(model.rows(nodes, 'app')), ['src', '  lib', '    app.css', '  app.js']);
  assert.equal(best('app'), 'src/app.js');
  assert.equal(best('app.css'), 'src/lib/app.css');
  assert.equal(best('util'), 'src/lib/util.js');
  assert.equal(best('lib/'), 'src/lib/app.css');
  assert.equal(best('*.js'), 'src/app.js');
  assert.equal(best('nothing'), undefined);
  assert.deepEqual(ranked('app'), ['src/app.js', 'src/lib/app.css']);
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

test('a new project is named by the search, beside the others or by its full path', () => {
  const { inWsl, parent, proposed } = model;
  assert.deepEqual(['F:\\a', 'F:\\a\\b\\', 'F:\\', '\\\\server\\share\\home\\me', '\\\\server\\share\\x', ''].map(parent),
    ['F:\\', 'F:\\a', 'F:\\', '\\\\server\\share\\home', '\\\\server\\share', '']);
  assert.deepEqual(['\\\\wsl.localhost\\Ubuntu\\x', '\\\\WSL$\\Debian\\x', '\\\\server\\share', 'F:\\wsl'].map(inWsl), [true, true, false, false]);
  assert.deepEqual(proposed(' my app ', 'F:\\'), { folder: 'F:\\', name: 'my app' });
  assert.deepEqual(proposed('d:/work/new/app/', 'F:\\'), { folder: 'd:\\work\\new', name: 'app' });
  assert.deepEqual(proposed('D:\\app', 'F:\\'), { folder: 'D:\\', name: 'app' });
  for (const bad of ['', '  ', 'a/b', 'D:', 'D:\\', 'a*', 'end.', '..', 'x:y']) assert.equal(proposed(bad, 'F:\\'), null, bad);
});

test('on Linux a path begins with a slash or the folder of the user', () => {
  const { join, parent, pathKey, proposed, projects } = model;
  assert.deepEqual(['/home/me/a', '/home/me/a/', '/home', '/', '~/a/b', '~/a', '~'].map(parent), ['/home/me', '/home/me', '/', '/', '~/a', '~', '~']);
  assert.deepEqual([join('/home/me/', 'a/b'), join('/', 'a'), join('~', 'a'), join('F:\\', 'a/b'), join('F:\\x', 'a')], ['/home/me/a/b', '/a', '~/a', 'F:\\a\\b', 'F:\\x\\a']);
  assert.equal(pathKey('/home/me/A/'), '/home/me/A');
  assert.equal(pathKey('f:/A/'), 'f:\\a');
  assert.deepEqual(proposed(' my app ', '/home/me/dev'), { folder: '/home/me/dev', name: 'my app' });
  assert.deepEqual(proposed('/srv//new/app/', '/home/me'), { folder: '/srv/new', name: 'app' });
  assert.deepEqual(proposed('~/app', '/home/me/dev'), { folder: '~', name: 'app' });
  assert.deepEqual(proposed('/app', '/home/me/dev'), { folder: '/', name: 'app' });
  for (const bad of ['/', '~/', '/a/b*', 'a/b']) assert.equal(proposed(bad, '/home/me'), null, bad);
  const list = ['/home/me/dev/berth', '/srv/dev/x'].map(path => ({ path, name: path.split('/').at(-1) }));
  assert.deepEqual(projects(list, 'me/dev').map(({ project }) => project.name), ['berth']);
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
  const folded = model.found([{ path: 'a.txt', matches: [match(4, 'x')] }, { path: 'b.txt', matches: [match(1, 'x')] }], file => file.path === 'a.txt');
  assert.deepEqual(names(folded), ['a.txt', 'b.txt', '  x']);
  assert.deepEqual([folded[0].open, folded[0].first.line, folded[1].open], [false, 4, true]);
});

test('a README becomes blocks: without badges, comments and links, and cut after some', () => {
  const plain = parts => parts.map(({ text, style }) => (style ? style + ':' + text : text)).join('|');
  const read = (text, most) => model.readme(text, most).blocks.map(({ type, parts, text, rows, depth, mark }) =>
    [type, parts ? plain(parts) : text ?? rows.map(cells => cells.map(plain).join(' / ')).join('; '), ...(type === 'li' ? [depth, mark] : [])]);
  assert.deepEqual(read('---\ntitle: x\n---\n<!-- a\nb -->\n[![ci](a.svg)](b) ![x][y]\n\n<h1 align="center">The <b>App</b></h1>\n\nSome *small* text\nin \`Vec<u8>\` and **bold \`code\`**, see [the docs](https://x/y_z).\n'), [
    ['h1', 'The App'], ['p', 'Some |em:small| text in |code:Vec<u8>| and |strong:bold |code:code|, see the docs.'],
  ]);
  assert.deepEqual(read('Title\n=====\nText\n\n## Use it ##\n1. one\n   goes on\n2. two\n  - [x] done\n\nAfter\n***\n> [!NOTE]\n> mind\n> this\n\n[y]: https://x'), [
    ['h1', 'Title'], ['p', 'Text'], ['h2', 'Use it'], ['li', 'one goes on', 0, '1.'], ['li', 'two', 0, '2.'], ['li', 'done', 1, '☑'], ['p', 'After'], ['quote', 'mind this'],
  ]);
  assert.deepEqual(read('Run:\n\n    cargo test\n\n    cargo run\n\n\`\`\`sh\n# not a title\n\`\`\`\n\n| a | b |\n|---|:-:|\n| \`x\` | snake_case_name |\n'), [
    ['p', 'Run:'], ['code', 'cargo test\n\ncargo run'], ['code', '# not a title'], ['table', 'a / b; code:x / snake_case_name'],
  ]);
  assert.deepEqual(read('- one\n\n    more of it\n- two'), [['li', 'one', 0, '•'], ['p', 'more of it'], ['li', 'two', 0, '•']]);
  const long = model.readme(Array.from({ length: 99 }, (_, i) => 'Part ' + i).join('\n\n'), 10);
  assert.deepEqual([long.blocks.length, long.more], [10, true]);
  assert.deepEqual(model.readme('![only a picture](x.png)'), { blocks: [], more: false });
});

test('a match is found again in its whole line', () => {
  assert.deepEqual(model.place({ column: 8, spans: [[4, 5], [9, 12]] }, 14), [[8, 9], [13, 14]]);
  assert.deepEqual(model.place({ column: 500, spans: [[4, 5]] }, 400), []);
});
