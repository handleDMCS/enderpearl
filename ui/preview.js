// The panel on the left: what the user is on, before opening it. Of a file its text or picture. Of a
// project or a folder the start of its README, or else its last commits, or else that there is nothing.
//
//   const preview = ui.mount('preview', host, { call })
//   preview.look(target, mouse) - the user is on something else now. target:
//        { file, place?, dirty? }  - a path as in the tree, or a full one. place: a match of a search in files
//        { folder, name }          - a full path
//        { nothing, name }         - why there is no preview
//        null                      - nothing: the current project then
//      mouse: the mouse rests on it. That goes first, until the keyboard moves on.
//   preview.open(state)  - enderpearl opens
//   preview.update(state)
(() => {
  const model = globalThis.Pearl.model;
  const { isUnix, join, pathKey } = model;
  const { el, icon, marked, define } = globalThis.Pearl.ui;
  // ms on something until it is shown, so that nothing is read for what is only passed.
  const KEYBOARD = 70, MOUSE = 160;

  const css = `
  @scope (.ui-preview) {
    :scope { display: flex; flex-direction: column; min-height: 0; padding: 12px 6px 6px 18px; }
    header { flex: none; margin: 0 12px 8px 0; }
    header > svg { color: var(--muted); }
    header strong { flex: 0 1 auto; white-space: nowrap; }
    header span { flex: 1; font-size: 12px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .sheet { flex: 1; overflow: auto; overscroll-behavior: contain; padding: 0 12px 14px 0; font-size: 13px; overflow-wrap: anywhere; user-select: text; }
    .none { color: var(--muted); padding: 6px 0; }
    .none p { margin: 0 0 6px; }
    .note { margin: 0 0 8px; font-size: 12px; color: var(--warning); }
    .more { margin: 10px 0 0; font-size: 12px; color: var(--muted); }

    .lines { font: 11.5px/1.55 var(--font-mono); font-variant-ligatures: none; tab-size: 4; }
    .line { display: flex; gap: 12px; border-radius: 4px; }
    .line i { flex: none; width: calc(var(--digits) * 1ch); text-align: right; font-style: normal; color: var(--text-disabled); user-select: none; }
    .line span { flex: 1; white-space: pre-wrap; }
    .line.hit { background: var(--tint); }
    .line.hit i { color: var(--accent); }
    mark { color: var(--warning); font-weight: 600; background: color-mix(in srgb, var(--warning) 15%, transparent); border-radius: 3px; }
    img { display: block; max-width: 100%; border-radius: 8px; background: var(--bg-active); }

    :is(.h, .p, .quote, .code, table) { margin: 0 0 10px; }
    .h { margin-top: 16px; font-size: 13.5px; font-weight: 600; letter-spacing: -.01em; }
    .h1 { font-size: 17px; }
    .h2 { font-size: 15px; }
    .sheet > :first-child { margin-top: 0; }
    .li { display: flex; gap: 8px; margin: 0 0 4px calc(var(--depth) * 16px); }
    .li > i { flex: none; font-style: normal; color: var(--muted); }
    .li + :not(.li, .h) { margin-top: 10px; }
    .quote { padding-left: 10px; border-left: 2px solid var(--line); color: var(--muted); }
    .code { padding: 8px 10px; border-radius: 8px; background: var(--bg-active); font: 11.5px/1.55 var(--font-mono); font-variant-ligatures: none; white-space: pre-wrap; }
    code { font: 12px var(--font-mono); font-variant-ligatures: none; background: var(--bg-active); border-radius: 4px; padding: 1px 4px; }
    b { font-weight: 600; }
    table { border-collapse: collapse; font-size: 12px; width: 100%; }
    td { padding: 5px 8px 5px 0; border-bottom: 1px solid var(--line); vertical-align: top; }
    tr:first-child td { font-weight: 600; }

    .commit { padding: 7px 0; border-bottom: 1px solid var(--line); }
    .commit:last-child { border: none; }
    .commit small { display: block; font-size: 11.5px; color: var(--muted); }
    .commit small code { background: none; padding: 0; font-size: 11px; }
  }
  `;

  define('preview', { css, setup(host, { call }) {
    host.setAttribute('aria-label', 'Preview');
    const top = el('header');
    const name = el('strong'), what = el('span');
    top.append(icon('file'), name, what);
    const sheet = el('div', 'sheet');
    host.append(top, sheet);

    let project = null, focused = null, pointed = null;
    let shown = '', serial = 0, timer = 0;
    const folders = new Map(); // what was found out about them, until enderpearl opens again

    const key = target => JSON.stringify(target ?? null);
    function look(target, mouse = false) {
      if (key(mouse ? pointed : focused) === key(target)) return;
      if (mouse) pointed = target;
      else [focused, pointed] = [target, null];
      plan(mouse ? MOUSE : KEYBOARD);
    }
    function plan(wait) {
      clearTimeout(timer);
      timer = setTimeout(() => show(pointed || focused || project), wait);
    }

    async function show(target) {
      if (getComputedStyle(host).display === 'none') return; // the window is too narrow for it
      if (key(target) === shown) return;
      shown = key(target);
      const turn = ++serial;
      let view;
      try {
        view = !target ? { nothing: 'No project is open.' } : target.nothing ? target : target.file ? await file(target) : await folder(target);
      } catch (error) {
        view = { nothing: error.message };
      }
      if (turn !== serial) return; // the user is on something else meanwhile
      const path = target?.file || target?.folder || '';
      top.firstChild.replaceWith(icon(view.commits ? 'branch' : target?.folder ? 'folder' : 'file'));
      name.textContent = target?.name || path.split(/[\\/]/).at(-1) || 'Preview';
      name.title = path;
      what.textContent = view.what || '';
      sheet.replaceChildren(...draw(view, target));
      sheet.scrollTop = 0;
      const hit = sheet.querySelector('.hit');
      if (hit) sheet.scrollTop = hit.getBoundingClientRect().top - sheet.getBoundingClientRect().top - (sheet.clientHeight - hit.offsetHeight) / 2;
    }

    async function file({ file: path, place }) {
      const view = await call('preview', { path, line: place?.line });
      return { ...view, what: place ? 'line ' + place.line : '' };
    }

    async function folder({ folder: path }) {
      if (!folders.has(path)) folders.set(path, about(path));
      const request = folders.get(path);
      try {
        const view = await request;
        if (view.asleep && folders.get(path) === request) folders.delete(path);
        return view;
      } catch (error) {
        if (folders.get(path) === request) folders.delete(path);
        throw error;
      }
    }
    async function about(path) {
      const { readme, asleep } = await call('about', { path });
      if (asleep) return { asleep, nothing: 'Not available: this is in WSL, and ' + asleep + ' is not running. A preview does not start it.' };
      const { blocks, more } = model.readme(readme || '');
      if (blocks.length) return { blocks, more, what: 'README' };
      let why = '';
      const commits = await call('commits', { path }).catch(error => {
        why = /not a git repository|does not have any commits/.test(error.message) ? '' : error.message;
        return [];
      });
      if (commits.length) return { commits, what: 'Recent commits' };
      return { nothing: 'Not available: there is no README here, and no commits.', why };
    }

    function text(node, parts) {
      const tags = { code: 'code', strong: 'b', em: 'em' };
      node.append(...parts.map(({ text, style }) => (style ? el(tags[style], '', text) : text)));
      return node;
    }
    function block({ type, parts, text: code, rows, depth, mark }) {
      if (type === 'code') return el('div', 'code', code);
      if (type === 'table') {
        const table = el('table');
        for (const cells of rows) table.insertRow().append(...cells.map(cell => text(el('td'), cell)));
        return table;
      }
      const node = el('div', type[0] === 'h' ? 'h ' + type : type);
      if (type !== 'li') return text(node, parts);
      node.style.setProperty('--depth', depth);
      node.append(el('i', '', mark), text(el('span'), parts));
      return node;
    }
    function draw(view, target) {
      const { nothing, why, picture, lines, from, more, blocks, commits } = view;
      if (nothing) {
        const node = el('div', 'none');
        node.append(el('p', '', nothing));
        if (why) node.append(el('p', '', why));
        return [node];
      }
      const nodes = [];
      if (target.dirty) nodes.push(el('p', 'note', 'As it is saved. This tab has changes that are not.'));
      if (picture) {
        const image = el('img');
        image.alt = '';
        image.onload = () => { if (image.isConnected) what.textContent = image.naturalWidth + ' × ' + image.naturalHeight; };
        image.src = 'preview?' + serial; // the program keeps the one it was asked for last
        nodes.push(image);
      } else if (lines) {
        const code = el('div', 'lines');
        code.style.setProperty('--digits', String(from + lines.length).length);
        code.append(...lines.map((line, i) => {
          const hit = target.place?.line === from + i;
          const row = el('div', hit ? 'line hit' : 'line');
          row.append(el('i', '', String(from + i)), marked(el('span'), line, hit ? model.place(target.place, line.length) : []));
          return row;
        }));
        nodes.push(code);
      } else if (commits) {
        nodes.push(...commits.map(({ id, who, when, what }) => {
          const node = el('div', 'commit', what), line = el('small');
          line.append(el('code', '', id), ' · ' + who + ' · ' + when);
          node.append(line);
          return node;
        }));
      } else nodes.push(...blocks.map(block));
      if (more) nodes.push(el('p', 'more', 'It goes on.'));
      return nodes;
    }

    function update(state) {
      project = state.project && { folder: state.project.path, name: state.project.name };
      for (const target of [focused, pointed]) {
        if (target?.file) target.dirty = state.tabs.some(tab => (tab.path || tab.file) === target.file && tab.dirty);
      }
      plan(0);
    }
    function changed(paths) {
      if (!project) return;
      const full = path => pathKey(/^(?:[a-z]:|\\\\|\/)/i.test(path) ? path : join(project.folder, path));
      const slash = isUnix(project.folder) ? '/' : '\\';
      const files = paths.map(full);
      const affected = path => !files.length || files.some(file => file === path || path.startsWith(file + slash));
      const folderChanged = path => affected(full(path)) || files.some(file =>
        file.slice(0, file.lastIndexOf(slash)) === full(path) && /^readme(?:\.|$)/i.test(file.slice(file.lastIndexOf(slash) + 1)));
      for (const folder of folders.keys()) if (folderChanged(folder)) folders.delete(folder);
      const target = pointed || focused || project;
      if (target.file ? affected(full(target.file)) : target.folder && folderChanged(target.folder)) {
        serial++;
        shown = '';
        plan(0);
      }
    }
    return {
      look, update, changed,
      open(state) {
        serial++;
        folders.clear();
        [shown, focused, pointed] = ['', null, null];
        update(state);
      },
    };
  } });
})();
