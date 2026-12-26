// The files open in VS Code, as a small tree: just these files and their folders.
//
//   const rail = ui.mount('tabs', host, { call, notify })
//   rail.update(state)
(() => {
  const model = globalThis.AIS.model;
  const { el, icon, button, define, mount } = globalThis.AIS.ui;
  const ELSEWHERE = '…'; // the folder for tabs that show no file of this project

  const css = `
  @scope (.ui-tabs) {
    :scope { display: flex; flex-direction: column; min-height: 0; --gap: 14px; padding: 27px 8px 0 0; }
    :scope > :not(.files) { margin-left: var(--gap); }
    :scope > .files { padding-left: var(--gap); }
    :scope > header { margin: 0 4px 12px calc(var(--gap) + 6px); }
    :scope > header > svg { color: var(--muted); }
    :scope > header strong { flex: none; }
    :scope > header .tool { margin-left: auto; }
    footer > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    footer { min-height: 57px; padding: 0 0 11px 6px; } /* level with the one in the card */
    .state { display: flex; align-items: center; gap: 8px; flex: 1; }
    .state i { width: 8px; height: 8px; border-radius: 50%; flex: none; background: var(--ais-text-disabled);
               transition: background-color 200ms var(--ais-ease); }
    .state[data-code=live] i { background: var(--ais-success); }
    .state[data-code=cached] i { background: var(--ais-warning); }
  }
  `;
  const STATES = {
    live: ['VS Code', 'Connected: tabs open, close and update as they do in VS Code.'],
    cached: ['VS Code (read only)', "The helper inside VS Code does not answer, so this list comes from VS Code's cache. Tabs can be opened but not closed. The tray icon's menu can install the helper again."],
    closed: ['VS Code is closed', 'These are the tabs it will open with.'],
  };

  define('tabs', { css, setup(rail, { call, notify }) {
    const top = el('header');
    const badge = el('span', 'tag');
    const all = button('Close all tabs', 'close');
    top.append(icon('copy'), el('strong', '', 'Open tabs'), badge, all);
    const view = el('div', 'files');
    const foot = el('footer');
    const status = el('span', 'state');
    const label = el('span');
    status.append(el('i'), label);
    const count = el('span');
    const shut = button('Close these tabs (Del)', null, 'link');
    shut.textContent = 'Close';
    const hint = el('span');
    hint.append(el('kbd', '', '⇧'), ' ', el('kbd', '', '⇥'));
    hint.title = 'Shift+Tab goes between the open tabs and the search';
    foot.append(status, count, shut, hint);
    rail.append(top, view, foot);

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
      changed: summary,
    });

    async function run(name, args) {
      notify('');
      try { await call(name, args); return true; } catch (error) { notify(error.message); }
    }
    async function closeTabs(paths) {
      const going = paths.map(path => byPath.get(path)).filter(Boolean);
      if (!going.length || !(await run('close', { tabs: going.map(tab => tab.id) }))) return;
      const files = going.map(tab => tab.file).filter(Boolean);
      if (files.length) undone.push(files);
    }
    function closeSelected() {
      const paths = [...tree.selection.paths];
      const row = tree.row;
      closeTabs(paths.length ? paths : row && !row.directory ? [row.path] : []);
    }
    shut.onclick = closeSelected;
    all.onclick = () => closeTabs([...byPath.keys()]);

    function refresh() {
      const open = path => !folded.has(path);
      const rows = model.rows(model.build([...byPath.keys()].filter(path => !path.startsWith(ELSEWHERE + '/'))), '', open);
      const others = [...byPath].filter(([path]) => path.startsWith(ELSEWHERE + '/'));
      if (others.length) {
        rows.push({ name: 'Elsewhere', path: ELSEWHERE, title: 'Not files of this project', depth: 0, directory: true, open: open(ELSEWHERE) });
        if (open(ELSEWHERE)) for (const [path, tab] of others) rows.push({ name: tab.label, path, title: tab.file || tab.label, depth: 1, directory: false });
      }
      tree.show(rows, { keep: true, text: 'No open tabs.' });
      summary();
    }
    function summary() {
      const n = tree.selection.paths.size;
      badge.textContent = byPath.size;
      badge.hidden = all.hidden = !byPath.size;
      status.hidden = hint.hidden = n > 0;
      count.hidden = shut.hidden = !n;
      count.textContent = n + (n === 1 ? ' tab' : ' tabs') + ' selected';
      const [text, title] = STATES[state.code];
      label.textContent = text;
      status.title = title;
      status.dataset.code = state.code;
    }

    rail.onkeydown = e => {
      if (e.isComposing || e.altKey || e.metaKey) return;
      if (e.key === 'Enter' && view.contains(e.target)) {
        if (!e.repeat && tree.row) tree.take(!e.ctrlKey);
      } else if (e.key === 'Delete') closeSelected();
      else if (e.key.toLowerCase() === 'z' && e.ctrlKey && !e.shiftKey) {
        // Back comes the selection made last, or else the tabs closed last.
        if (!tree.undo() && undone.length) run('open', { files: undone.pop().map(path => ({ path })) });
      } else return;
      e.preventDefault();
      e.stopPropagation();
    };

    return {
      open(next) {
        tree.selection.clear();
        folded = new Set();
        undone = [];
        this.update(next);
      },
      update(next) {
        state = next;
        let n = 0;
        byPath = new Map(next.tabs.map(tab => [tab.inside ? tab.path : ELSEWHERE + '/' + n++, tab]));
        tree.selection.retain(new Set(byPath.keys()));
        refresh();
      },
      focus() {
        view.focus({ preventScroll: true });
        if (tree.cursor < 0) tree.move(Math.max(0, tree.find(row => byPath.get(row.path)?.active)));
      },
    };
  } });
})();
