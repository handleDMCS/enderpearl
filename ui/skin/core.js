// Components: pieces of skin UI that more than one skin uses.
//
// A component is one file that keeps its markup, its style and its behaviour
// together, in the manner of a React or Svelte component but with no
// framework: plain DOM, built once, updated by hand.
//
//   AIS.ui.define('name', { css, setup(host, props) { ...; return api; } })
//   const api = AIS.ui.mount('name', host, props)
//
//   host  - the element the component fills. It gets the class "ui-<name>",
//           and the component's CSS is written as @scope (.ui-<name>), so it
//           styles nothing outside its host.
//   props - plain values and callbacks, the component's only way to talk to
//           its skin. A component never reaches for the shell or another
//           component by itself: what it needs is handed in.
//   api   - what setup() returns: the methods the skin may call, and
//           dispose() when the component holds anything to release.
//
// Esc steps back one thing at a time: what is open closes, then what has the
// keyboard lets go of it, and only then does the skin give way to the menu
// (registry.js). A component that opens something says so once, when it is set up:
//
//   AIS.ui.onEscape(host, leave)   leave() closes what is open in `host` and
//                                  returns true, or returns false: nothing was.
//                                  The one added last is asked first
//
// It handles no Escape key itself, and where the cursor is makes no difference.
//
// A skin puts the class "ais-ui" on its root element. That gives it the base
// style below (resets, buttons, icons) and a place for the styles: each
// component's CSS is added once, inside that root, and leaves with the skin.
(() => {
  const AIS = globalThis.AIS;

  // Line icons, 24 x 24, drawn with the current colour.
  const icons = {
    plus: 'M12 5v14M5 12h14',
    right: 'm9 6 6 6-6 6',
    down: 'm6 9 6 6 6-6',
    send: 'M12 19V5m-6 6 6-6 6 6',
    stop: 'M6 6h12v12H6z',
    copy: 'M9 9h11v12H9zM5 15H3V3h11v2',
    check: 'm4 12 5 5L20 6',
    branch: 'M6 8v8m0 0c0-5 12 0 12-8M6 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6M6 22a3 3 0 1 0 0-6 3 3 0 0 0 0 6M18 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6',
    search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
    reload: 'M20 10a8 8 0 1 0 0 5m0-11v6h-6',
    undo: 'M9 4 3 10l6 6M3 10h11a6 6 0 0 1 0 12',
    folder: 'M3 5h7l2 2h9v12H3z',
    folderPlus: 'M3 5h7l2 2h9v12H3zM12 10v6m-3-3h6',
    file: 'M5 3h9l5 5v13H5zM14 3v6h5',
    lock: 'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3',
    spark: 'M12 2Q13 11 22 12 13 13 12 22 11 13 2 12 11 11 12 2Z',
    prompts: 'M3 4h18v13H9l-5 4v-4H3zM7 9h10M7 13h6',
    close: 'M18 6 6 18M6 6l12 12',
    tree: 'M5 3v6h6M5 9v9h6M11 6h8v6h-8zM11 15h8v6h-8z',
    save: 'M5 3h11l3 3v15H5zM8 3v6h7V3M8 21v-7h8v7',
    quote: 'M10 7H5v6h4c0 2-1 3-3 4M20 7h-5v6h4c0 2-1 3-3 4',
    up: 'm6 15 6-6 6 6',
    chip: 'M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4',
    gauge: 'M5 18a9 9 0 1 1 14 0M12 14l4-5',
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

  const BASE = `
  .ais-ui {
    color: var(--ais-text); font: 14px/1.55 var(--ais-font);
    --tint: color-mix(in srgb, var(--ais-accent) 14%, transparent);
    --muted: var(--ais-text-secondary); --line: var(--ais-border);
  }
  .ais-ui:focus, .ais-ui:focus-visible { outline: none; } /* it holds the keyboard when nothing in it does */
  @scope (.ais-ui) {
    [hidden] { display: none !important; }
    * { min-width: 0; scrollbar-width: thin; scrollbar-color: var(--line) transparent; }
    svg { width: 17px; height: 17px; flex: none; fill: none; stroke: currentColor;
          stroke-width: 1.65; stroke-linecap: round; stroke-linejoin: round; }
    button, input, textarea { font: inherit; color: inherit; background: none; border: none; padding: 0; }
    button { cursor: pointer; border-radius: 8px; display: flex; align-items: center; justify-content: center; gap: 7px; }
    button:enabled:hover { background-color: var(--ais-bg-hover); }
    button:disabled { opacity: .5; cursor: default; }
    :focus-visible { outline: 2px solid var(--ais-accent); outline-offset: -2px; }
    input:focus, textarea:focus { outline: none; }
    input::placeholder, textarea::placeholder, .muted { color: var(--muted); }
    .tool { width: 30px; height: 30px; color: var(--muted); flex: none; }
    .tool:enabled:hover { color: var(--ais-text); }
    header, footer { display: flex; align-items: center; gap: 8px; }
    header { min-height: 32px; }
    header strong { flex: 1; font-weight: 600; letter-spacing: -.015em; overflow: hidden; text-overflow: ellipsis; }
    footer { min-height: 54px; color: var(--muted); font-size: 12px; gap: 5px; border-top: 1px solid var(--line); }
    kbd { display: inline-grid; place-items: center; border-radius: 5px; border: 1px solid var(--line);
          width: 20px; height: 20px; color: var(--ais-text); }
    footer kbd:last-child { margin-right: 3px; }
    .loading { width: 12px; height: 12px; flex: none; border: 2px solid var(--ais-accent); border-right-color: transparent;
               border-radius: 50%; animation: ui-spin 1s linear infinite; }
    .tag { flex: none; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 9px; display: inline-grid;
           place-items: center; font: 600 10.5px/1 var(--ais-font-mono); color: var(--ais-accent);
           background: color-mix(in srgb, var(--ais-accent) 16%, transparent); }
    .link { margin-left: auto; padding: 4px 7px; color: var(--ais-accent); }
    .empty { color: var(--muted); padding: 18px 6px; font-size: 13px; }
    @media (prefers-reduced-motion: reduce) {
      .loading { animation: none !important; }
    }
  }
  @keyframes ui-spin { to { transform: rotate(360deg); } }
  `;

  const definitions = new Map();

  // Put a stylesheet into the skin the element belongs to, once. The base
  // comes first, then components in the order they were first mounted, then
  // whatever the skin adds for itself: later sheets win a tie.
  function adopt(element, id, css) {
    const frame = element.closest('.ais-ui') || element.getRootNode();
    const sheets = [...frame.children].filter(node => node.tagName === 'STYLE' && node.dataset.ui);
    if (sheets.some(sheet => sheet.dataset.ui === id)) return;
    const style = el('style', '', css);
    style.dataset.ui = id;
    if (id === 'base') frame.prepend(style);
    else if (sheets.length) sheets.at(-1).after(style);
    else frame.prepend(style);
  }

  function define(name, component) {
    definitions.set(name, component);
  }

  // The host must already be in its skin: that is where the styles go.
  function mount(name, host, props = {}) {
    const component = definitions.get(name);
    if (!component) throw Error('No component named "' + name + '"');
    adopt(host, 'base', BASE);
    if (component.css) adopt(host, name, component.css);
    host.classList.add('ui-' + name);
    return component.setup(host, props) || {};
  }

  // A skin's own stylesheet. It shares the frame with the components' sheets.
  // Inside a component's host the component's rules win a tie with the
  // skin's, because its @scope is the nearer one.
  function style(root, id, css) {
    adopt(root, 'base', BASE);
    adopt(root, 'skin-' + id, css);
  }

  const steps = []; // {host, leave}

  function onEscape(host, leave) {
    for (let i = steps.length; i--;) if (!steps[i].host.isConnected) steps.splice(i, 1); // of a skin that is gone
    steps.push({ host, leave });
  }

  // What has the keyboard when nothing in the skin does.
  const frame = root => root.querySelector('.ais-ui') ?? root;

  // One step back in the skin inside `root`. False when there is nothing to step
  // back from. Parts behind an open card are inert, so the card goes first.
  function escape(root) {
    for (const { host, leave } of [...steps].reverse()) {
      if (root.contains(host) && !host.closest('[inert]') && leave()) return true;
    }
    // A field, or what the keyboard moved to. The skin's list (data-rest) is where
    // the keyboard rests, and a button clicked with the mouse shows no focus.
    const at = root.getRootNode().activeElement;
    if (!at || at === frame(root) || !root.contains(at) || at.closest('[data-rest]')) return false;
    if (!at.matches('input, textarea, select, :focus-visible')) return false;
    frame(root).focus({ preventScroll: true });
    return true;
  }

  AIS.ui = { icons, icon, el, button, define, mount, style, onEscape, escape, frame };
})();
