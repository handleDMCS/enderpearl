// A list of commands with ticks, on a card (card.js). Each is a label with a tick; what it stands
// for is folded away under it, and can be edited there. The user can add others and remove them.
//
//   const commands = ui.mount('commands', host, { verb, add, hint, on, naming, about, rest })
//     verb         - what the tick does, for its accessible name: "Start" claude
//     add          - the button for another one
//     hint         - shown in a command that is empty
//     on           - is a new one ticked?
//     naming(text) - the label of a command that has none
//     about(entry) - optional: a small line under the label, as text or { text, error }
//     rest()       - takes the cursor after Enter in a command, and when one is removed
//   commands.show(list, change)  - [{ name, command, on }]. change(list, entry): the user changed this one
//   commands.describe()          - the lines of about() are other ones now
//   commands.keys()              - what the keys do on the entry that has the keyboard, or null
(() => {
  const { el, icon, button, checkbox, define, onEscape } = globalThis.Pearl.ui;

  const css = `
  @scope (.ui-commands) {
    .name { flex: 1; min-height: 34px; justify-content: start; gap: 6px; font-size: 13px; text-align: left; }
    .name:enabled:hover { background: none; }
    .name > span { display: block; padding: 4px 0; }
    .name b { display: block; font-weight: inherit; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .name small.error { color: var(--error); overflow-wrap: anywhere; }
    .name svg { width: 13px; height: 13px; color: var(--muted); transition: transform 200ms var(--ease-spring); }
    [data-open] .name svg { transform: rotate(180deg); }
    .fold { display: grid; grid-template-rows: 0fr; visibility: hidden;
            transition: grid-template-rows 200ms var(--ease), visibility 0s 200ms; }
    [data-open] > .fold { grid-template-rows: 1fr; visibility: visible; /* at once, or it cannot take the cursor */
            transition: grid-template-rows 220ms var(--ease-spring); }
    .fold > div { overflow: hidden; }
    .command { display: block; width: calc(100% - 27px); margin: 1px 0 8px 27px; padding: 7px 9px; border-radius: 8px;
      font: 12.5px/1.5 var(--font-mono); font-variant-ligatures: none; background: var(--bg-active); resize: none; field-sizing: content; max-height: 132px; overflow-wrap: anywhere; }
    .command:focus-visible { outline: none; box-shadow: inset 0 0 0 1.5px var(--accent); }
    .drop { width: 22px; height: 22px; flex: none; color: var(--muted); opacity: 0; }
    .drop svg { width: 11px; height: 11px; }
    .row:hover .drop, .drop:focus-visible { opacity: .8; }
    .add { justify-content: start; gap: 10px; min-height: 30px; padding: 0 6px; margin: 0 -6px; width: calc(100% + 12px); border-radius: 9px; font-size: 12.5px; color: var(--muted); }
    .add svg { width: 15px; height: 15px; margin: 0 1px; }
    @media (prefers-reduced-motion: reduce) { .fold, .name svg { transition: none !important; } }
  }
  `;

  define('commands', { css, setup(host, { verb, add, hint, on, naming, about, rest }) {
    const items = el('div'), plus = el('button', 'add');
    plus.append(icon('plus'), add);
    host.append(items, plus);
    let list = [], change = () => {};

    function draw(entry) {
      const item = el('div', 'item');
      const row = el('div', 'row');
      const box = checkbox(entry.on, on => {
        entry.on = on;
        if (list.includes(entry)) change(list, entry);
      });
      const command = el('textarea', 'command');
      command.rows = 1;
      command.value = entry.command;
      command.spellcheck = false;
      command.placeholder = hint;
      command.title = 'Enter: done · Shift+Enter: new line';
      command.setAttribute('aria-label', 'Command');
      const name = el('button', 'name');
      const words = el('span'), label = el('b', '', 'New command'), line = el('small');
      words.append(label, line);
      name.append(words, icon('down'));
      name.onclick = () => (item.hasAttribute('data-open') ? close() : open());

      function show() {
        label.textContent = entry.name;
        name.title = entry.command;
        box.setAttribute('aria-label', verb + ' ' + entry.name);
      }
      function describe() {
        const told = (entry.command && about?.(entry)) || '';
        line.textContent = told.text ?? told;
        line.classList.toggle('error', !!told.error);
        line.hidden = !line.textContent;
      }
      function open() {
        item.dataset.open = '';
        name.setAttribute('aria-expanded', 'true');
        command.focus();
        command.setSelectionRange(command.value.length, command.value.length);
      }
      function keep() {
        const text = command.value.trim();
        command.value = text || entry.command; // no command is no change: the ✕ is there to remove it
        if (!text || text === entry.command) return;
        entry.command = text;
        if (!entry.name) {
          const short = naming(text);
          entry.name = !short || list.some(other => other.name === short) ? text : short;
          list = [...list, entry];
        }
        show();
        change(list, entry);
        describe();
      }
      function close(next = box) {
        keep();
        if (!entry.command) return remove(); // added, and then left empty
        delete item.dataset.open;
        name.setAttribute('aria-expanded', 'false');
        next.focus();
      }
      function remove() {
        if (list.includes(entry)) {
          list = list.filter(other => other !== entry);
          change(list, entry);
        }
        item.remove();
        rest().focus();
      }
      item.addEventListener('focusout', e => { if (!item.contains(e.relatedTarget)) keep(); });
      command.onkeydown = e => {
        if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
        e.preventDefault();
        e.stopPropagation();
        close(rest());
      };
      box.onkeydown = e => {
        if (e.key !== 'ArrowRight' || e.ctrlKey || e.shiftKey || e.altKey || e.metaKey) return;
        e.preventDefault();
        open();
      };
      const drop = button('Remove this command', 'close', 'drop');
      drop.onclick = remove;
      row.append(box, name, drop);
      const fold = el('div', 'fold');
      fold.append(el('div'));
      fold.firstChild.append(command);
      item.append(row, fold);
      if (entry.command) show();
      describe();
      name.setAttribute('aria-expanded', 'false');
      return Object.assign(item, { open, close, describe });
    }
    plus.onclick = () => {
      const item = draw({ name: '', command: '', on });
      items.append(item);
      item.open();
    };

    // Esc folds the command that is being edited, and keeps it.
    const edited = () => items.querySelector('.item[data-open]:focus-within');
    onEscape(host, () => (edited() ? 'save & back' : ''), () => edited().close());

    return {
      keys() {
        const at = document.activeElement;
        if (!items.contains(at)) return null;
        if (at.matches('textarea')) return [['Enter', 'save'], ['Shift+Enter', 'new line']];
        return [at.matches('input') ? ['→', 'edit command'] : ['Enter', at.matches('.name') ? 'edit command' : 'remove command']];
      },
      show(next, changed) {
        for (const entry of next) entry.name ||= naming(entry.command);
        [list, change] = [next, changed];
        items.replaceChildren(...list.map(draw));
      },
      describe() { for (const item of items.children) item.describe(); },
    };
  } });
})();
