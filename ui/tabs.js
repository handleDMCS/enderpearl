// The files open in VS Code, as a small tree: just these files and their folders. A tab that shows no
// file, such as the Welcome page, is in no folder. What is selected here is closed, so the selection is red.
//
//   const rail = ui.mount('tabs', host, { call, notify, look, claim, above })
//     look(target, mouse) - what the user is on, for the preview (preview.js)
//     claim() - something is selected here now, so nothing may be elsewhere
//     above() - ↑ on the first row
//   rail.update(state)
//   rail.keys()       - for the list of keys (keys.js), or null
//   rail.selected, rail.clear() - is anything selected? Select nothing
//   rail.focus(first) - the cursor on the first row, or else where it was, or on the current tab
(() => {
  const model = globalThis.Pearl.model;
  const { el, icon, button, define, mount } = globalThis.Pearl.ui;
  const ELSEWHERE = '…'; // the folder for files that are not of this project

  const css = `
  @scope (.ui-tabs) {
    :scope { display: flex; flex-direction: column; min-height: 0; --gap: 18px; --pick: var(--close); padding: 8px 18px 0 0; }
    :scope > :not(.files) { margin-left: var(--gap); }
    :scope > .files { padding-left: var(--gap); }
    :scope > header { margin: 0 4px 4px calc(var(--gap) + 6px); font-size: 13px; }
    :scope > header > svg { color: var(--muted); }
    :scope > header strong { flex: none; }
    :scope > header .tool { margin-left: auto; }
    :scope > header .link { flex: none; margin: 0; padding-right: 0; color: var(--close); }
  }
  `;

  define('tabs', { css, setup(rail, { call, notify, look, claim, above }) {
    const top = el('header');
    const badge = el('span', 'tag');
    const all = button('Close all tabs', 'close');
    const view = el('div', 'files');
    const count = el('span', 'count');
    const shut = button('Close these tabs (Enter, Tab or Del)', null, 'link');
    shut.textContent = 'Close';
    top.append(icon('copy'), el('strong', '', 'Open tabs'), badge, count, shut, all);
    rail.append(top, view);

    let state = { tabs: [], code: 'closed' }, byPath = new Map();
    let folded = new Set(), undone = []; // undone: files closed here, the latest last

    const tree = mount('tree', view, {
      label: 'Open tabs',
      inside(row) {
        return row.directory ? [...byPath.keys()].filter(path => path.startsWith(row.path + '/')) : [row.path];
      },
      decorate(row, line) {
        const tab = byPath.get(row.path);
        if (!tab) return;
        line.classList.add('opened');
        line.classList.toggle('current', tab.active);
        tree.shut(line, tab.label, tab.dirty);
      },
      activate: (row, leave) => run('focus', { tab: byPath.get(row.path).id, leave }),
      fold(row) {
        if (!folded.delete(row.path)) folded.add(row.path);
        refresh();
      },
      close: row => closeTabs([row.path]),
      changed: summary, claim, above,
      look: (row, mouse) => look(target(row), mouse),
    });

    function target(row) {
      if (!row || row.path === ELSEWHERE) return null;
      if (row.directory) return { folder: state.project.path + '\\' + row.path.replaceAll('/', '\\') };
      const { path, file, label, dirty } = byPath.get(row.path);
      return path || file ? { file: path || file, dirty } : { nothing: 'This tab shows no file.', name: label };
    }

    async function run(name, args) {
      notify('');
      try { await call(name, args); return true; } catch (error) { notify(error.message); }
    }
    async function closeTabs(paths) {
      const going = paths.map(path => byPath.get(path)).filter(Boolean);
      if (!going.length || !(await run('close', { tabs: going.map(tab => tab.id) }))) return;
      const files = going.map(tab => tab.file).filter(Boolean);
      if (files.length) undone.push(files);
      return true;
    }
    async function closeSelected() {
      const { selection, row } = tree;
      if (!selection.paths.size) return closeTabs(row && !row.directory ? [row.path] : []);
      const closing = [...selection.paths];
      if (!(await closeTabs(closing))) return;
      selection.remove(closing); // keep any new selection made while VS Code answered
      tree.changed();
    }
    shut.onclick = closeSelected;
    all.onclick = () => closeTabs([...byPath.keys()]);

    function refresh() {
      const open = path => !folded.has(path);
      const all = [...byPath], others = all.filter(([, tab]) => !tab.inside && tab.file);
      const rows = model.rows(model.build(all.filter(([, tab]) => tab.inside).map(([path]) => path)), '', open);
      for (const [path, tab] of all) if (!tab.inside && !tab.file) rows.push({ name: tab.label, path, title: tab.label, depth: 0, directory: false, icon: 'page' });
      if (others.length) {
        rows.push({ name: 'Elsewhere', path: ELSEWHERE, title: 'Not files of this project', depth: 0, directory: true, open: open(ELSEWHERE) });
        if (open(ELSEWHERE)) for (const [path, tab] of others) rows.push({ name: tab.label, path, title: tab.file, depth: 1, directory: false });
      }
      tree.show(rows, { keep: true, text: state.project ? 'No open tabs.' : 'Pick a project from the menu above (↑).' });
      summary();
    }
    // On top: how many there are, and what is selected. The button for these takes the place of the one for all.
    function summary() {
      const picked = [...tree.picked], n = picked.length;
      badge.textContent = byPath.size;
      badge.hidden = !byPath.size;
      all.hidden = !byPath.size || n > 0;
      shut.hidden = !n;
      count.textContent = count.title = !n ? '' : n + ' selected' + (state.code !== 'live' ? ' · not connected'
        : picked.some(path => byPath.get(path)?.dirty) ? ' · VS Code asks to save' : '');
    }

    rail.onkeydown = e => {
      if (e.isComposing || e.altKey || e.metaKey) return;
      const inTree = view.contains(e.target);
      // With a selection, Enter and Tab close it. Without one they do what they always do.
      if (inTree && tree.selection.paths.size && (e.key === 'Enter' || (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey))) {
        if (!e.repeat) closeSelected();
      } else if (inTree && e.key === 'Enter') {
        if (!e.repeat && tree.row) tree.take(!e.ctrlKey);
      } else if (e.key === 'Delete') closeSelected();
      else if (e.key.toLowerCase() === 'z' && e.ctrlKey && !e.shiftKey) {
        // Back comes the selection made last, or else the tabs closed last.
        if (!tree.undo() && undone.length) run('open', { files: undone.pop().map(path => ({ path })) });
      } else return;
      e.preventDefault();
      e.stopPropagation();
    };

    // What the keys do here now, or null when the keyboard is elsewhere (keys.js).
    function keys() {
      if (document.activeElement !== view) return null;
      const live = state.code === 'live', n = tree.picked.size, { row } = tree;
      if (n) {
        return [
          live && ['Enter Tab', n === 1 ? 'close tab' : 'close ' + n + ' tabs'],
          ...(tree.drawing ? [] : [['Ctrl+Z', 'undo selection'], ['Shift+↑ ↓', 'select more']]),
        ];
      }
      const tab = row && byPath.get(row.path);
      return [
        !row && byPath.size > 0 && ['↑ ↓', 'focus tab'],
        row?.directory && ['Enter', row.open ? 'collapse' : 'expand'],
        ...(!tab ? [] : live ? [['Enter', 'switch to tab'], ['Ctrl+Enter', 'show & stay']] : [tab.file && ['Enter', 'open in VS Code']]),
        row && ['Space', row.directory ? 'select folder' : 'select tab'],
        tab && live && ['Del', 'close tab'],
        undone.length > 0 && ['Ctrl+Z', 'reopen closed tab'],
      ];
    }

    return {
      keys,
      get selected() { return tree.selection.paths.size > 0; },
      open(next) {
        tree.selection.clear();
        folded = new Set();
        undone = [];
        this.update(next);
      },
      update(next) {
        state = next;
        // An earlier tab can disappear while this one is selected.
        byPath = new Map(next.tabs.map(tab => [tab.inside ? tab.path : ELSEWHERE + (tab.file ? '/' : '') + encodeURIComponent(tab.id), tab]));
        tree.selection.retain(new Set(byPath.keys()));
        refresh();
      },
      clear: tree.clear,
      focus(first) {
        view.focus({ preventScroll: true });
        if (first) tree.move(0);
        else if (tree.cursor < 0) tree.move(Math.max(0, tree.find(row => byPath.get(row.path)?.active)));
      },
    };
  } });
})();
