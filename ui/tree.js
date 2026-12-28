// A tree of paths, drawn one screen at a time, with a cursor, a selection and
// the marquee: a rectangle, drawn with the mouse, that selects what it covers.
// Both lists of enderpearl are one: the repository and the open tabs. The colour of the
// selection is --pick, which the owner can set: it says what will happen to the selection.
//
//   const tree = ui.mount('tree', host, { label, inside, decorate, activate, fold, close, changed, claim, look, above })
//     inside(row)           - what selecting this row selects: paths of files, and folders with a "/" at the end
//     decorate(row, line)   - add to a row what only the owner knows
//     activate(row, leave)  - take a row that is no folder. leave: Enter or a double click, else a click
//     fold(row)             - open or close a folder
//     close(row)            - the row's ✕ or a middle click
//     changed(drawing)      - the selection changed. drawing: only by the rectangle that is being drawn
//     claim()               - something is selected here now, so nothing may be elsewhere
//     look(row, mouse)      - the cursor is on this row, or the mouse. No row: on none
//     above()               - ↑ on the first row
//   tree.picked           - the selected paths, with those in the rectangle that is being drawn
//   tree.drawing          - is a rectangle being drawn?
//   tree.show(rows, keep) - new rows; keep: stay where the scroll and the cursor are
(() => {
  const { el, icon, button, marked, define, onEscape } = globalThis.Pearl.ui;
  const { Selection } = globalThis.Pearl.model;
  const HEIGHT = 29;
  const FLASH = 1200; // ms the rows of a revealed block stay highlighted
  const DOUBLE = 350; // ms between the clicks of a double click

  const css = `
  @scope (.ui-tree) {
    :scope { flex: 1; overflow: auto; overscroll-behavior: contain; position: relative; user-select: none; touch-action: none;
             --picked: var(--pick, var(--accent)); }
    .file-list { position: relative; }
    .file { position: absolute; display: flex; align-items: center; height: 29px; width: 100%; padding-right: 4px; font-size: 12.5px;
            gap: 6px; cursor: pointer; border-radius: 6px; }
    .file > span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .file mark { color: var(--warning); font-weight: 600; border-radius: 3px;
                 background: color-mix(in srgb, var(--warning) 15%, transparent); }
    .file > svg { color: var(--muted); width: 15px; height: 15px; }
    .file.leaf > svg, .file.fixed > svg { margin-left: 16px; }
    .file[aria-expanded] > svg:first-child { width: 10px; }
    .file[aria-expanded] > svg + svg, .file.fixed > svg { fill: var(--line); }
    .file.opened > svg:last-of-type { color: var(--accent); }
    .file.some > svg:last-of-type { color: var(--picked); }
    .file.current { color: var(--accent); font-weight: 600; }
    .file.create, .file.create > svg { color: var(--accent); }
    .file .tag { margin-left: auto; }
    .file .shut { flex: none; margin-left: auto; width: 20px; height: 20px; border-radius: 6px; color: var(--muted); }
    .file .tag + .shut { margin-left: 0; }
    .file .shut svg { width: 11px; height: 11px; opacity: 0; }
    .file .shut.dirty::before { content: ''; width: 7px; height: 7px; border-radius: 50%; background: var(--text-secondary); }
    .file .shut.dirty svg { display: none; }
    .file:hover .shut svg, .file.cursor .shut svg { opacity: .7; }
    .file .shut:hover::before { display: none; }
    .file .shut:hover svg { display: block; opacity: 1; color: var(--text); }
    .file.flash { animation: tree-flash 1.2s var(--ease-out); }
    .file:hover { background: var(--bg-hover); }
    .file[aria-selected=true] { background: color-mix(in srgb, var(--picked) 14%, transparent); color: var(--picked); }
    .file[aria-selected=true] > svg:nth-of-type(n) { color: var(--picked); }
    .file[aria-selected=true][aria-expanded] > svg + svg { fill: color-mix(in srgb, var(--picked) 30%, transparent); }
    :scope:focus-visible { outline: none; }
    :scope:is(:focus-visible, .led) .cursor { outline: 1px solid var(--accent); outline-offset: -1px; }
    .marquee { position: absolute; border: 1px solid var(--picked); background: color-mix(in srgb, var(--picked) 14%, transparent); pointer-events: none; }
  }
  @keyframes tree-flash { from { background-color: color-mix(in srgb, var(--accent) 32%, transparent); } }
  `;

  define('tree', { css, setup(view, { label, inside, decorate, activate, fold, close, changed, claim, look, above }) {
    view.tabIndex = 0;
    view.setAttribute('role', 'listbox');
    view.setAttribute('aria-label', label);
    view.setAttribute('aria-multiselectable', 'true');
    const list = el('div', 'file-list');
    const empty = el('div', 'empty');
    const box = el('div', 'marquee');
    box.hidden = true;
    view.append(list, empty, box);

    const id = 'row-' + Math.random().toString(36).slice(2, 7) + '-';
    const selection = new Selection();
    const selected = selection.paths;
    let rows = [], cursor = -1, anchor = -1, drag = null, frame = 0, flash = null, tapped = null;
    let chosen = new Map(); // folder path -> how many of its files are selected

    function tally() {
      chosen = new Map();
      for (const path of selection.files) {
        for (const folder of Pearl.model.ancestors(path)) chosen.set(folder, (chosen.get(folder) || 0) + 1);
      }
    }
    function update() {
      if (selected.size) claim();
      tally();
      paint();
      changed();
    }

    function draw(r, i, since) {
      const line = el('div', 'file');
      line.title = r.title || r.path;
      line.style.top = i * HEIGHT + 'px';
      line.style.paddingLeft = 6 + r.depth * 14 + 'px';
      line.id = id + i;
      line.setAttribute('role', 'option');
      line.classList.toggle('cursor', cursor === i);
      let on = false;
      if (r.create) {
        line.classList.add('leaf', 'create');
        line.append(icon(r.directory ? 'folderPlus' : 'plus'));
      } else if (r.directory) {
        if (r.fixed) line.classList.add('fixed');
        else {
          line.append(icon(r.open ? 'down' : 'right'));
          line.setAttribute('aria-expanded', r.open);
        }
        line.append(icon('folder'));
        const n = chosen.get(r.path) || 0;
        on = selected.has(r.path + '/') || !!drag?.preview?.has(r.path + '/') ||
             (n > 0 && inside(r).every(path => path.endsWith('/') || selected.has(path)));
        line.classList.toggle('some', !on && n > 0);
      } else {
        line.classList.add('leaf');
        line.append(icon(r.icon || 'file'));
        on = selected.has(r.path) || !!drag?.preview?.has(r.path);
      }
      line.setAttribute('aria-selected', on);
      if (flash?.paths.has(r.path)) {
        // Rows are rebuilt while scrolling: carry on the running animation.
        line.classList.add('flash');
        line.style.animationDelay = -since + 'ms';
      }
      line.append(marked(el('span'), r.name, r.marks));
      if (r.count) line.append(el('span', 'tag', String(r.count)));
      decorate?.(r, line);
      return line;
    }

    // The ✕ of an open file, or the dot of one with unsaved changes until the mouse is on it.
    function shut(line, name, dirty) {
      const cross = button('Close ' + name, 'close', dirty ? 'shut dirty' : 'shut');
      cross.tabIndex = -1;
      line.append(cross);
    }

    function paint() {
      const start = Math.max(0, Math.floor(view.scrollTop / HEIGHT) - 4);
      const end = Math.min(rows.length, start + Math.ceil(view.clientHeight / HEIGHT) + 9);
      const fragment = document.createDocumentFragment();
      const since = flash && performance.now() - flash.at;
      if (since > FLASH) flash = null;
      for (let i = start; i < end; i++) fragment.append(draw(rows[i], i, since));
      list.replaceChildren(fragment);
      if (cursor >= start && cursor < end) view.setAttribute('aria-activedescendant', id + cursor);
      else view.removeAttribute('aria-activedescendant');
      if (document.activeElement === view && !drag) look(rows[cursor]);
    }

    function move(i) {
      cursor = Math.max(-1, Math.min(rows.length - 1, i));
      if (cursor >= 0) view.scrollTop = Math.max((cursor + 1) * HEIGHT - view.clientHeight, Math.min(view.scrollTop, cursor * HEIGHT));
      paint();
    }
    // Scroll to these files and light them up. False when the rows do not hold them all.
    function reveal(paths) {
      const wanted = new Set(paths);
      const at = rows.flatMap((r, i) => (wanted.has(r.path) ? [i] : []));
      if (!at.length || at.length < wanted.size) return false;
      const top = at[0] * HEIGHT, bottom = (at.at(-1) + 1) * HEIGHT;
      view.scrollTop = bottom - top <= view.clientHeight ? (top + bottom - view.clientHeight) / 2 : top;
      cursor = at[0];
      anchor = -1;
      flash = { paths: wanted, at: performance.now() };
      paint();
      return true;
    }

    function toggle(i) {
      const paths = inside(rows[i]);
      if (!paths.length) return;
      if (paths.every(path => selected.has(path))) selection.remove(paths);
      else selection.add(paths);
      cursor = anchor = i;
      update();
    }
    function range(i) {
      if (anchor < 0) return toggle(i);
      const covered = rows.slice(Math.min(i, anchor), Math.max(i, anchor) + 1).filter(r => !r.directory);
      selection.add(covered.flatMap(inside));
      cursor = i;
      update();
    }

    function take(i, leave) {
      const row = rows[i];
      if (!row) return;
      cursor = i;
      if (!row.directory || row.create) {
        paint();
        activate(row, leave);
      } else if (row.fixed) paint();
      else fold(row);
    }

    const foldable = row => !row.create && row.directory && !row.fixed;
    view.onkeydown = e => {
      if (e.isComposing || e.altKey || e.metaKey) return;
      const row = rows[cursor];
      if (e.key === 'ArrowUp' && cursor <= 0 && !e.shiftKey && above) {
        if (!e.repeat) above();
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        const next = cursor + (e.key === 'ArrowUp' ? -1 : 1);
        if (e.shiftKey && rows[next]) {
          if (anchor < 0) anchor = Math.max(0, cursor);
          range(next);
        }
        move(Math.max(0, next));
      } else if (e.key === 'Home' || e.key === 'End') move(e.key === 'Home' ? 0 : rows.length - 1);
      else if (e.key === 'PageUp' || e.key === 'PageDown') {
        move(Math.max(0, cursor + Math.floor(view.clientHeight / HEIGHT) * (e.key === 'PageUp' ? -1 : 1)));
      } else if (e.key === ' ' && row) toggle(cursor);
      else if (e.key === 'ArrowRight' && row && !e.ctrlKey) {
        if (foldable(row) && !row.open) fold(row);
        else if (row.directory && row.open) move(cursor + 1);
      } else if (e.key === 'ArrowLeft' && row && !e.ctrlKey) {
        if (foldable(row) && row.open) fold(row);
        else {
          const parent = rows.findLastIndex((r, i) => i < cursor && r.depth < row.depth);
          if (parent >= 0) move(parent);
        }
      } else return;
      e.preventDefault();
      e.stopPropagation();
    };

    function cancelDrag() {
      cancelAnimationFrame(frame);
      const preview = drag?.preview;
      drag = null;
      box.hidden = true;
      if (!preview) return;
      paint();
      changed(true);
    }
    function marquee() {
      const { x, y, start } = drag;
      const speed = y < 18 ? -10 : y > view.clientHeight - 18 ? 10 : 0;
      if (speed) view.scrollTop += speed;
      const end = view.scrollTop + Math.min(view.clientHeight, Math.max(0, y));
      const top = Math.min(start, end);
      const bottom = Math.max(start, end);
      box.hidden = false;
      Object.assign(box.style, {
        left: Math.min(x, drag.left) + 'px', width: Math.abs(x - drag.left) + 'px',
        top: top + 'px', height: bottom - top + 'px',
      });
      // A folder in the rectangle brings all of its files.
      drag.preview = new Set(rows.slice(Math.floor(top / HEIGHT), Math.floor(bottom / HEIGHT) + 1).flatMap(inside));
      if (drag.preview.size) claim();
      paint();
      changed(true);
      if (speed) frame = requestAnimationFrame(marquee);
    }
    view.onmousedown = e => { if (e.button === 1) e.preventDefault(); }; // no scrolling by the wheel button
    view.onpointerdown = e => {
      const rect = view.getBoundingClientRect();
      if (!e.isPrimary || e.clientX - rect.left >= view.clientWidth) return;
      const start = e.clientY - rect.top + view.scrollTop;
      // The gutter left of the rows starts rectangles; a plain click there does nothing.
      const gutter = e.clientX < list.getBoundingClientRect().left;
      const row = gutter ? undefined : rows[Math.floor(start / HEIGHT)];
      if (e.target.closest('.shut') || e.button === 1) {
        e.preventDefault();
        if (row && !row.directory) close(row);
        return;
      }
      if (e.button) return;
      view.setPointerCapture(e.pointerId);
      drag = { start, left: e.clientX - rect.left, rect, gutter };
    };
    view.onpointermove = e => {
      if (!drag) {
        if (e.movementX || e.movementY) look(rows[Math.floor((e.clientY - list.getBoundingClientRect().top) / HEIGHT)], true);
        return;
      }
      drag.y = e.clientY - drag.rect.top;
      drag.x = Math.max(0, Math.min(view.clientWidth, e.clientX - drag.rect.left));
      if (box.hidden && Math.abs(drag.y + view.scrollTop - drag.start) + Math.abs(drag.x - drag.left) < 5) return;
      cancelAnimationFrame(frame);
      marquee();
    };
    view.onpointerup = e => {
      if (!drag) return;
      const { start, gutter, preview } = drag;
      cancelDrag();
      if (preview) {
        selection.add(preview);
        anchor = -1;
        return update();
      }
      const i = Math.floor(start / HEIGHT);
      if (gutter || !rows[i]) return;
      if (e.shiftKey) return range(i);
      if (e.ctrlKey) return toggle(i);
      const { path } = rows[i];
      const twice = tapped?.path === path && performance.now() - tapped.at < DOUBLE;
      tapped = { path, at: performance.now() };
      if (!twice || !rows[i].directory) take(i, twice);
      anchor = i;
    };
    view.onlostpointercapture = cancelDrag;
    view.onpointerleave = () => look(null, true);
    view.onfocus = () => { if (!drag) look(rows[cursor]); }; // a click tells of its own row
    view.onscroll = paint;
    new ResizeObserver(paint).observe(view);

    // Esc gives up a rectangle being drawn.
    onEscape(view, () => (drag?.preview ? 'cancel drag' : ''), cancelDrag);

    return {
      selection, shut, move, reveal,
      get cursor() { return cursor; },
      get row() { return rows[cursor]; },
      get drawing() { return !!drag?.preview; },
      get picked() { return drag?.preview ? new Set([...selected, ...drag.preview]) : selected; },
      show(next, { keep = false, cursor: at, text = '' } = {}) {
        cancelDrag();
        const was = keep ? rows[cursor] : null;
        rows = next;
        list.style.height = rows.length * HEIGHT + 'px';
        empty.hidden = !!rows.length;
        empty.textContent = text;
        cursor = at ?? (was ? rows.findIndex(r => r.path === was.path) : -1);
        anchor = -1;
        if (!keep) view.scrollTop = 0;
        tally();
        if (at >= 0) move(at);
        else paint();
      },
      find: test => rows.findIndex(test),
      take: leave => take(cursor, leave),
      changed: update,
      clear() {
        if (!selected.size) return;
        selection.clear();
        update();
      },
      undo() {
        if (!selection.events.length) return false;
        cancelDrag();
        selection.remove(selection.events[0]);
        anchor = -1;
        update();
        return true;
      },
    };
  } });
})();
