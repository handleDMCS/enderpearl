// Components: the parts of the page.
//
// A component is one file that keeps its markup, its style and its behaviour
// together, in the manner of a React or Svelte component but with no
// framework: plain DOM, built once, updated by hand.
//
//   Pearl.ui.define('name', { css, setup(host, props) { ...; return api; } })
//   const api = Pearl.ui.mount('name', host, props)
//
//   host  - the element the component fills. It gets the class "ui-<name>",
//           and the component's CSS is written as @scope (.ui-<name>), so it
//           styles nothing outside its host.
//   props - plain values and callbacks, the component's only way to the
//           rest of the page. It never reaches for the program or another
//           component by itself: what it needs is handed in.
//   api   - what setup() returns: the methods its owner may call.
//
// Esc steps back one thing at a time: what is open closes. When nothing is, it goes back to the
// search, with nothing selected and no text, and from there enderpearl closes (app.js). A component that opens something says so once, when it is set up:
//
//   Pearl.ui.onEscape(host, what, leave)   what()  - a few words for what Esc does in `host` now, which
//                                                    the user reads. '' when nothing is open there
//                                          leave() - do it
//                                          The one added last is asked first
//
// It handles no Escape key itself, and where the cursor is makes no difference.
//
// The panel has the class "ui". That gives it the base style below (resets, buttons,
// icons) and a place for the styles: each component's CSS is added there once.
(() => {
  // Line icons, 24 x 24, drawn with the current colour.
  const icons = {
    plus: 'M12 5v14M5 12h14',
    right: 'm9 6 6 6-6 6',
    down: 'm6 9 6 6 6-6',
    copy: 'M9 9h11v12H9zM5 15H3V3h11v2',
    check: 'm4 12 5 5L20 6',
    branch: 'M6 8v8m0 0c0-5 12 0 12-8M6 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6M6 22a3 3 0 1 0 0-6 3 3 0 0 0 0 6M18 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6',
    search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
    text: 'M4 6h16M4 11h9M4 16h6M20 16a3 3 0 1 1-6 0 3 3 0 1 1 6 0m-1 2 2.5 2.5',
    reload: 'M20 10a8 8 0 1 0 0 5m0-11v6h-6',
    folder: 'M3 5h7l2 2h9v12H3z',
    folderPlus: 'M3 5h7l2 2h9v12H3zM12 10v6m-3-3h6',
    file: 'M5 3h9l5 5v13H5zM14 3v6h5',
    page: 'M3 5h18v14H3zM3 9h18',
    close: 'M18 6 6 18M6 6l12 12',
    gear: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z',
    trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5',
  };

  function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    path.setAttribute('d', icons[name]);
    svg.append(path);
    return svg;
  }
  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
  }
  // A button always has a name: `label` is its tooltip and its accessible name.
  function button(label, symbol, cls = 'tool') {
    const node = el('button', cls);
    node.title = label;
    node.setAttribute('aria-label', label);
    if (symbol) node.append(icon(symbol));
    return node;
  }

  function checkbox(on, change) {
    const node = el('input');
    node.type = 'checkbox';
    node.checked = on;
    node.onchange = () => change(node.checked);
    return node;
  }

  // Puts `text` into `node`, with what a search has found in it lit up. marks: [[start, end]]
  function marked(node, text, marks = []) {
    let offset = 0;
    for (let [start, end] of [...marks].sort(([a], [b]) => a - b)) {
      start = Math.max(start, offset);
      if (end <= start) continue;
      node.append(text.slice(offset, start), el('mark', '', text.slice(start, end)));
      offset = end;
    }
    node.append(text.slice(offset));
    return node;
  }

  const BASE = `
  .ui {
    color: var(--text); font: 14px/1.55 var(--font);
    --tint: color-mix(in srgb, var(--accent) 14%, transparent);
    --muted: var(--text-secondary); --line: var(--border);
  }
  .ui:focus, .ui:focus-visible { outline: none; } /* it holds the keyboard when nothing in it does */
  @scope (.ui) {
    [hidden] { display: none !important; }
    * { min-width: 0; scrollbar-width: thin; scrollbar-color: var(--line) transparent; }
    svg { width: 17px; height: 17px; flex: none; fill: none; stroke: currentColor;
          stroke-width: 1.65; stroke-linecap: round; stroke-linejoin: round; }
    button, input, textarea { font: inherit; color: inherit; background: none; border: none; padding: 0; }
    button { cursor: pointer; border-radius: 8px; display: flex; align-items: center; justify-content: center; gap: 7px; }
    button:enabled:hover { background-color: var(--bg-hover); }
    button:disabled { opacity: .5; cursor: default; }
    :focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
    input:focus, textarea:focus { outline: none; }
    input::placeholder, textarea::placeholder, .muted { color: var(--muted); }
    input[type=checkbox] { appearance: none; flex: none; width: 17px; height: 17px; margin: 0; border-radius: 5.5px; cursor: pointer;
      border: 1.5px solid var(--text-disabled); display: grid; place-items: center; transition: background-color 140ms var(--ease), border-color 140ms var(--ease); }
    input[type=checkbox]:checked { background: var(--accent); border-color: var(--accent); }
    input[type=checkbox]::before { content: ''; width: 4px; height: 8px; margin-top: -2px; border: solid var(--bg-dialog); border-width: 0 2px 2px 0;
      transform: rotate(45deg) scale(0); transition: transform 180ms var(--ease-spring); }
    input[type=checkbox]:checked::before { transform: rotate(45deg); }
    input[type=checkbox]:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .tool { width: 30px; height: 30px; color: var(--muted); flex: none; }
    .tool:enabled:hover { color: var(--text); }
    header, footer { display: flex; align-items: center; gap: 8px; }
    header { min-height: 32px; }
    header strong { flex: 1; font-weight: 600; letter-spacing: -.015em; overflow: hidden; text-overflow: ellipsis; }
    footer { min-height: 54px; color: var(--muted); font-size: 12px; gap: 5px; border-top: 1px solid var(--line); }
    kbd { display: inline-grid; place-items: center; border-radius: 5px; border: 1px solid var(--line);
          width: 20px; height: 20px; color: var(--text); }
    header .count { flex: 1; font-size: 12px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .loading { width: 12px; height: 12px; flex: none; border: 2px solid var(--accent); border-right-color: transparent;
               border-radius: 50%; animation: ui-spin 1s linear infinite; }
    .tag { flex: none; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 9px; display: inline-grid;
           place-items: center; font: 600 10.5px/1 var(--font-mono); color: var(--accent);
           background: color-mix(in srgb, var(--accent) 16%, transparent); }
    .link { margin-left: auto; padding: 4px 7px; color: var(--accent); }
    .empty { color: var(--muted); padding: 18px 6px; font-size: 13px; }
    @media (prefers-reduced-motion: reduce) {
      .loading { animation: none !important; }
    }
  }
  @keyframes ui-spin { to { transform: rotate(360deg); } }
  `;

  const definitions = new Map();

  // Put a stylesheet into the panel, once. The base comes first, then components in the
  // order they were first mounted: later sheets win a tie.
  function adopt(element, id, css) {
    const panel = element.closest('.ui');
    const sheets = [...panel.children].filter(node => node.tagName === 'STYLE' && node.dataset.ui);
    if (sheets.some(sheet => sheet.dataset.ui === id)) return;
    const style = el('style', '', css);
    style.dataset.ui = id;
    if (sheets.length) sheets.at(-1).after(style);
    else panel.prepend(style);
  }

  function define(name, component) {
    definitions.set(name, component);
  }

  // The host must already be in the panel: that is where the styles go.
  function mount(name, host, props = {}) {
    const component = definitions.get(name);
    if (!component) throw Error('No component named "' + name + '"');
    adopt(host, 'base', BASE);
    if (component.css) adopt(host, name, component.css);
    host.classList.add('ui-' + name);
    return component.setup(host, props) || {};
  }

  const steps = []; // {host, what, leave}
  const onEscape = (host, what, leave) => { steps.unshift({ host, what, leave }); };

  // One step back. False when there is nothing to step back from. Parts behind an open
  // card are inert, so the card goes first.
  const step = () => steps.find(({ host, what }) => !host.closest('[inert]') && what());
  function escape() {
    const next = step();
    next?.leave();
    return !!next;
  }
  const escapes = () => step()?.what() || ''; // what it would do

  // What a part of the system is called.
  const windows = /^win/i.test(navigator.platform);
  const bin = windows ? 'Recycle Bin' : 'Trash';

  // The engine on Linux has no name for Tab while Shift is held. Before any component sees the key.
  addEventListener('keydown', e => {
    if (e.code === 'Tab' && e.key !== 'Tab') Object.defineProperty(e, 'key', { value: 'Tab' });
  }, true);

  Pearl.ui = { windows, bin, icons, icon, el, button, checkbox, marked, define, mount, onEscape, escape, escapes };
})();
