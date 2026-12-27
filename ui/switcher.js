// The project card: it names the current project and unfolds the others beneath it.
// With the keyboard in it, it is a search field for them.
//
//   const switcher = Pearl.ui.mount('switcher', host, { label, find, rest, look, extra })
//     label  - what the field searches ("Search projects")
//     find() - the text in the field has changed: render the entries for switcher.query
//     rest() - the element that takes the cursor once an entry was taken, or
//              when Esc has nowhere to return to
//     look(entry, mouse) - the lit entry, or the one under the mouse. None: null
//     extra  - optional: an element at the end of the card
//
//   switcher.render({ text, title, entries, none, note })
//     entries: [{ key, label, name, does, detail?, marks?, detailMarks?, title?, symbol, current?, add?, offer?, open(), remove?(), removeLabel? }]
//       does  - what Enter does with it, for the list of keys
//       label - accessible name; name - visible text; detail - small text after it;
//       marks - what the search has found in each: [[start, end]]
//       add   - at the end, set apart from the others by a line (the "another one" entries)
//       offer - of those, the one to light when a search has found nothing
//     none - what to say when a search has found nothing
//     note - a line under the entries
//   switcher.open(tabbed) - from the keyboard: unfold, ready to type. tabbed: Tab did it, so Tab goes back too,
//                     until the user does something here
//
// The mouse unfolds it by hovering, after a moment, the keyboard at once. The cursor
// stays in the field: ↑ ↓ go round the entries, Enter takes the lit one, Shift+Del
// takes it off the list, and Esc folds the menu and hands the cursor back to where
// open() found it.
(() => {
  const { el, icon, button, marked, define, onEscape } = globalThis.Pearl.ui;
  const FOLD = 170; // ms until the folded menu is out of sight

  const css = `
  @scope (.ui-switcher) {
    :scope { position: relative; z-index: 2; font-size: 12.5px; }
    .current { display: flex; align-items: center; gap: 7px; min-height: 34px; padding: 0 10px;
               border: 1px solid var(--line); border-radius: 10px; background: var(--bg-elevated);
               transition: border-radius 160ms var(--ease); }
    .current input { flex: 1; min-height: 32px; text-overflow: ellipsis; }
    .current input::placeholder { color: var(--text); font-weight: 600; }
    .current input:focus::placeholder { color: var(--muted); font-weight: 400; }
    .current:focus-within svg:first-child, .current:not(:focus-within) svg:nth-child(2) { display: none; }
    .current svg { width: 15px; height: 15px; color: var(--muted); }
    .current svg:last-child { width: 13px; transition: transform 200ms var(--ease-spring); }
    .recents { position: absolute; top: calc(100% - 1px); left: 0; right: 0; padding: 4px;
               display: flex; flex-direction: column; gap: 1px; background: var(--bg-elevated);
               border: 1px solid var(--line); border-top-color: transparent; border-radius: 0 0 10px 10px;
               box-shadow: var(--shadow-popover); transform-origin: top;
               opacity: 0; transform: scaleY(.96) translateY(-3px); visibility: hidden; pointer-events: none;
               transition: opacity 120ms var(--ease), transform 160ms var(--ease), visibility 0s 160ms; }
    :scope:not([data-closed]):is(:hover, :focus-within, [data-open]) .current { border-radius: 10px 10px 0 0; }
    :scope:not([data-closed]):is(:hover, :focus-within, [data-open]) .current svg:last-child { transform: rotate(180deg); }
    :scope:not([data-closed]):is(:hover, :focus-within, [data-open]) .recents {
      opacity: 1; transform: none; visibility: visible; pointer-events: auto;
      transition: opacity 140ms var(--ease) 120ms, transform 220ms var(--ease-spring) 120ms, visibility 0s 120ms; }
    /* From the keyboard it opens at once. */
    :scope:not([data-closed])[data-open] .recents {
      transition: opacity 140ms var(--ease), transform 220ms var(--ease-spring), visibility 0s; }
    .recent { display: flex; align-items: center; border-radius: 7px; }
    /* One row at a time: with the keyboard here it is the lit one, which the mouse can move too. */
    :scope:not([data-open]) .recent:hover, :scope[data-open] .lit { background: var(--bg-hover); }
    .recents mark { color: var(--warning); font-weight: 600; background: none; }
    .none { padding: 7px 8px; color: var(--muted); }
    .note { display: flex; align-items: center; gap: 8px; padding: 5px 8px; font-size: 11.5px; color: var(--muted); }
    .recent:not(.add) + .add { position: relative; margin-top: 4px; }
    .recent:not(.add) + .add::before { content: ''; position: absolute; top: -3px; left: 6px; right: 6px; border-top: 1px solid var(--line); }
    .recent-open { flex: 1; justify-content: start; padding: 5px 6px; gap: 7px; text-align: left; }
    .recent-open:enabled:hover { background: none; }
    .recent-open svg { width: 14px; height: 14px; color: var(--muted); }
    .recent-open[aria-current] { color: var(--accent); }
    .recent-open[aria-current] svg { color: var(--accent); }
    .recent-open span { flex: none; max-width: 60%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .recent-open:not(:has(small)) span { max-width: 100%; flex: 1; }
    .recent-open small { flex: 1; color: var(--muted); font-size: 11px; overflow: hidden; text-overflow: ellipsis;
                         white-space: nowrap; direction: rtl; unicode-bidi: plaintext; text-align: right; }
    .recent-remove { width: 22px; height: 22px; color: var(--muted); opacity: 0; flex: none; }
    .recent:hover .recent-remove { opacity: .7; }
    .recent-remove svg { width: 11px; height: 11px; }
    .recent-remove:enabled:hover { opacity: 1; color: var(--text); }
    @media (prefers-reduced-motion: reduce) {
      .recents, .current, .current svg { transition: none !important; }
    }
  }
  `;

  define('switcher', { css, setup(host, { label, find, rest, look, extra }) {
    const card = el('div', 'current');
    const field = el('input');
    field.spellcheck = false;
    field.autocomplete = 'off';
    for (const [name, value] of Object.entries({ role: 'combobox', 'aria-label': label, 'aria-expanded': 'false', 'aria-controls': 'projects', 'aria-keyshortcuts': 'ArrowUp' })) {
      field.setAttribute(name, value);
    }
    card.append(icon('folder'), icon('search'), field, ...(extra ? [extra] : []), icon('down'));
    const list = el('div', 'recents');
    list.id = 'projects';
    list.setAttribute('role', 'group');
    host.append(card, list);

    let entries = [], lit = -1;
    let moved = false; // the user has chosen the lit entry, so it stays lit
    let name = '', returnTo = null, late = 0;
    let passing = false; // Tab came here, and the user has done nothing here yet

    const focus = node => node?.focus({ preventScroll: true });
    const inside = () => host.contains(document.activeElement);

    // The search is over: all entries are back, once nobody sees them change.
    function clear(wait) {
      clearTimeout(late);
      late = 0;
      moved = false;
      if (wait) late = setTimeout(clear, FOLD);
      else find();
    }

    // Both ways: an entry redrawn under the mouse can keep the leaving from being told.
    host.onpointerleave = host.onpointerenter = () => {
      delete host.dataset.closed;
      look(null, true);
    };
    host.addEventListener('focusin', () => {
      delete host.dataset.closed;
      host.dataset.open = '';
      field.placeholder = label;
      field.setAttribute('aria-expanded', 'true');
      look(entries[lit] || null);
    });
    host.addEventListener('focusout', e => {
      if (host.contains(e.relatedTarget)) return;
      delete host.dataset.open;
      passing = false;
      returnTo = null;
      field.value = '';
      field.placeholder = name;
      field.setAttribute('aria-expanded', 'false');
      clear(true);
    });

    function fold(taken) {
      const back = taken ? null : returnTo;
      host.dataset.closed = '';
      if (back?.isConnected && !back.closest('[hidden], [inert]')) focus(back);
      else if (taken || inside()) focus(rest?.());
    }
    function open(tabbed) {
      if (!inside()) {
        returnTo = document.activeElement;
        clear();
      }
      host.dataset.open = ''; // before the cursor comes, or it waits as it does for the mouse
      focus(field);
      passing = tabbed === true;
    }
    const hovered = () => host.matches(':not([data-closed]):hover') && getComputedStyle(list).visibility === 'visible'; // it does not only pass
    onEscape(host, () => (inside() ? 'back to search' : hovered() ? 'close projects' : ''), () => fold());

    // What the keys do here now, or null when the keyboard is elsewhere (keys.js).
    function keys() {
      if (!inside()) return null;
      const entry = entries[lit];
      return [
        entry && ['Enter', entry.does],
        entries.length > 1 && ['↑ ↓', 'navigate'],
        entry?.remove && ['Shift+Del', 'remove from list'],
        passing && ['Tab', 'back to search'],
      ];
    }

    function take(entry) {
      if (!entry) return;
      fold(true);
      entry.open();
    }
    function light(at) {
      lit = at;
      if (inside()) look(entries[lit] || null);
      const rows = [...list.querySelectorAll('.recent')];
      rows.forEach((row, i) => row.classList.toggle('lit', i === lit));
      if (!rows[lit]) return field.removeAttribute('aria-activedescendant');
      field.setAttribute('aria-activedescendant', rows[lit].firstChild.id);
      rows[lit].scrollIntoView({ block: 'nearest' });
    }
    // Enter on the current project would change nothing, so the one after it is lit first.
    function best() {
      const other = entries.findIndex(entry => !entry.current && !entry.add);
      if (other >= 0) return other;
      if (!field.value.trim()) return entries.findLastIndex(entry => entry.add);
      const current = entries.findIndex(entry => entry.current);
      return current >= 0 ? current : entries.findIndex(entry => entry.offer);
    }

    field.oninput = () => {
      passing = false;
      clear();
    };
    host.addEventListener('pointerdown', () => { passing = false; });
    // The panel around it has keys of its own, and letters go to its search.
    host.onkeydown = e => {
      if (e.key === 'Escape') return;
      e.stopPropagation();
      if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return; // half of a key is nothing done yet
      if (passing && e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        if (!e.repeat) fold();
        return;
      }
      passing = false;
      if (e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.shiftKey && e.key === 'Delete' && entries[lit]?.remove) {
        moved = true;
        entries[lit].remove();
      } else if (e.shiftKey) return;
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const n = entries.length, by = e.key === 'ArrowDown' ? 1 : -1;
        moved = true;
        light(lit < 0 ? (by > 0 ? 0 : n - 1) : (lit + by + n) % n);
      } else if (e.key === 'Enter' && e.target === field) {
        if (!e.repeat) take(entries[lit]);
      } else return;
      e.preventDefault();
    };
    list.onmousedown = e => e.preventDefault(); // the cursor stays where it is
    list.onpointermove = e => {
      if (!e.movementX && !e.movementY) return; // the list moved, not the mouse
      const at = [...list.querySelectorAll('.recent')].indexOf(e.target.closest('.recent'));
      if (at < 0) return;
      if (!inside()) return look(entries[at], true);
      if (at === lit) return;
      moved = true;
      passing = false;
      light(at);
    };

    function render({ text, title = '', entries: next, none = '', note = '' }) {
      name = text;
      if (!inside()) field.placeholder = name;
      card.title = title;
      const key = entries[lit]?.key;
      entries = next;
      const rows = entries.map((entry, i) => {
        const row = el('div', entry.add ? 'recent add' : 'recent');
        const pick = button(entry.label, entry.symbol, 'recent-open');
        pick.id = 'project-' + i;
        pick.tabIndex = -1;
        if (entry.title || entry.detail) pick.title = entry.title || entry.detail;
        if (entry.current) pick.setAttribute('aria-current', 'true');
        pick.append(marked(el('span'), entry.name, entry.marks));
        if (entry.detail) pick.append(marked(el('small'), entry.detail, entry.detailMarks));
        pick.onclick = () => take(entry);
        row.append(pick);
        if (entry.remove) {
          const drop = button(entry.removeLabel || 'Remove ' + entry.name, 'close', 'recent-remove');
          drop.tabIndex = -1;
          drop.onclick = () => entry.remove();
          row.append(drop);
        }
        return row;
      });
      if (entries.every(entry => entry.add) && field.value.trim()) rows.unshift(el('div', 'none', none));
      if (note) {
        const line = el('div', 'note');
        line.append(el('span', 'loading'), note);
        rows.push(line);
      }
      list.replaceChildren(...rows);
      const same = entries.findIndex(entry => entry.key === key);
      light(!moved ? best() : same >= 0 ? same : Math.min(lit, entries.length - 1));
    }

    return { render, open, keys, get query() { return field.value; } };
  } });
})();
