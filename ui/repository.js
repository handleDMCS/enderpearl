// The Repository panel: which project, its files, and three ways to look for
// something in them.
//
//   const panel = ui.mount('repository', host, { call, notify, switchTo, sure })
//     call(name, args)  - a command to the program (src/main.rs)
//     notify(message)   - show an error ('' clears it)
//     switchTo(project) - the user picked another project
//     sure(question)    - ask before something large; resolves to true or false
(() => {
  const model = globalThis.AIS.model;
  const { el, icon, button, define, mount, onEscape, icons } = globalThis.AIS.ui;
  const TOOLTIP_LINES = 40;
  const MANY = 20; // files opened at once without asking
  const MAX_PROJECTS = 50; // found by a search
  icons.text = 'M4 6h16M4 11h9M4 16h6M20 16a3 3 0 1 1-6 0 3 3 0 1 1 6 0m-1 2 2.5 2.5';

  // The three uses of the search field.
  const MODES = {
    paths: { symbol: 'search', hint: 'Search paths', title: 'Part of a path. * stands for any text inside one folder or file name: result/*.png' },
    text: { symbol: 'text', hint: 'Search in files', title: 'Searches as VS Code does, with its own ripgrep and your search.exclude and files.exclude' },
    create: { symbol: 'plus', hint: 'New file path, or folder/', title: 'End it with / for a folder. Missing folders on the way are made too.' },
  };

  const css = `
  @scope (.ui-repository) {
    /* The tree reaches back to the card's edge, so a rectangle can start right beside it. */
    :scope { display: flex; flex-direction: column; min-height: 0; --gap: 18px; padding: 16px 18px 0 0; }
    :scope > :not(.files) { margin-left: var(--gap); }
    :scope > .files { padding-left: var(--gap); }
    :scope > header { margin: 0 0 12px var(--gap); }
    :scope > header > svg { color: var(--muted); }
    .history { margin-bottom: 10px; }
    .history .recents { max-height: min(420px, 60vh); overflow: auto; overscroll-behavior: contain; }
    .filter { display: flex; align-items: center; gap: 8px; min-height: 37px; font-size: 13px; padding: 0 5px 0 10px; border-radius: 10px;
              margin-bottom: 10px; position: relative; background: var(--ais-bg-active); color: var(--muted); }
    .filter:focus-within { box-shadow: inset 0 0 0 1.5px var(--ais-accent); }
    .filter input { flex: 1; color: var(--ais-text); }
    :is(.filter, .history) kbd { flex: none; width: auto; padding: 0 5px; font: 11px var(--ais-font-mono); color: var(--muted); }
    .filter .tool { width: 27px; height: 27px; border-radius: 7px; }
    .filter .tool svg { width: 15px; height: 15px; }
    .filter .rule { font: 11.5px var(--ais-font-mono); }
    .filter .tool[aria-pressed=true] { color: var(--ais-accent); background: var(--tint); }
    .completions { position: absolute; z-index: 3; top: calc(100% + 4px); left: 0; right: 0; max-height: 264px;
                   overflow: auto; overscroll-behavior: contain; padding: 4px; border-radius: 10px;
                   background: var(--ais-bg-elevated); border: 1px solid var(--line); box-shadow: var(--ais-shadow-popover);
                   animation: repo-drop 160ms var(--ais-ease-spring); }
    .choice { display: flex; align-items: center; gap: 7px; height: 28px; padding: 0 8px; border-radius: 7px;
              color: var(--ais-text); font-size: 12.5px; cursor: pointer; }
    .choice span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; direction: rtl; unicode-bidi: plaintext; text-align: left; }
    .choice svg { width: 14px; height: 14px; color: var(--muted); }
    .choice:hover { background: var(--ais-bg-hover); }
    .choice[aria-selected=true] { background: var(--tint); color: var(--ais-accent); }
    .choice[aria-selected=true] svg { color: var(--ais-accent); }
    .choice mark { color: var(--ais-warning); font-weight: 600; background: none; }
    .completions .more { padding: 6px 8px 4px; color: var(--muted); font-size: 11.5px; }
    .undo { display: flex; flex-direction: column; max-height: 32%; font-size: 12px; }
    .undo footer { min-height: 46px; }
    .undo footer > span:first-child { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .undo strong { padding: 1px 6px 5px; font-weight: 600; }
    .undo .link { margin-left: 0; }
    .undo-list { overflow: auto; overscroll-behavior: contain; margin-bottom: 14px; }
    .undo-event { width: 100%; padding: 6px; gap: 9px; text-align: left; }
    .undo-event .tag { align-self: start; margin-top: 1px; }
    .parents { flex: 1; }
    .parent { display: flex; align-items: baseline; gap: 6px; }
    .path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; direction: rtl; unicode-bidi: plaintext; }
    .amount { color: var(--muted); margin-left: auto; white-space: nowrap; }
    @media (prefers-reduced-motion: reduce) { .completions { animation: none !important; } }
  }
  @keyframes repo-drop { from { opacity: 0; transform: translateY(-4px) scale(.98); } }
  `;

  const files = n => n.toLocaleString() + (n === 1 ? ' file' : ' files');
  const plural = (n, one, many = one + 's') => n.toLocaleString() + ' ' + (n === 1 ? one : many);

  define('repository', { css, setup(panel, { call, notify, switchTo, sure }) {
    const top = el('header');
    const plus = button('New file or folder (Ctrl+N)', 'plus');
    const reload = button('Reload repository', 'reload');
    top.append(icon('branch'), el('strong', '', 'Repository'), plus, reload);
    const history = el('div', 'history');

    const filter = el('label', 'filter');
    const search = el('input');
    search.type = 'text';
    search.spellcheck = false;
    const tab = el('kbd', '', 'Tab');
    tab.title = 'Complete the path. With several matches, pick one with ↑ ↓ and Enter. Ctrl+Z takes the completion back.';
    const rule = (name, text, title) => {
      const node = button(title, null, 'tool rule');
      node.textContent = text;
      node.setAttribute('aria-pressed', 'false');
      node.onclick = () => {
        rules[name] = !rules[name];
        node.setAttribute('aria-pressed', rules[name]);
        search.focus();
        refresh();
      };
      return node;
    };
    const rules = { case: false, word: false, regex: false };
    const ruleButtons = [rule('case', 'Aa', 'Match case'), rule('word', 'ab', 'Match whole word'), rule('regex', '.*', 'Use regular expression')];
    const textMode = button('Search in files (Ctrl+Shift+F)', 'text');
    const drop = el('div', 'completions'); // when Tab finds more than one
    drop.id = 'repo-completions';
    drop.setAttribute('role', 'listbox');
    drop.setAttribute('aria-label', 'Path completions');
    drop.hidden = true;
    search.setAttribute('role', 'combobox');
    search.setAttribute('aria-autocomplete', 'list');
    search.setAttribute('aria-controls', drop.id);
    search.setAttribute('aria-expanded', 'false');
    filter.append(icon('search'), search, tab, ...ruleButtons, textMode, drop);

    const view = el('div', 'files');
    const foot = el('footer');
    const count = el('span');
    const open = button('Open in VS Code (Enter)', null, 'link');
    open.textContent = 'Open';
    const bin = el('span');
    const clear = button('Clear selection', null, 'link');
    clear.textContent = 'Clear';
    foot.append(count, open, bin, clear);
    const undo = el('div', 'undo');
    const undoTitle = el('strong', '', 'Selections');
    undoTitle.title = 'Click to show in the tree, Ctrl+click to undo. Ctrl+Z undoes the latest selection.';
    const events = el('div', 'undo-list');
    undo.append(foot, undoTitle, events);
    panel.append(top, history, filter, view, undo);

    let state = { project: null, recents: [], tabs: [] };
    let root = '', stamp = '', known = new Set(), exists = new Set(), nodes = [], total = 0;
    let contents = new Map(); // folder -> its files, those of its subfolders too
    let loading = false, revision = 0;
    // A folder is open when the user opened it, or when a tab in VS Code shows
    // a file of it and the user has not closed it. Search changes neither.
    let expanded = new Set(), folded = new Set(), attached = new Set(), tabs = new Map();
    let mode = 'paths', rows = [], hits = [], searching = 0, busy = false, limited = false, timer = 0;
    let every = null; // all projects, read when the user starts to search them
    let stale = false; // the results shown are those of the text before the last change
    let led = null; // the result that the cursor was put on, not by the user
    let choices = [], lit = 0;
    // A completion is one step for Ctrl+Z, also when it took two. `completed` is the
    // text before and after it; `pending` the text before the Tab that opened the list.
    let completed = null, pending = null, writing = false;

    const shown = row => rows.filter(r => !r.directory && !r.match && r.path.startsWith(row.path + '/')).map(r => r.path);
    // A folder brings everything in it. In a search, one that is only there to hold
    // the matches brings just those: the rest is out of sight.
    function inside(row) {
      if (row.create) return [];
      if (!row.directory) return [row.path];
      if (row.fixed && (mode === 'text' || !row.hit)) return shown(row);
      return [row.path + '/', ...(contents.get(row.path) || [])];
    }

    const tree = mount('tree', view, {
      label: 'Repository paths', inside,
      decorate(row, line) {
        const tab = !row.directory && !row.match && tabs.get(row.path);
        if (!tab) return;
        line.classList.add('opened');
        line.classList.toggle('current', tab.active);
        tree.shut(line, row.name, tab.dirty);
      },
      activate(row, leave) {
        if (row.create) return create(row, leave);
        const at = row.match ? { line: row.line, column: row.column, end: row.end } : {};
        run('open', { files: [{ path: row.path, ...at }], leave });
      },
      fold(row) {
        toggle(row.path);
        refresh(true);
      },
      close: row => { if (tabs.has(row.path)) run('close', { tabs: [tabs.get(row.path).id] }); },
      changed: summary,
    });
    const selection = tree.selection;

    const switcher = mount('switcher', history, { label: 'Search projects', find: () => renderRecents(), rest: () => search });
    const discard = mount('discard', bin, { label: 'Move to the Recycle Bin (Del)', question, run: remove, rest: () => view.focus({ preventScroll: true }) });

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
      setMode('paths');
      write('');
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
      if (paths.length > MANY && !(await sure('Open ' + files(paths.length) + ' in VS Code?'))) return view.focus({ preventScroll: true });
      selection.clear();
      tree.changed();
      run('open', { files: paths.map(path => ({ path })), leave });
    }
    open.onclick = () => openSelected(false);
    clear.onclick = () => {
      selection.clear();
      tree.changed();
      search.focus({ preventScroll: true });
    };

    // ------------------------------------------------------------ selections

    // Scroll to the files of one selection and light them up. A search that
    // hides some of them gives way to the repository.
    function reveal(paths) {
      const targets = [...paths].map(path => path.replace(/\/$/, ''));
      if (tree.reveal(targets)) return view.focus({ preventScroll: true });
      setMode('paths');
      write('');
      closeMenu();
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

    function summary() {
      const n = selection.files.length, any = selection.paths.size > 0;
      const matches = hits.reduce((sum, file) => sum + file.matches.length, 0);
      count.textContent = any ? (n ? files(n) : plural(selection.paths.size, 'folder')) + ' selected'
        : mode === 'text' && search.value.trim()
          ? (busy ? 'Searching… ' : '') + (matches || !busy ? (limited ? 'First ' : '') + plural(matches, 'result') + ' in ' + files(hits.length) : '')
          : loading && !total ? 'Reading files…' : root ? files(total) : '';
      open.hidden = clear.hidden = !any;
      open.hidden ||= !n;
      discard.show({ id: [...selection.paths].join('\n'), hidden: !any });
      renderEvents();
      undoTitle.hidden = events.hidden = !selection.events.length;
      reload.hidden = plus.hidden = !state.project;
    }

    // -------------------------------------------------------------- projects

    // The recent ones, or what a search finds among all that VS Code remembers.
    function renderRecents() {
      const { query } = switcher;
      if (query.trim() && !every) {
        const asked = every = state.recents; // until the others are here
        call('projects').then(list => {
          if (every !== asked) return;
          every = list;
          renderRecents();
        }, error => notify(error.message));
      }
      const found = query.trim() ? model.projects(every, query).slice(0, MAX_PROJECTS) : state.recents.map(project => ({ project }));
      const entries = found.map(({ project, marks, detailMarks }) => {
        const current = project.path === state.project?.path;
        return {
          key: project.path, label: (current ? 'Stay in ' : 'Switch to ') + project.name,
          name: project.name, detail: project.path, marks, detailMarks, symbol: current ? 'check' : 'folder', current,
          title: project.path + (project.open && !current ? '\nOpen in another window' : ''),
          open: () => (current && state.code !== 'closed' ? undefined : switchTo(project)),
          removeLabel: 'Remove ' + project.name + ' from the recent projects (Shift+Del)',
          remove: current ? null : async () => {
            const others = other => other.path !== project.path;
            state.recents = state.recents.filter(others);
            every = every?.filter(others);
            renderRecents();
            await run('forget', { path: project.path });
          },
        };
      });
      entries.push({
        key: '', label: 'Open another folder', name: 'Open folder…', symbol: 'folderPlus', add: true,
        async open() {
          const picked = await run('pick');
          if (picked) switchTo(picked);
        },
      });
      switcher.render({
        text: state.project?.name || 'No project',
        title: (state.project?.path || 'Open a project') + ' · ↑ in the search',
        entries, none: 'No matching projects.',
      });
    }

    // ---------------------------------------------------------------- search

    function setMode(next) {
      if (mode === next) return;
      mode = next;
      closeMenu();
      hits = [];
      filter.firstChild.replaceWith(icon(MODES[mode].symbol));
      search.placeholder = MODES[mode].hint;
      search.title = MODES[mode].title;
      search.setAttribute('aria-label', MODES[mode].hint);
      textMode.setAttribute('aria-pressed', mode === 'text');
      for (const node of ruleButtons) node.hidden = mode !== 'text';
    }
    function turn(next) {
      setMode(next);
      refresh();
      search.focus({ preventScroll: true });
      if (next === 'text') search.select();
    }

    function refresh(keep = false, again = !keep) {
      const query = search.value;
      tab.hidden = mode === 'text' || !query.trim();
      if (mode === 'text') {
        if (again) lookInside(query);
        rows = model.found(hits);
      } else {
        rows = model.rows(nodes, query, isOpen);
        const fresh = root !== '' && model.creatable(query, exists);
        if (fresh && !query.includes('*') && (mode === 'create' || !rows.length)) {
          const row = { ...fresh, create: true, depth: 0, name: (fresh.directory ? 'New folder ' : 'New file ') + fresh.path };
          rows = [row, ...rows];
        }
      }
      const at = keep ? undefined : rows[0]?.create ? 0 : query.trim() && mode !== 'text' ? model.best(rows, query) : -1;
      tree.show(rows, {
        keep, cursor: at,
        text: !state.project ? 'Pick a project from the menu above (↑).' : loading && !total ? ''
          : mode === 'text' ? (!query.trim() ? 'Type to search in every file.' : busy ? '' : 'No results.')
            : query.trim() ? 'No matching files.' : 'This folder is empty. Ctrl+N makes a file.',
      });
      summary();
    }

    function lookInside(query) {
      const serial = ++searching;
      clearTimeout(timer);
      busy = stale = !!query.trim();
      if (!busy) {
        hits = [];
        return void call('search', { serial, query: '' }).catch(() => {});
      }
      timer = setTimeout(() => {
        call('search', { serial, query, ...rules }).catch(error => {
          if (serial !== searching) return;
          busy = stale = false;
          hits = [];
          notify(error.message);
          refresh(true);
        });
      }, 120);
    }

    const MAX_CHOICES = 200;
    function closeMenu() {
      pending = null;
      choices = [];
      drop.hidden = true;
      drop.replaceChildren();
      search.setAttribute('aria-expanded', 'false');
      search.removeAttribute('aria-activedescendant');
    }
    function showMenu() {
      drop.hidden = false;
      search.setAttribute('aria-expanded', 'true');
      const fragment = document.createDocumentFragment();
      choices.slice(0, MAX_CHOICES).forEach((choice, i) => {
        const option = el('div', 'choice');
        option.id = 'repo-choice-' + i;
        option.setAttribute('role', 'option');
        option.setAttribute('aria-selected', i === lit);
        option.title = choice;
        option.append(icon(choice.endsWith('/') ? 'folder' : 'file'));
        const label = el('span');
        let offset = 0;
        for (const [start, end] of model.spans(choice, search.value)) {
          label.append(choice.slice(offset, start), el('mark', '', choice.slice(start, end)));
          offset = end;
        }
        label.append(choice.slice(offset));
        option.append(label);
        option.onpointerdown = e => { e.preventDefault(); takeChoice(choice); }; // the cursor stays in the field
        fragment.append(option);
      });
      if (choices.length > MAX_CHOICES) fragment.append(el('div', 'more', '+' + (choices.length - MAX_CHOICES) + ' more: type to narrow'));
      drop.replaceChildren(fragment);
      search.setAttribute('aria-activedescendant', 'repo-choice-' + lit);
      drop.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
    }
    // The text goes in as an edit of the field's own undo history. Assigning
    // .value would empty that history, and with it the typing before the Tab.
    function write(text) {
      if (search.value === text) return;
      writing = true;
      try {
        if (document.activeElement === search) {
          search.select();
          document.execCommand('insertText', false, text);
        }
        if (search.value !== text) search.value = text;
      } finally { writing = false; }
      search.setSelectionRange(text.length, text.length);
    }
    const matching = () => rows.filter(row => !row.create);
    function takeChoice(choice) {
      const before = pending ?? search.value;
      closeMenu();
      write(choice);
      completed = before === choice ? null : { before, after: choice };
      refresh();
    }
    function complete() {
      const before = search.value;
      const all = model.completions(matching(), before);
      if (all.length < 2) return all[0] && takeChoice(all[0]);
      const start = model.shared(all, before);
      if (start) {
        write(start);
        completed = { before, after: start };
        refresh();
      }
      choices = all;
      lit = 0;
      pending = before;
      showMenu();
    }
    function undoCompletion() {
      const { before } = completed;
      completed = null;
      closeMenu();
      writing = true;
      try {
        // Back through the field's history: at most the choice, then the shared start.
        for (let step = 0; step < 2 && search.value !== before; step++) {
          const was = search.value;
          if (!document.execCommand('undo') || search.value === was) break;
        }
        if (search.value !== before) search.value = before;
      } finally { writing = false; }
      refresh();
    }
    search.oninput = () => {
      if (writing) return;
      completed = pending = null;
      notify('');
      refresh();
      if (!choices.length) return;
      choices = model.completions(matching(), search.value); // an open list follows the typing
      lit = 0;
      if (choices.length < 2) closeMenu();
      else showMenu();
    };
    search.onfocus = () => view.classList.add('led'); // its arrow keys move the tree's cursor
    search.onblur = () => {
      closeMenu();
      completed = null;
      view.classList.remove('led');
    };
    search.onkeydown = e => {
      if (e.isComposing) return;
      if (completed && search.value === completed.after && e.key.toLowerCase() === 'z' && e.ctrlKey && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        return undoCompletion();
      }
      if (e.altKey || e.metaKey || (e.ctrlKey && e.key !== 'Enter')) return;
      const menu = choices.length > 0;
      if (menu && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        const n = Math.min(choices.length, MAX_CHOICES);
        lit = (lit + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
        showMenu();
      } else if (menu && (e.key === 'Enter' || (e.key === 'Tab' && !e.shiftKey))) takeChoice(choices[lit]);
      else if (e.key === 'ArrowDown') tree.step(1);
      // Above the first row are the projects. A key that is held down stops short of them.
      else if (e.key === 'ArrowUp') tree.step(-1) || e.repeat || switcher.open();
      else if (e.key === 'Enter') enter(e);
      else if (e.key === 'Tab' && !e.shiftKey && mode !== 'text' && model.completions(matching(), search.value).length) complete();
      else return;
      e.preventDefault();
      e.stopPropagation();
    };

    // Enter takes the row at the cursor and leaves; with Ctrl it stays.
    function enter(e) {
      if (!e.repeat) tree.take(!e.ctrlKey);
    }

    onEscape(panel, () => {
      if (choices.length) closeMenu();
      else if (mode === 'create') {
        setMode('paths');
        write('');
        refresh();
      } else return false;
      return true;
    });

    function type(text) {
      search.focus({ preventScroll: true });
      search.setRangeText(text, search.value.length, search.value.length, 'end');
      search.oninput();
    }
    panel.onpaste = e => {
      if (e.target.tagName === 'INPUT') return;
      e.preventDefault();
      type(e.clipboardData.getData('text/plain').replace(/\s+/g, ' ').trim());
    };
    panel.onkeydown = e => {
      if (e.isComposing || e.target === search) return;
      const inTree = view.contains(e.target);
      if (e.key === 'Enter' && inTree) {
        if (e.repeat) return;
        if (selection.files.length) openSelected(!e.ctrlKey);
        else enter(e);
      } else if (e.key === 'Delete' && inTree) askRemove();
      else if (e.key.toLowerCase() === 'z' && e.ctrlKey && !e.shiftKey && !e.altKey) tree.undo();
      else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey &&
               !(e.key === ' ' && (inTree || e.target.tagName === 'BUTTON'))) type(e.key);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };

    function startCreate() {
      if (!state.project) return;
      const row = tree.row;
      const folder = !row || row.create ? '' : row.directory ? row.path + '/' : row.path.slice(0, row.path.lastIndexOf('/') + 1);
      setMode('create');
      search.focus({ preventScroll: true });
      write(folder);
      refresh();
    }
    plus.onclick = startCreate;
    reload.onclick = () => load();
    textMode.onclick = () => turn(mode === 'text' ? 'paths' : 'text');

    mode = '';
    setMode('paths');
    return {
      // Each time enderpearl opens: a clean slate on the project VS Code is in.
      open(next) {
        const other = next.project?.path !== state.project?.path;
        every = null;
        setMode('paths');
        write('');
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
        tabs = new Map(next.tabs.filter(tab => tab.inside).map(tab => [tab.path, tab]));
        attach();
        renderRecents();
        refresh(true);
      },
      reload: () => load(),
      hits(data) {
        if (data.serial !== searching) return;
        const fresh = stale;
        if (fresh) hits = [];
        stale = false;
        hits.push(...data.files);
        busy = !data.done;
        limited = !!data.limited;
        refresh(!fresh, false);
        // Files come in any order. The cursor stays on the first line of the list until the user
        // moves it or scrolls.
        const { row } = tree;
        const untouched = led && row?.path === led.path && row.line === led.line && !view.scrollTop;
        if (hits.length && (!row || untouched)) {
          tree.move(-1);
          tree.step(1); // the first file,
          tree.step(1); // and its first line
          led = tree.row;
        }
      },
      focus: () => search.focus({ preventScroll: true }),
      startCreate,
      searchPaths: () => turn('paths'),
      searchText: () => turn('text'),
    };
  } });
})();
