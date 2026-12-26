// A question with a few answers, on a card over the dimmed skin. The last
// answer is the safe one: it has the cursor when the card opens, and Esc or a
// click beside the card gives it too.
//
//   ui.mount('choice', host, { behind })
//     host   - a child of the skin's positioned root, which the card covers
//     behind - the skin's other parts: out of reach while the card is open
//   ask({ title, lines, options, preview }) -> the `value` of the answer, or null
//     options - [{ label, value, danger }], left to right; the last one is the way out
//     preview(value) - the answer under the mouse or the cursor, so that the
//                      skin can show what it would do. Null for the way out.
//   dismiss() - close it, as if the way out was taken
(() => {
  const { el, define, onEscape } = globalThis.AIS.ui;

  const css = `
  @scope (.ui-choice) {
    :scope { position: absolute; inset: 0; z-index: 5; display: grid; place-items: center; padding: 24px;
             background: var(--ais-scrim); animation: choice-dim 200ms var(--ais-ease); }
    .card { width: min(430px, 100%); padding: 20px; border-radius: 18px; background: var(--ais-bg-dialog); color: var(--ais-text);
            box-shadow: 0 0 0 1px var(--ais-border-dialog), var(--ais-shadow-dialog);
            animation: choice-in 320ms var(--ais-ease-spring); }
    strong { display: block; font-size: 15px; font-weight: 600; letter-spacing: -.01em; }
    p { margin: 6px 0 0; font-size: 13px; line-height: 1.5; color: var(--muted); overflow-wrap: anywhere; }
    .options { display: flex; flex-wrap: wrap; justify-content: end; gap: 8px; margin-top: 18px; }
    button { min-height: 34px; padding: 6px 14px; border-radius: 10px; font-size: 13px; font-weight: 500; background: var(--ais-bg-hover); }
    button.danger { color: var(--ais-error); }
    button.danger:is(:hover, :focus-visible) { background: color-mix(in srgb, var(--ais-error) 16%, transparent); }
    button:not(.danger) { background: var(--ais-button-bg); color: var(--ais-button-fg); }
    button:not(.danger):hover { background: var(--ais-button-bg); opacity: .9; }
    button:focus-visible { outline: 2px solid var(--ais-accent); outline-offset: 2px; }
    button.danger:focus-visible { outline-color: var(--ais-error); }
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
        host.hidden = true;
        for (const part of behind) part.inert = false;
        done(value);
      }

      onEscape(host, () => {
        const asked = !!answer;
        close(null);
        return asked;
      });
      host.onmousedown = e => e.preventDefault(); // the cursor stays on its answer
      host.onclick = e => { if (e.target === host) close(null); };
      host.onpaste = e => e.stopPropagation();
      host.onkeydown = e => {
        if (e.isComposing) return;
        e.stopPropagation(); // the skin's own keys wait until the card is gone
        const buttons = [...row.children];
        const at = buttons.indexOf(host.getRootNode().activeElement);
        let to = null;
        if (e.key === 'ArrowLeft') to = Math.max(0, at - 1);
        else if (e.key === 'ArrowRight') to = Math.min(buttons.length - 1, at + 1);
        else if (e.key === 'Tab') to = (at + (e.shiftKey ? -1 : 1) + buttons.length) % buttons.length;
        // A key still held down from before the card opened answers nothing.
        else if (e.repeat || ((e.ctrlKey || e.metaKey) && /^[so]$/i.test(e.key))) e.preventDefault();
        if (to === null) return;
        e.preventDefault();
        buttons[to].focus();
      };

      return {
        ask({ title: heading, lines, options, preview = () => {} }) {
          close(null);
          title.textContent = heading;
          text.replaceChildren(...lines.map(line => el('p', '', line)));
          const last = options.length - 1;
          const show = () => {
            if (!answer) return; // the mouse "leaves" a button as the card goes away
            const buttons = [...row.children];
            const hovered = buttons.findIndex(node => node.matches(':hover'));
            const at = hovered >= 0 ? hovered : buttons.indexOf(host.getRootNode().activeElement);
            preview(at < 0 || at === last ? null : options[at].value);
          };
          row.replaceChildren(...options.map(({ label, value, danger }, i) => {
            const node = el('button', danger ? 'danger' : '', label);
            node.onclick = () => close(i === last ? null : value);
            node.onpointerenter = node.onpointerleave = node.onfocus = show;
            return node;
          }));
          for (const part of behind) part.inert = true;
          host.hidden = false;
          return new Promise(resolve => {
            answer = resolve;
            row.children[last].focus({ preventScroll: true });
          });
        },
        dismiss: () => close(null),
      };
    },
  });
})();
