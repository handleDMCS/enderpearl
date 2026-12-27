// The panel of the repository, under its name: the files of the project as a tree, all of them or those that the search
// has found. The lines that a search in files has found are in the list of search.js only. What is
// selected here is opened: it joins the open tabs.
//
//   const panel = ui.mount('repository', host, { call, notify, sure, field, look, claim, above, below })
//     call(name, args)  - a command to the program (src/main.rs)
//     notify(message)   - show an error ('' clears it)
//     sure(question)    - ask before something large; resolves to true or false
//     field             - the element for the search (search.js), which stands outside of this panel
//     look(target, mouse) - what the user is on, for the preview (preview.js)
//     claim()           - something is selected here now, so nothing may be elsewhere
//     above(tabbed), below() - ↑ or Tab, and ↓, out of the search
//   panel.keys(), panel.searchKeys() - what the keys do here, and in the search, or null (keys.js)
//   panel.selected, panel.clear()    - is anything selected? Select nothing
(() => {
  const model = globalThis.Pearl.model;
  const { el, icon, button, define, mount } = globalThis.Pearl.ui;
  const TOOLTIP_LINES = 40;
  const MANY = 20; // files opened at once without asking
  const MANY_HITS = 10; // a file with more matches than this starts folded, or it would push out the others

  const css = `
  @scope (.ui-repository) {
    /* The tree reaches back to the card's edge, so a rectangle can start right beside it. */
    :scope { display: flex; flex-direction: column; min-height: 0; --gap: 18px; padding: 12px 10px 0 0; }
    :scope > :not(.files) { margin-left: var(--gap); }
    :scope > .files { padding-left: var(--gap); }
    :scope > header { margin: 0 0 8px var(--gap); }
    :scope > header > svg { color: var(--muted); }
    :scope > header strong { flex: none; max-width: 50%; white-space: nowrap; } /* a long name leaves room for the count */
    .undo { display: flex; flex-direction: column; max-height: 32%; font-size: 12px; }
    .undo footer { min-height: 36px; flex: none; }
    .undo strong { flex: 1; padding-left: 6px; font-weight: 600; color: var(--text); }
    .undo .link { margin-left: 0; }
    .undo footer:has(.confirm:not([hidden])) > :not(.ui-discard) { display: none; } /* the question has the line for itself */
    .undo .ui-discard:has(.confirm:not([hidden])) { flex: 1; justify-content: end; }
    .undo-list { overflow: auto; overscroll-behavior: contain; margin-bottom: 8px; }
    .undo-event { width: 100%; padding: 6px; gap: 9px; text-align: left; }
    .undo-event .tag { align-self: start; margin-top: 1px; }
    .parents { flex: 1; }
    .parent { display: flex; align-items: baseline; gap: 6px; }
    .path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; direction: rtl; unicode-bidi: plaintext; }
    .amount { color: var(--muted); margin-left: auto; white-space: nowrap; }
  }
  `;

  const files = n => n.toLocaleString() + (n === 1 ? ' file' : ' files');
  const plural = (n, one, many = one + 's') => n.toLocaleString() + ' ' + (n === 1 ? one : many);

  define('repository', { css, setup(panel, { call, notify, sure, field, look, claim, above, below }) {
    const top = el('header');
    const plus = button('New file or folder (Ctrl+N)', 'plus');
    const reload = button('Reload repository', 'reload');
    const count = el('span', 'count');
    const name = el('strong');
    top.append(icon('branch'), name, count, plus, reload);

    const view = el('div', 'files');
    const foot = el('footer');
    const open = button('Open in VS Code (Enter: and go there, Tab: and stay here)', null, 'link');
    open.textContent = 'Open';
    const bin = el('span');
    const clear = button('Clear selection (Esc)', null, 'link');
    clear.textContent = 'Clear';
    const undo = el('div', 'undo');
    const undoTitle = el('strong', '', 'Selections');
    undoTitle.title = 'Click to show in the tree, Ctrl+click to undo. Ctrl+Z undoes the latest selection.';
    const events = el('div', 'undo-list');
    foot.append(undoTitle, open, bin, clear);
    undo.append(foot, events);
    panel.append(top, view, undo);

    let state = { project: null, tabs: [] };
    let root = '', stamp = '', known = new Set(), exists = new Set(), nodes = [], total = 0;
    let contents = new Map(); // folder -> its files, those of its subfolders too
    let loading = false, revision = 0;
    // A folder is open when the user opened it, or when a tab in VS Code shows
    // a file of it and the user has not closed it. Search changes neither.
    let expanded = new Set(), folded = new Set(), attached = new Set(), tabs = new Map();
    let rows = [], hits = [], searching = 0, busy = false, limited = false, timer = 0;
    let stale = false; // the results shown are those of the text before the last change
    const flipped = new Set(); // files whose matches the user has folded or unfolded

    const shown = row => rows.filter(r => !r.directory && r.path.startsWith(row.path + '/')).map(r => r.path);
    // A folder brings everything in it. In a search, one that is only there to hold
    // the matches brings just those: the rest is out of sight.
    function inside(row) {
      if (row.create) return [];
      if (!row.directory) return [row.path];
      if (row.fixed && (search.mode === 'text' || !row.hit)) return shown(row);
      return [row.path + '/', ...(contents.get(row.path) || [])];
    }

    // A file of a search in files is seen where it opens: at its first match.
    function target(row) {
      if (!row || row.create) return null;
      if (row.directory) return { folder: state.project.path + '\\' + row.path.replaceAll('/', '\\') };
      const { line, column, spans } = (row.match ? row : row.first) || {};
      return { file: row.path, place: line && { line, column, spans }, dirty: !!tabs.get(row.path)?.dirty };
    }
    const lookAt = (row, mouse) => look(target(row), mouse);

    const tree = mount('tree', view, {
      label: 'Repository paths', inside, activate, fold, look: lookAt,
      decorate(row, line) {
        const tab = !row.directory && tabs.get(row.path);
        if (!tab) return;
        line.classList.add('opened');
        line.classList.toggle('current', tab.active);
        tree.shut(line, row.name, tab.dirty);
      },
      close: row => { if (tabs.has(row.path)) run('close', { tabs: [tabs.get(row.path).id] }); },
      changed: drawing => (drawing ? tell() : summary()), claim,
    });
    const selection = tree.selection;
    const lit = () => rows.findIndex(row => !row.directory && row.path === search.row?.path);
    const follow = () => tree.move(lit()); // the tree shows where the lit match is
    const search = mount('search', field, {
      changed: () => refresh(), take: activate, follow, fold, opened: path => tabs.has(path), look: lookAt, above, below,
    });
    field.addEventListener('focusin', () => view.classList.add('led'));
    field.addEventListener('focusout', () => view.classList.remove('led'));
    const discard = mount('discard', bin, { label: 'Move to the Recycle Bin (Del)', question, run: remove, rest: () => view.focus({ preventScroll: true }) });

    // A file of a search in files opens at its first match.
    function activate(row, leave) {
      if (row.create) return create(row, leave);
      const place = row.match ? row : row.first;
      run('open', { files: [{ path: row.path, ...(place && { line: place.line, column: place.column, end: place.end }) }], leave });
    }
    function fold(row) {
      if (!row.folds) toggle(row.path);
      else if (!flipped.delete(row.path)) flipped.add(row.path);
      refresh(true);
    }

    async function run(name, args) {
      notify('');
      try { return await call(name, args); } catch (error) { notify(error.message); }
    }

    const isOpen = path => expanded.has(path) || (attached.has(path) && !folded.has(path));
    function toggle(path) {
      if (isOpen(path)) {
        expanded.delete(path);
        if (attached.has(path)) folded.add(path);
      } else {
        expanded.add(path);
        folded.delete(path);
      }
    }
    function unfold(paths) {
      for (const path of paths) {
        for (const folder of model.ancestors(path)) {
          expanded.add(folder);
          folded.delete(folder);
        }
      }
    }

    // ---------------------------------------------------------------- files

    async function load(fresh) {
      const version = ++revision;
      loading = true;
      if (fresh) apply({ root: '', stamp: '', files: [], folders: [] });
      summary();
      try {
        const next = await call('tree', { stamp });
        if (version !== revision) return;
        loading = false;
        if (next.same) return summary();
        apply(next);
        if (next.truncated) notify('This project is very large: only the first ' + files(next.files.length) + ' are shown.');
      } catch (error) {
        if (version !== revision) return;
        loading = false;
        notify(error.message);
        refresh(true);
      }
    }

    function apply(next) {
      ({ root, stamp } = next);
      const before = known.size > 0;
      known = new Set(next.files);
      total = next.files.length;
      contents = new Map();
      for (const path of next.files) {
        for (const folder of model.ancestors(path)) {
          if (!contents.has(folder)) contents.set(folder, []);
          contents.get(folder).push(path);
        }
      }
      const all = [...next.files, ...next.folders.map(path => path + '/')];
      for (const folder of [...contents.keys()]) known.add(folder + '/');
      for (const path of next.folders) for (const folder of [path, ...model.ancestors(path)]) known.add(folder + '/');
      exists = new Set([...known].map(path => model.fold(path.replace(/\/$/, ''))));
      nodes = model.build(all);
      selection.retain(known);
      attach();
      refresh(before);
    }

    function attach() {
      attached = new Set([...tabs.keys()].flatMap(model.ancestors));
    }

    async function create({ path, directory }, leave) {
      if (await run('create', { path, directory, open: !directory, leave: leave && !directory }) === undefined) return;
      search.reset();
      unfold([path + '/x']); // the folder itself too, when it is one
      await load();
      refresh();
      tree.reveal([path]);
      view.focus({ preventScroll: true });
    }

    const targets = () => selection.targets();
    function question() {
      const list = targets();
      const folders = list.filter(path => known.has(path + '/')).length, single = list.length - folders;
      if (list.length === 1) return 'Move ' + list[0].slice(list[0].lastIndexOf('/') + 1) + ' to the Recycle Bin?';
      const parts = [folders && plural(folders, 'folder'), single && files(single)].filter(Boolean);
      return 'Move ' + parts.join(' and ') + ' to the Recycle Bin?';
    }
    async function remove() {
      await run('remove', { paths: targets() });
      await load();
      view.focus({ preventScroll: true });
    }
    function askRemove() {
      const row = tree.row;
      if (!selection.paths.size && row && !row.create) {
        selection.add(inside(row));
        tree.changed();
      }
      return selection.paths.size > 0 && discard.ask();
    }

    async function openSelected(leave) {
      const paths = selection.files.sort();
      if (!paths.length) return;
      if (paths.length > MANY) {
        const yes = await sure('Open ' + files(paths.length) + ' in VS Code?');
        view.focus({ preventScroll: true });
        if (!yes) return;
      }
      selection.clear();
      tree.changed();
      run('open', { files: paths.map(path => ({ path })), leave });
    }
    open.onclick = () => openSelected(false);
    clear.onclick = () => {
      selection.clear();
      tree.changed();
      search.focus();
    };

    // ------------------------------------------------------------ selections

    // Scroll to the files of one selection and light them up. A search that
    // hides some of them gives way to the repository.
    function reveal(paths) {
      const targets = [...paths].map(path => path.replace(/\/$/, ''));
      if (tree.reveal(targets)) return view.focus({ preventScroll: true });
      search.reset();
      unfold(targets);
      refresh();
      tree.reveal(targets);
      view.focus({ preventScroll: true });
    }

    function renderEvents() {
      events.replaceChildren();
      selection.events.forEach((event, at) => {
        const parents = new Map();
        const own = [...event].filter(path => !path.endsWith('/'));
        for (const path of own) {
          const parent = path.slice(0, path.lastIndexOf('/') + 1) || root + '/';
          parents.set(parent, (parents.get(parent) || 0) + 1);
        }
        if (!own.length) for (const path of event) parents.set(path, 0);
        const group = el('span', 'parents');
        for (const [parent, n] of parents) {
          const row = el('span', 'parent');
          row.append(el('span', 'path', parent), el('span', 'amount', n ? files(n) : 'empty'));
          group.append(row);
        }
        const index = selection.events.length - at;
        const action = button('', null, 'undo-event');
        action.setAttribute('aria-label', 'Selection ' + index + '. Click to show in the tree, Ctrl+click or Delete to undo.');
        const names = [...event].sort();
        const listed = names.slice(0, TOOLTIP_LINES);
        if (names.length > listed.length) listed.push('… and ' + (names.length - listed.length) + ' more');
        action.title = listed.join('\n') + '\n\nClick to show in the tree · Ctrl+click to undo';
        action.append(el('span', 'tag', String(index)), group);
        const take = () => {
          selection.remove(event);
          tree.changed();
          view.focus({ preventScroll: true });
        };
        action.onclick = e => (e.ctrlKey ? take() : reveal(event));
        action.onkeydown = e => {
          if (e.key !== 'Delete' && e.key !== 'Backspace') return;
          e.preventDefault();
          e.stopPropagation();
          take();
        };
        events.append(action);
      });
    }

    // Beside the title: what is selected, or how many files there are.
    function tell() {
      const { picked } = tree;
      const n = [...picked].filter(path => !path.endsWith('/')).length, any = picked.size > 0;
      const matches = hits.reduce((sum, file) => sum + file.matches.length, 0);
      count.textContent = count.title = any ? (n ? files(n) : plural(picked.size, 'folder')) + ' selected' + (n > MANY ? ' · asks first' : '')
        : search.mode === 'text' && search.query.trim()
          ? (busy ? 'Searching… ' : '') + (matches || !busy ? (limited ? 'First ' : '') + plural(matches, 'result') + ' in ' + files(hits.length) : '')
          : loading && !total ? 'Reading files…' : root ? files(total) : '';
    }
    // Under the tree, and only with a selection: each part of it, and what to do with all.
    function summary() {
      const { paths } = selection;
      tell();
      renderEvents();
      undo.hidden = !paths.size;
      open.hidden = !selection.files.length;
      discard.show({ id: [...paths].join('\n'), hidden: !paths.size });
      reload.hidden = plus.hidden = !state.project;
    }

    // ---------------------------------------------------------------- search

    function refresh(keep = false, again = !keep) {
      const { query, mode } = search;
      let list;
      if (mode === 'text') {
        if (again) lookInside(query);
        list = model.found(hits, file => file.matches.length > MANY_HITS !== flipped.has(file.path));
        rows = list.filter(row => !row.match);
      } else {
        if (busy || hits.length) stopSearch();
        rows = model.rows(nodes, query, isOpen);
        const fresh = root !== '' && model.creatable(query, exists);
        if (fresh && !query.includes('*') && (mode === 'create' || !rows.length)) {
          const row = { ...fresh, create: true, depth: 0, name: (fresh.directory ? 'New folder ' : 'New file ') + fresh.path };
          rows = [row, ...rows];
        }
      }
      search.show(list || rows);
      tree.show(rows, {
        keep, cursor: keep ? undefined : lit(),
        text: loading && !total ? ''
          : mode === 'text' ? (!query.trim() ? 'Type to search in every file.' : busy ? '' : 'No results.')
            : query.trim() ? 'No matching files.' : 'This folder is empty. Ctrl+N makes a file.',
      });
      summary();
    }

    function stopSearch() {
      clearTimeout(timer);
      hits = [];
      busy = stale = limited = false;
      void call('search', { serial: ++searching, query: '' }).catch(() => {});
    }

    function lookInside(query, saved = false) {
      if (!query.trim()) return stopSearch();
      const serial = ++searching;
      clearTimeout(timer);
      busy = stale = true;
      if (!saved) flipped.clear();
      timer = setTimeout(() => {
        call('search', { serial, query, ...search.rules }).catch(error => {
          if (serial !== searching) return;
          busy = stale = false;
          hits = [];
          notify(error.message);
          refresh(true);
        });
      }, 120);
    }

    panel.onkeydown = e => {
      if (e.isComposing) return;
      const inTree = view.contains(e.target), plain = !e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey;
      // With a selection, Enter and Tab open it. Without one they do what they always do.
      if (inTree && selection.files.length && (e.key === 'Enter' || (e.key === 'Tab' && plain))) {
        if (!e.repeat) openSelected(e.key === 'Enter' && !e.ctrlKey);
      } else if (inTree && e.key === 'Enter') {
        if (!e.repeat) tree.take(!e.ctrlKey);
      } else if (inTree && e.key === 'Delete') askRemove();
      else if (e.key.toLowerCase() === 'z' && e.ctrlKey && !e.shiftKey && !e.altKey) tree.undo();
      else return;
      e.preventDefault();
      e.stopPropagation();
    };

    // Without the helper VS Code opens files by itself, and takes the keyboard with them.
    const opening = () => (state.code === 'live' ? [['Enter', 'open'], ['Ctrl+Enter', 'open & stay']] : [['Enter', 'open in VS Code']]);
    // What the keys do here now, or null when the keyboard is elsewhere (keys.js).
    function keys() {
      const at = document.activeElement;
      if (at.matches('.undo-event') && events.contains(at)) return [['Enter', 'reveal in tree'], ['Del', 'undo selection']];
      if (at !== view) return null;
      const { row, picked } = tree;
      const own = !row ? [] : row.create ? search.creating(row, opening()) : !row.directory ? opening()
        : row.fixed ? [] : [['Enter', row.open ? 'collapse' : 'expand']];
      if (!picked.size) {
        return [
          !row && ['↑ ↓', 'focus file'],
          ...own,
          row && !row.create && ['Space', row.directory ? 'select folder' : 'select'],
          row && !row.create && ['Del', 'move to Recycle Bin'],
          ['Ctrl+N', 'new file or folder'],
        ];
      }
      // Files are opened together. Folders alone are not, so Enter is for the row again.
      const files = [...picked].some(path => !path.endsWith('/'));
      const all = !files ? own : state.code === 'live' ? [['Enter', 'open selected'], ['Tab', 'open & stay']] : [['Enter Tab', 'open selected']];
      return tree.drawing ? files ? all : [] : [...all, ['Del', 'move to Recycle Bin'], ['Ctrl+Z', 'undo selection'], ['Shift+↑ ↓', 'select more']];
    }

    function startCreate() {
      if (!state.project) return;
      const { row } = tree;
      search.create(!row || row.create ? '' : row.directory ? row.path + '/' : row.path.slice(0, row.path.lastIndexOf('/') + 1));
    }
    plus.onclick = startCreate;
    reload.onclick = () => load();

    return {
      // Each time enderpearl opens: a clean slate on the project VS Code is in.
      open(next) {
        revision++;
        loading = false;
        const other = next.project?.path !== state.project?.path;
        search.reset();
        selection.clear();
        this.update(next);
        if (other) {
          expanded = new Set();
          folded = new Set();
        }
        refresh();
        if (next.project) load(other);
        else apply({ root: '', stamp: '', files: [], folders: [] });
      },
      update(next) {
        state = next;
        name.textContent = state.project?.name || '';
        name.title = state.project?.path || '';
        tabs = new Map(next.tabs.filter(tab => tab.inside).map(tab => [tab.path, tab]));
        attach();
        refresh(true);
      },
      reload: () => load(),
      changed(tree) {
        if (tree) load();
        if (search.mode === 'text' && search.query.trim()) {
          lookInside(search.query, true);
          tell();
        }
      },
      leave() {
        revision++;
        if (busy || hits.length) stopSearch();
      },
      hits(data) {
        if (data.serial !== searching) return;
        const fresh = stale;
        if (fresh) hits = [];
        stale = false;
        hits.push(...data.files);
        busy = !data.done;
        limited = !!data.limited;
        refresh(!fresh, false);
        // Files come in any order. The cursor stays on the first match of all until the user
        // moves it or scrolls.
        if (!search.moved && !view.scrollTop) follow();
      },
      // The cursor in the tree, and in the search.
      focus() {
        view.focus({ preventScroll: true });
        if (tree.cursor < 0) tree.move(0);
      },
      search, startCreate, keys, clear: tree.clear,
      searchKeys: () => search.keys({ opening: opening(), tabs: state.tabs.length > 0, project: !!state.project }),
      get selected() { return selection.paths.size > 0; },
    };
  } });
})();
