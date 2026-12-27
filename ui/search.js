// The search field, and under it what the typing has found: a flat list, the best first, for
// the keyboard. The files stand in the repository as a tree, too, for the mouse. The lines of a
// search in files are only here.
//
//   const search = ui.mount('search', host, { changed, take, follow, fold, opened, look, above, below })
//     changed()        - the text, the mode or a rule is another one: find the rows, then show() them
//     take(row, leave) - Enter or a double click (leave), Ctrl+Enter or a click (stay)
//     follow(row)      - ↑ ↓ have lit this row
//     fold(row)        - fold or unfold the matches in this file
//     opened(path)     - is this file open in VS Code?
//     look(row, mouse) - the user is on this row: the lit one, or the one under the mouse. No row: on none
//     above(tabbed), below() - ↑ on the first row, and ↓ while nothing is typed. tabbed: it was Tab, while nothing is typed
//   search.show(rows)  - the rows of the tree (model.rows or model.found), and one with `create` before them
//   search.clear()     - empty the text, in the same mode. Ctrl+Z brings it back
//   search.keys({ opening, tabs, project }) - for the list of keys (keys.js). opening: the keys that open a
//                        file; tabs, project: are there any? null when the keyboard is elsewhere
//   search.query, .mode ('paths', 'text' or 'create'), .rules, .row (the lit one), .moved (by the user)
(() => {
  const model = globalThis.Pearl.model;
  const { el, icon, button, marked, define, onEscape } = globalThis.Pearl.ui;
  const MAX = 200; // rows drawn; to see others, type more

  // The three uses of the search field.
  const MODES = {
    paths: { symbol: 'search', hint: 'Search paths', title: 'Part of a path. * stands for any text inside one folder or file name: result/*.png' },
    text: { symbol: 'text', hint: 'Search in files', title: 'Searches as VS Code does, with its own ripgrep and your search.exclude and files.exclude' },
    create: { symbol: 'plus', hint: 'New file path, or folder/', title: 'End it with / for a folder. Missing folders on the way are made too.' },
  };

  const css = `
  @scope (.ui-search) {
    .filter { display: flex; align-items: center; gap: 8px; min-height: 37px; font-size: 13px; padding: 0 5px 0 10px; border-radius: 10px;
              position: relative; background: var(--bg-active); color: var(--muted); }
    .filter:focus-within { box-shadow: inset 0 0 0 1.5px var(--accent); }
    input { flex: 1; color: var(--text); }
    kbd { flex: none; width: auto; padding: 0 5px; font: 11px var(--font-mono); color: var(--muted); }
    .tool { width: 27px; height: 27px; border-radius: 7px; }
    .tool svg { width: 15px; height: 15px; }
    .rule { font: 11.5px var(--font-mono); }
    .tool[aria-pressed=true] { color: var(--accent); background: var(--tint); }
    .completions { position: absolute; z-index: 1; top: calc(100% + 4px); left: 0; right: 0; max-height: min(430px, 100vh - 240px);
                   overflow: auto; overscroll-behavior: contain; padding: 4px; border-radius: 10px;
                   background: var(--bg-elevated); border: 1px solid var(--line); box-shadow: var(--shadow-popover);
                   animation: search-drop 160ms var(--ease-spring); }
    .choice { display: flex; align-items: center; gap: 7px; height: 28px; padding: 0 8px; border-radius: 7px;
              color: var(--text); font-size: 12.5px; cursor: pointer; }
    .choice > span:not(.tag) { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .choice .path { direction: rtl; unicode-bidi: plaintext; text-align: left; } /* cut on the left: the name matters most */
    .choice svg { width: 14px; height: 14px; color: var(--muted); }
    .choice[aria-expanded] svg:first-child { width: 10px; }
    .choice .tag { margin-left: auto; }
    .choice:is(.opened, .create) svg:last-of-type, .choice.create { color: var(--accent); }
    .choice .num { flex: none; min-width: 47px; text-align: right; font: 11px var(--font-mono); color: var(--muted); }
    .choice .code { font: 11.5px var(--font-mono); white-space: pre; }
    .choice:hover { background: var(--bg-hover); }
    .choice[aria-selected=true] { background: var(--tint); }
    .choice[aria-selected=true]:not(.line) { color: var(--accent); }
    .choice[aria-selected=true] svg { color: var(--accent); }
    .choice mark { color: var(--warning); font-weight: 600; background: none; }
    .more { padding: 6px 8px 4px; color: var(--muted); font-size: 11.5px; }
    @media (prefers-reduced-motion: reduce) { .completions { animation: none !important; } }
  }
  @keyframes search-drop { from { opacity: 0; transform: translateY(-4px) scale(.98); } }
  `;

  define('search', { css, setup(host, { changed, take, follow, fold, opened, look, above, below }) {
    const filter = el('label', 'filter');
    const field = el('input');
    field.type = 'text';
    field.spellcheck = false;
    const tab = el('kbd', '', 'Tab');
    tab.title = 'Complete the path. With several matches, pick one with ↑ ↓ and Enter. Ctrl+Z takes the completion back.';
    const rules = { case: false, word: false, regex: false };
    const rule = (name, text, title) => {
      const node = button(title, null, 'tool rule');
      node.textContent = text;
      node.setAttribute('aria-pressed', 'false');
      node.onclick = () => {
        rules[name] = !rules[name];
        node.setAttribute('aria-pressed', rules[name]);
        focus();
        change();
      };
      return node;
    };
    const ruleButtons = [rule('case', 'Aa', 'Match case'), rule('word', 'ab', 'Match whole word'), rule('regex', '.*', 'Use regular expression')];
    const textMode = button('Search in files (Ctrl+F)', 'text');
    textMode.onclick = () => turn(mode === 'text' ? 'paths' : 'text');
    const drop = el('div', 'completions');
    drop.id = 'search-list';
    drop.setAttribute('role', 'listbox');
    drop.setAttribute('aria-label', 'Matches');
    drop.hidden = true;
    for (const [name, value] of Object.entries({ role: 'combobox', 'aria-autocomplete': 'list', 'aria-controls': drop.id, 'aria-expanded': 'false' })) {
      field.setAttribute(name, value);
    }
    filter.append(icon('search'), field, tab, ...ruleButtons, textMode, drop);
    host.append(filter);

    let mode = '', tree = [];
    let list = [], at = -1; // the rows that can be taken, and the lit one
    let moved = false; // the user has chosen the lit row, so it stays lit
    // Tab lists the completions, folders too, in place of the matches.
    let choices = [], lit = 0;
    // A completion is one step for Ctrl+Z, also when it took two. `completed` is the
    // text before and after it; `pending` the text before the Tab that opened the list.
    let completed = null, pending = null, writing = false;

    const focus = () => field.focus({ preventScroll: true });

    function setMode(next) {
      if (mode === next) return;
      mode = next;
      closeMenu();
      filter.firstChild.replaceWith(icon(MODES[mode].symbol));
      field.placeholder = MODES[mode].hint;
      field.title = MODES[mode].title;
      field.setAttribute('aria-label', MODES[mode].hint);
      textMode.setAttribute('aria-pressed', mode === 'text');
      for (const node of ruleButtons) node.hidden = mode !== 'text';
    }
    function change() {
      moved = false;
      drop.scrollTop = 0;
      changed();
    }
    function turn(next) {
      setMode(next);
      change();
      focus();
      if (next === 'text') field.select();
    }

    // ------------------------------------------------------------- the list

    // A search in files starts on the first line that it has found, not on the file.
    const first = () => (list[0]?.folds && list[1]?.match ? 1 : list.length ? 0 : -1);
    function find({ path, line }) {
      const same = list.findIndex(row => row.path === path && row.line === line);
      return same >= 0 ? same : list.findIndex(row => row.path === path); // its line was folded away
    }
    function show(rows) {
      const was = moved && list[at], query = field.value;
      tree = rows;
      list = !query.trim() ? [] : mode === 'text' ? rows.filter(row => !row.directory)
        : [...rows.filter(row => row.create), ...model.ranked(rows, query)];
      at = was ? find(was) : -1;
      moved = at >= 0;
      if (!moved) at = first();
      tab.hidden = mode === 'text' || !query.trim();
      draw();
    }

    function path(text, marks) {
      const node = el('span', 'path');
      return marked(node, text, marks);
    }
    function line(item) {
      const node = el('div', 'choice');
      if (typeof item === 'string') {
        node.title = item;
        node.append(icon(item.endsWith('/') ? 'folder' : 'file'), path(item, model.spans(item, field.value)));
      } else if (item.create) {
        node.classList.add('create');
        node.append(icon(item.directory ? 'folderPlus' : 'plus'), path(item.name));
      } else if (item.match) {
        node.classList.add('line');
        node.title = item.path + ':' + item.line;
        node.append(el('span', 'num', String(item.line)), marked(el('span', 'code'), item.name, item.marks));
      } else {
        node.title = item.path;
        node.classList.toggle('opened', opened(item.path));
        if (item.folds) {
          node.setAttribute('aria-expanded', item.open);
          node.append(icon(item.open ? 'down' : 'right'));
        }
        node.append(icon('file'), path(item.path, item.folds ? [] : model.spans(item.path, field.value)));
        if (item.count) node.append(el('span', 'tag', String(item.count)));
      }
      return node;
    }
    // A completion is only a path, which ends with "/" for a folder.
    function shownAt(i) {
      if (!choices.length) return list[i];
      const directory = choices[i]?.endsWith('/');
      return choices[i] && { path: directory ? choices[i].slice(0, -1) : choices[i], directory };
    }
    // It is there while the cursor is in the field: elsewhere it would cover the open tabs.
    function draw(scroll) {
      const items = choices.length ? choices : list;
      if (document.activeElement === field) look(shownAt(choices.length ? lit : at));
      const on = document.activeElement === field && items.length > 0;
      const current = choices.length ? lit : at;
      drop.hidden = !on;
      field.setAttribute('aria-expanded', on);
      if (!on) {
        drop.replaceChildren();
        return field.removeAttribute('aria-activedescendant');
      }
      const lines = items.slice(0, MAX).map(line);
      lines.forEach((node, i) => {
        node.id = 'search-row-' + i;
        node.setAttribute('role', 'option');
        node.setAttribute('aria-selected', i === current);
      });
      if (items.length > MAX) lines.push(el('div', 'more', '+' + (items.length - MAX).toLocaleString() + ' more: type to narrow'));
      drop.replaceChildren(...lines);
      field.setAttribute('aria-activedescendant', 'search-row-' + current);
      if (scroll) lines[current]?.scrollIntoView({ block: 'nearest' });
    }

    function light(i) {
      at = i;
      moved = true;
      draw(true);
      follow(list[at]);
    }
    // False when there is no row above.
    function step(by) {
      const next = at + by;
      if (next < 0) return false;
      if (next < Math.min(list.length, MAX)) light(next);
      return true;
    }
    // ← and → on the lit file, as in the tree. False: they move the cursor in the text.
    function turnFile(right) {
      const row = list[at];
      if (!row?.folds && !row?.match) return false;
      if (row.match) {
        if (right) return false;
        light(list.findLastIndex((other, i) => i < at && other.folds));
      } else if (row.open !== right) fold(row);
      else if (right) step(1);
      return true;
    }
    drop.onmousedown = e => e.preventDefault(); // the cursor stays in the field
    drop.onpointermove = e => {
      if (e.movementX || e.movementY) look(shownAt([...drop.children].indexOf(e.target.closest('.choice'))), true);
    };
    drop.onpointerleave = () => look(null, true);
    drop.onclick = e => {
      e.preventDefault();
      const node = e.target.closest('.choice');
      const i = [...drop.children].indexOf(node);
      if (!node) return;
      if (choices.length) return takeChoice(choices[i]);
      const row = list[i];
      if (row.folds && e.clientX < node.querySelector('svg + svg').getBoundingClientRect().left) return fold(row);
      light(i);
      take(row, e.detail > 1);
    };

    // --------------------------------------------------------- completions

    function closeMenu() {
      pending = null;
      choices = [];
      draw();
    }
    // The text goes in as an edit of the field's own undo history. Assigning
    // .value would empty that history, and with it the typing before the Tab.
    function write(text) {
      if (field.value === text) return;
      writing = true;
      try {
        if (document.activeElement === field) {
          field.select();
          document.execCommand('insertText', false, text);
        }
        if (field.value !== text) field.value = text;
      } finally { writing = false; }
      field.setSelectionRange(text.length, text.length);
    }
    const completions = () => model.completions(tree.filter(row => !row.create), field.value);
    function takeChoice(choice) {
      const before = pending ?? field.value;
      closeMenu();
      write(choice);
      completed = before === choice ? null : { before, after: choice };
      change();
    }
    function complete() {
      const before = field.value;
      const all = completions();
      if (all.length < 2) return all[0] && takeChoice(all[0]);
      const start = model.shared(all, before);
      if (start) {
        write(start);
        completed = { before, after: start };
        change();
      }
      choices = all;
      lit = 0;
      pending = before;
      draw(true);
    }
    function undoCompletion() {
      const { before } = completed;
      completed = null;
      closeMenu();
      writing = true;
      try {
        // Back through the field's history: at most the choice, then the shared start.
        for (let step = 0; step < 2 && field.value !== before; step++) {
          const was = field.value;
          if (!document.execCommand('undo') || field.value === was) break;
        }
        if (field.value !== before) field.value = before;
      } finally { writing = false; }
      change();
    }

    // ------------------------------------------------------------ the field

    field.oninput = () => {
      if (writing) return;
      completed = pending = null;
      const listed = choices.length > 0;
      change();
      if (!listed) return;
      choices = completions(); // an open list of completions follows the typing
      lit = 0;
      if (choices.length < 2) closeMenu();
      else draw(true);
    };
    field.onfocus = () => draw(true);
    field.onblur = () => {
      closeMenu();
      completed = null;
    };
    field.onkeydown = e => {
      if (e.isComposing) return;
      if (completed && field.value === completed.after && e.key.toLowerCase() === 'z' && e.ctrlKey && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        return undoCompletion();
      }
      if (e.altKey || e.metaKey || (e.ctrlKey && e.key !== 'Enter')) return;
      const menu = choices.length > 0, tabbed = e.key === 'Tab' && !e.shiftKey;
      if (menu && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        const n = Math.min(choices.length, MAX);
        lit = (lit + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
        draw(true);
      } else if (menu && (e.key === 'Enter' || tabbed)) takeChoice(choices[lit]);
      else if (e.key === 'ArrowDown') {
        if (field.value.trim()) step(1);
        else if (!e.repeat) below();
      } else if (e.key === 'ArrowUp') step(-1) || e.repeat || above(); // a key that is held down stops at the first row
      else if (e.key === 'Enter') {
        if (!e.repeat && list[at]) take(list[at], !e.ctrlKey);
      } else if (moved && !e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && turnFile(e.key === 'ArrowRight')) ;
      else if (tabbed && !field.value.trim()) e.repeat || above(true);
      else if (tabbed && mode !== 'text' && completions().length) complete();
      else return;
      e.preventDefault();
      e.stopPropagation();
    };

    onEscape(host, () => (choices.length ? 'close completions' : mode === 'create' ? 'cancel new file' : ''), () => {
      if (choices.length) return closeMenu();
      reset();
      change();
    });

    // What the keys do here now, or null when the keyboard is elsewhere (keys.js).
    function keys({ opening, tabs, project }) {
      if (document.activeElement !== field) return null;
      if (choices.length) return [['Enter Tab', 'use completion'], ['↑ ↓', 'navigate']];
      const turning = project && (mode === 'text' ? ['Ctrl+P', 'search paths'] : ['Ctrl+F', 'search in files']);
      if (!field.value.trim()) {
        return [['Tab', 'recent projects'], tabs && ['↓', 'open tabs'], turning, project && mode !== 'create' && ['Ctrl+N', 'new file or folder']];
      }
      const row = list[at];
      return [
        ...(!row ? [] : row.create ? creating(row, opening) : opening),
        list.length > 1 && ['↑ ↓', 'navigate'],
        moved && (row?.folds || row?.match) && ['← →', 'collapse / expand'],
        mode !== 'text' && completions().length > 0 && ['Tab', 'complete path'],
        turning,
      ];
    }
    // For a row that makes a file: the words of those that open one.
    const creating = (row, opening) => (row.directory ? [['Enter', 'create folder']]
      : opening.length > 1 ? [['Enter', 'create & open'], ['Ctrl+Enter', 'create & stay']] : [['Enter', 'create & open']]);

    // Without telling the owner, who calls it to begin something else.
    function reset() {
      setMode('paths');
      write('');
      closeMenu();
      moved = false;
    }

    setMode('paths');
    return {
      show, turn, focus, reset, rules, field, keys, creating,
      get query() { return field.value; },
      get mode() { return mode; },
      get row() { return list[at]; },
      get moved() { return moved; },
      create(folder) {
        setMode('create');
        focus();
        write(folder);
        change();
      },
      clear() {
        write('');
        change();
      },
      type(text) {
        focus();
        field.setRangeText(text, field.value.length, field.value.length, 'end');
        field.oninput();
      },
    };
  } });
})();
