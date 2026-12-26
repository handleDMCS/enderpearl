// Discard: a delete button that asks once before it deletes, in its own place.
// What it deletes cannot be brought back, so one click never does it.
//
//   const discard = ui.mount('discard', host, { label, question, run, rest })
//     label      - accessible name of the button ("Delete prompt and response")
//     question() - what it asks, as text
//     run()      - delete; the button shows that it is working until this settles
//     rest()     - takes the cursor back when the user decides against it
//
//   discard.show({ id, hidden, disabled, title })
//                      id - what would be deleted. A question about another id is withdrawn.
//   discard.ask()    - from the keyboard: put the question, with the cursor on its answer.
//                      False when there is nothing to delete.
(() => {
  const { el, icon, button, define, onEscape } = globalThis.AIS.ui;

  const css = `
  @scope (.ui-discard) {
    :scope { display: flex; align-items: center; flex: 0 1 auto; }
    .tool:enabled:is(:hover, :focus-visible) { color: var(--ais-error); background: color-mix(in srgb, var(--ais-error) 12%, transparent); }
    .confirm { display: flex; align-items: center; gap: 4px; padding: 0 3px 0 11px; height: 30px; font-size: 12.5px;
                border-radius: 9px; background: color-mix(in srgb, var(--ais-error) 10%, transparent);
                animation: discard-in 180ms var(--ais-ease-spring); }
    .confirm > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-right: 6px; }
    .confirm button { flex: none; height: 24px; padding: 0 9px; border-radius: 6px; }
    .yes { color: var(--ais-error); font-weight: 600; }
    .yes:enabled:hover { background: color-mix(in srgb, var(--ais-error) 16%, transparent); }
    .confirm .loading { border-color: var(--ais-error); border-right-color: transparent; margin-right: 8px; }
    @media (prefers-reduced-motion: reduce) { .confirm { animation: none; } }
  }
  @keyframes discard-in { from { opacity: 0; transform: translateX(6px); } }
  `;

  define('discard', {
    css,
    setup(host, { label, question, run, rest }) {
      const open = button(label, 'trash');
      const box = el('div', 'confirm');
      box.setAttribute('role', 'group');
      box.setAttribute('aria-label', label);
      const text = el('span');
      const yes = el('button', 'yes', 'Delete');
      const no = el('button', '', 'Cancel');
      const spinner = el('span', 'loading');
      box.append(text, spinner, yes, no);
      host.append(open, box);
      let shown, state = 'idle';

      function set(next) {
        state = next;
        box.hidden = next === 'idle';
        yes.hidden = no.hidden = next === 'running';
        spinner.hidden = next !== 'running';
        if (next !== 'idle') text.textContent = next === 'running' ? 'Deleting…' : question();
        text.title = text.textContent;
        // The cursor leaves the button before it is hidden: hiding it first counts as leaving the host.
        if (next === 'asking') yes.focus({ preventScroll: true });
        open.hidden = next !== 'idle';
      }
      function ask() {
        if (state !== 'idle' || open.disabled || host.hidden) return false;
        set('asking');
        return true;
      }
      function withdraw() {
        const here = host.contains(host.getRootNode().activeElement);
        set('idle');
        if (here) rest?.();
      }
      open.onclick = ask;
      no.onclick = withdraw;
      yes.onclick = async () => {
        if (state !== 'asking') return;
        set('running');
        try { await run(); } finally { set('idle'); }
      };
      onEscape(host, () => {
        if (state !== 'asking') return false;
        withdraw();
        return true;
      });
      host.addEventListener('focusout', e => {
        if (state === 'asking' && !host.contains(e.relatedTarget)) set('idle');
      });
      set('idle');

      return {
        ask,
        show({ id, hidden = false, disabled = false, title = '' }) {
          if (id !== shown && state === 'asking') set('idle');
          shown = id;
          host.hidden = hidden && state !== 'running';
          open.disabled = disabled;
          open.title = title || label;
        },
      };
    },
  });
})();
