// A card over the dimmed page, for more than one question: rows with ticks, and buttons under
// them. switch.js and gits.js fill one each. A plain question is choice.js.
//
//   const card = ui.mount('card', host, { behind, keys })
//     behind - the other parts, out of reach while the card is open
//     keys() - what the keys do in a part of the card that has its own, or else null (keys.js)
//   card.node                        - the element to fill
//   await card.open(label, first)    -> true: Enter or finish(true), false: Esc, or a click beside it
//     first - the element that takes the cursor
//   card.finish(answer)
//   card.option(text, detail, on, change) -> a row with a tick, and a small line under its name
//   card.tell()                      - something changed what the keys do
// Enter in a field or on a tick is the main button. ↑ ↓ go through the fields, the ticks and the buttons. Of those, one with the class "cancel" is left out,
// and the main one has the class "go".
(() => {
  const { el, checkbox, define, mount, onEscape, escapes } = globalThis.Pearl.ui;

  const css = `
  @scope (.ui-card) {
    :scope { inset: 0; z-index: 5; display: grid; place-items: center; padding: 24px;
             background: var(--scrim); animation: card-dim 200ms var(--ease); }
    .card { width: min(430px, 100%); max-height: 100%; overflow: auto; padding: 20px; border-radius: 18px; background: var(--bg-dialog);
            box-shadow: 0 0 0 1px var(--border-dialog), var(--shadow-dialog);
            animation: card-in 320ms var(--ease-spring); }
    .card > strong { display: block; font-size: 15px; font-weight: 600; letter-spacing: -.01em; }
    p { margin: 4px 0 0; font-size: 12.5px; line-height: 1.5; color: var(--muted); overflow-wrap: anywhere; }
    p.warn { color: var(--warning); margin-top: 8px; }
    h3 { margin: 18px 0 4px; font-size: 11.5px; font-weight: 500; color: var(--muted); text-transform: uppercase; letter-spacing: .06em; }
    .row { display: flex; align-items: center; gap: 10px; min-height: 34px; padding: 0 6px; margin: 0 -6px; border-radius: 9px; cursor: pointer; }
    .row:hover { background: var(--bg-hover); }
    .row small { display: block; color: var(--muted); font-size: 11.5px; line-height: 1.35; }
    .row.tall { padding-block: 6px; font-size: 13px; }
    .row.tall + .row.tall { margin-top: 2px; }
    .options { display: flex; justify-content: end; gap: 8px; margin-top: 18px; }
    .options button { min-height: 34px; padding: 6px 14px; border-radius: 10px; font-size: 13px; font-weight: 500; background: var(--bg-hover); }
    .options .go { background: var(--button-bg); color: var(--button-fg); }
    .options .go:hover { background: var(--button-bg); opacity: .9; }
    /* Always three lines high. The card is centred: if it grew, a tick would slip away under the mouse that presses it. */
    .card > .ui-keys { height: 70px; margin-top: 16px; padding-top: 11px; border-top: 1px solid var(--line); }
    .options button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    @media (prefers-reduced-motion: reduce) { :scope, .card { animation: none; } }
  }
  @keyframes card-dim { from { opacity: 0; } }
  @keyframes card-in { from { opacity: 0; transform: scale(.94) translateY(8px); } }
  `;

  define('card', { css, setup(host, { behind, keys }) {
    const node = host.appendChild(el('div', 'card'));
    node.setAttribute('role', 'alertdialog');
    host.hidden = true;
    const legend = el('ul');
    node.append(legend);
    const list = mount('keys', legend);
    let settle = null;

    function finish(answer) {
      if (!settle) return false;
      const done = settle;
      settle = null;
      if (host.contains(document.activeElement)) document.activeElement.blur(); // a command that is being typed is kept
      host.hidden = true;
      for (const part of behind) part.inert = false;
      done(answer);
      return true;
    }
    const main = () => node.querySelector('.go');
    onEscape(host, () => (settle ? 'close' : ''), () => finish(false));
    host.onpointerdown = e => { if (e.target === host) finish(false); };

    node.onkeydown = e => {
      if (e.isComposing || e.ctrlKey || e.altKey || e.metaKey || e.target.matches('textarea')) return;
      const stops = [...node.querySelectorAll('input, .add, .options button:not(.cancel)')].filter(stop => !stop.disabled && !stop.closest('[hidden]'));
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const at = stops.indexOf(document.activeElement);
        stops[(at + (e.key === 'ArrowDown' ? 1 : -1) + stops.length) % stops.length].focus();
      } else if (e.key === 'Enter' && (e.repeat || e.target.matches('input'))) {
        if (!e.repeat && !main().disabled) finish(true); // a key still held down from the menu answers nothing
      } else return;
      e.preventDefault();
      e.stopPropagation();
    };

    function tell() {
      const at = document.activeElement;
      if (!node.contains(at)) return;
      const tick = at.matches('input[type=checkbox]');
      list.show([
        tick && ['Space', at.checked ? 'uncheck' : 'check'],
        at.matches('input') && !main().disabled && ['Enter', main().textContent],
        at.matches('.options button, .add') && ['Enter', at.textContent],
        ...(keys?.() || []),
        !at.matches('textarea') && ['↑ ↓', 'navigate'],
        ['Esc', escapes()],
      ]);
    }
    for (const type of ['focusin', 'change']) node.addEventListener(type, tell);

    function option(text, detail, on, change) {
      const row = el('label', 'row tall');
      const words = el('span', '', text);
      words.append(el('small', '', detail));
      row.append(checkbox(on, change), words);
      return row;
    }

    return {
      node, finish, option, tell,
      open(label, first) {
        finish(false);
        node.setAttribute('aria-label', label);
        node.append(legend); // under what the owner has put there
        host.hidden = false;
        node.scrollTop = 0;
        for (const part of behind) part.inert = true;
        const answer = new Promise(resolve => { settle = resolve; });
        first.focus({ preventScroll: true });
        return answer;
      },
    };
  } });
})();
