// A question with a few answers, on a card over the dimmed page. Esc or a click
// beside the card gives none. The last answer has the cursor when the card opens,
// so it is the safe one, unless another is marked as the main one.
//
//   const choice = ui.mount('choice', host, { behind })
//     host   - a child of the panel; the card covers the page
//     behind - the other parts: out of reach while the card is open
//   await choice.ask({ title, lines, options }) -> the `value` of the answer, or null
//     options - [{ label, value, main? }], left to right
(() => {
  const { el, define, mount, onEscape } = globalThis.Pearl.ui;

  const css = `
  @scope (.ui-choice) {
    :scope { position: absolute; inset: 0; z-index: 5; display: grid; place-items: center; padding: 24px;
             background: var(--scrim); animation: choice-dim 200ms var(--ease); }
    .card { width: min(430px, 100%); padding: 20px; border-radius: 18px; background: var(--bg-dialog); color: var(--text);
            box-shadow: 0 0 0 1px var(--border-dialog), var(--shadow-dialog);
            animation: choice-in 320ms var(--ease-spring); }
    strong { display: block; font-size: 15px; font-weight: 600; letter-spacing: -.01em; }
    p { margin: 6px 0 0; font-size: 13px; line-height: 1.5; color: var(--muted); overflow-wrap: anywhere; }
    .options { display: flex; flex-wrap: wrap; justify-content: end; gap: 8px; margin-top: 18px; }
    button { min-height: 34px; padding: 6px 14px; border-radius: 10px; font-size: 13px; font-weight: 500;
             background: var(--button-bg); color: var(--button-fg); }
    button:enabled:hover { background: var(--button-bg); opacity: .9; }
    .options:has(.main) button:not(.main) { background: var(--bg-hover); color: var(--text); }
    button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .card > .ui-keys { margin-top: 16px; padding-top: 11px; border-top: 1px solid var(--line); }
    @media (prefers-reduced-motion: reduce) { :scope, .card { animation: none; } }
  }
  @keyframes choice-dim { from { background: transparent; } }
  @keyframes choice-in { from { opacity: 0; transform: scale(.94) translateY(8px); } }
  `;

  define('choice', {
    css,
    setup(host, { behind }) {
      const card = el('div', 'card');
      const title = el('strong'), text = el('div'), row = el('div', 'options');
      card.setAttribute('role', 'alertdialog');
      card.setAttribute('aria-modal', 'true');
      title.id = 'choice-title';
      text.id = 'choice-text';
      card.setAttribute('aria-labelledby', title.id);
      card.setAttribute('aria-describedby', text.id);
      card.append(title, text, row);
      host.append(card);
      host.hidden = true;
      let answer = null; // ends the question being asked

      function close(value) {
        if (!answer) return;
        const done = answer;
        answer = null;
        if (host.contains(document.activeElement)) document.activeElement.blur(); // or nobody hears that the keyboard is free
        host.hidden = true;
        for (const part of behind) part.inert = false;
        done(value);
      }

      const legend = card.appendChild(el('ul'));
      const keys = mount('keys', legend);
      row.addEventListener('focusin', e => keys.show([['Enter', e.target.textContent], ['← →', 'choose option'], ['Esc', 'cancel']]));

      onEscape(host, () => (answer ? 'cancel' : ''), () => close(null));
      host.onmousedown = e => e.preventDefault(); // the cursor stays on its answer
      host.onclick = e => { if (e.target === host) close(null); };
      host.onkeydown = e => {
        if (e.isComposing) return;
        e.stopPropagation(); // the keys of the page wait until the card is gone
        const buttons = [...row.children];
        const at = buttons.indexOf(document.activeElement);
        let to = null;
        if (e.key === 'ArrowLeft') to = Math.max(0, at - 1);
        else if (e.key === 'ArrowRight') to = Math.min(buttons.length - 1, at + 1);
        else if (e.key === 'Tab') to = (at + (e.shiftKey ? -1 : 1) + buttons.length) % buttons.length;
        // A key still held down from before the card opened answers nothing.
        else if (e.repeat) e.preventDefault();
        if (to === null) return;
        e.preventDefault();
        buttons[to].focus();
      };

      return {
        ask({ title: heading, lines, options }) {
          close(null);
          title.textContent = heading;
          text.replaceChildren(...lines.map(line => el('p', '', line)));
          row.replaceChildren(...options.map(({ label, value, main }) => {
            const node = el('button', main ? 'main' : '', label);
            node.onclick = () => close(value);
            return node;
          }));
          for (const part of behind) part.inert = true;
          host.hidden = false;
          return new Promise(resolve => {
            answer = resolve;
            (row.querySelector('.main') || row.lastChild).focus({ preventScroll: true });
          });
        },
      };
    },
  });
})();
