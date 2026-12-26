// The question before a switch: what to start in the terminal, and whether the
// project begins with no tabs. The answers are kept for the next time.
// Its look is that of skin/choice.js.
//
//   const ask = ui.mount('switch', host, { behind, save })
//     behind         - the other parts, out of reach while the card is open
//     save(settings) - a tick or a command changed
// An agent is a label with a tick. The command that it stands for is folded away under it.
//   await ask({ project, settings, terminals, unsaved, closed }) -> true to switch, else false
//     terminals, unsaved - what the current window has: names of terminals, a number of files
(() => {
  const { el, icon, button, define, onEscape } = globalThis.AIS.ui;
  const { program } = globalThis.AIS.model;

  const css = `
  @scope (.ui-switch) {
    :scope { position: absolute; inset: 0; z-index: 5; display: grid; place-items: center; padding: 24px;
             background: var(--ais-scrim); animation: switch-dim 200ms var(--ais-ease); }
    .card { width: min(430px, 100%); max-height: 100%; overflow: auto; padding: 20px; border-radius: 18px; background: var(--ais-bg-dialog);
            box-shadow: 0 0 0 1px var(--ais-border-dialog), var(--ais-shadow-dialog);
            animation: switch-in 320ms var(--ais-ease-spring); }
    .card > strong { display: block; font-size: 15px; font-weight: 600; letter-spacing: -.01em; }
    p { margin: 4px 0 0; font-size: 12.5px; line-height: 1.5; color: var(--muted); overflow-wrap: anywhere; }
    p.warn { color: var(--ais-warning); margin-top: 8px; }
    h3 { margin: 18px 0 4px; font-size: 11.5px; font-weight: 500; color: var(--muted); text-transform: uppercase; letter-spacing: .06em; }
    .row { display: flex; align-items: center; gap: 10px; min-height: 34px; padding: 0 6px; margin: 0 -6px; border-radius: 9px; cursor: pointer; }
    .row:hover { background: var(--ais-bg-hover); }
    .row small { display: block; color: var(--muted); font-size: 11.5px; line-height: 1.35; }
    .row.tall { padding-block: 6px; font-size: 13px; }
    .row.tall + .row.tall { margin-top: 2px; }
    input[type=checkbox] { appearance: none; flex: none; width: 17px; height: 17px; margin: 0; border-radius: 5.5px; cursor: pointer;
      border: 1.5px solid var(--ais-text-disabled); display: grid; place-items: center; transition: background-color 140ms var(--ais-ease), border-color 140ms var(--ais-ease); }
    input[type=checkbox]:checked { background: var(--ais-accent); border-color: var(--ais-accent); }
    input[type=checkbox]::before { content: ''; width: 4px; height: 8px; margin-top: -2px; border: solid var(--ais-bg-dialog); border-width: 0 2px 2px 0;
      transform: rotate(45deg) scale(0); transition: transform 180ms var(--ais-ease-spring); }
    input[type=checkbox]:checked::before { transform: rotate(45deg); }
    input[type=checkbox]:focus-visible { outline: 2px solid var(--ais-accent); outline-offset: 2px; }
    .name { flex: 1; min-height: 34px; justify-content: start; gap: 6px; font-size: 13px; text-align: left; }
    .name:enabled:hover { background: none; }
    .name span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .name svg { width: 13px; height: 13px; color: var(--muted); transition: transform 200ms var(--ais-ease-spring); }
    [data-open] .name svg { transform: rotate(180deg); }
    .fold { display: grid; grid-template-rows: 0fr; visibility: hidden;
            transition: grid-template-rows 200ms var(--ais-ease), visibility 0s 200ms; }
    [data-open] > .fold { grid-template-rows: 1fr; visibility: visible; /* at once, or it cannot take the cursor */
            transition: grid-template-rows 220ms var(--ais-ease-spring); }
    .fold > div { overflow: hidden; }
    .command { display: block; width: calc(100% - 27px); margin: 1px 0 8px 27px; padding: 7px 9px; border-radius: 8px;
      font: 12.5px/1.5 var(--ais-font-mono); font-variant-ligatures: none; background: var(--ais-bg-active); resize: none; field-sizing: content; max-height: 132px; overflow-wrap: anywhere; }
    .command:focus-visible { outline: none; box-shadow: inset 0 0 0 1.5px var(--ais-accent); }
    .drop { width: 22px; height: 22px; color: var(--muted); opacity: 0; }
    .drop svg { width: 11px; height: 11px; }
    .row:hover .drop, .drop:focus-visible { opacity: .8; }
    .add { justify-content: start; gap: 10px; min-height: 30px; padding: 0 6px; margin: 0 -6px; width: calc(100% + 12px); border-radius: 9px; font-size: 12.5px; color: var(--muted); }
    .add svg { width: 15px; height: 15px; margin: 0 1px; }
    .options { display: flex; justify-content: end; gap: 8px; margin-top: 18px; }
    .options button { min-height: 34px; padding: 6px 14px; border-radius: 10px; font-size: 13px; font-weight: 500; background: var(--ais-bg-hover); }
    .options .go { background: var(--ais-button-bg); color: var(--ais-button-fg); }
    .options .go:hover { background: var(--ais-button-bg); opacity: .9; }
    .options button:focus-visible { outline: 2px solid var(--ais-accent); outline-offset: 2px; }
    @media (prefers-reduced-motion: reduce) { :scope, .card { animation: none; } .fold, .name svg { transition: none !important; } }
  }
  @keyframes switch-dim { from { opacity: 0; } }
  @keyframes switch-in { from { opacity: 0; transform: scale(.94) translateY(8px); } }
  `;

  define('switch', { css, setup(host, { behind, save }) {
    host.hidden = true;
    let settle = null;

    function finish(answer) {
      if (!settle) return false;
      const done = settle;
      settle = null;
      host.hidden = true;
      host.replaceChildren();
      for (const part of behind) part.inert = false;
      done(answer);
      return true;
    }
    onEscape(host, () => {
      if (!document.activeElement?.closest('.ui-switch .agent[data-open]')) return finish(false);
      host.querySelector('.agent[data-open]:focus-within').close();
      return true;
    });
    host.onpointerdown = e => { if (e.target === host) finish(false); };

    function tick(on, change) {
      const box = el('input');
      box.type = 'checkbox';
      box.checked = on;
      box.onchange = () => change(box.checked);
      return box;
    }
    function option(text, detail, on, change) {
      const row = el('label', 'row tall');
      const words = el('span', '', text);
      words.append(el('small', '', detail));
      row.append(tick(on, change), words);
      return row;
    }

    return function ask({ project, settings, terminals, unsaved, closed }) {
      const card = el('div', 'card');
      card.setAttribute('role', 'alertdialog');
      card.setAttribute('aria-label', 'Switch to ' + project.name);
      const warning = el('p', 'warn');
      const warn = () => {
        const n = terminals.length;
        warning.hidden = !(n || unsaved) || settings.newWindow;
        warning.textContent = [
          n && 'This window has ' + (n === 1 ? 'a terminal' : n + ' terminals') + ' open (' + terminals.join(', ') +
            '). Switching ends ' + (n === 1 ? 'it' : 'them') + ' and what runs there.',
          unsaved && 'VS Code will ask about ' + (unsaved === 1 ? 'a file' : unsaved + ' files') + ' with unsaved changes first.',
        ].filter(Boolean).join(' ');
      };
      const go = el('button', 'go', closed ? 'Open' : 'Switch');
      const cancel = el('button', '', 'Cancel');
      go.onclick = () => finish(true);
      cancel.onclick = () => finish(false);

      const agents = el('div');
      const addAgent = el('button', 'add');
      addAgent.append(icon('plus'), 'Add a command');
      function agentRow(agent) {
        const item = el('div', 'agent');
        const row = el('div', 'row');
        const box = tick(agent.on, on => { agent.on = on; save(settings); });
        const command = el('textarea', 'command');
        command.rows = 1;
        command.value = agent.command;
        command.spellcheck = false;
        command.placeholder = 'The command, as you type it in a terminal';
        command.title = 'Enter: done · Shift+Enter: new line';
        command.setAttribute('aria-label', 'Command');
        const name = el('button', 'name');
        const label = el('span');
        name.append(label, icon('down'));
        name.onclick = () => (item.hasAttribute('data-open') ? close() : open());

        function show() {
          label.textContent = agent.name;
          name.title = agent.command;
          box.setAttribute('aria-label', 'Start ' + agent.name);
        }
        function open() {
          item.dataset.open = '';
          name.setAttribute('aria-expanded', 'true');
          command.focus();
          command.setSelectionRange(command.value.length, command.value.length);
        }
        function keep() {
          const text = command.value.trim();
          command.value = text || agent.command; // no command is no change: the ✕ is there to remove it
          if (!text || text === agent.command) return;
          agent.command = text;
          if (!agent.name) {
            const short = program(text);
            agent.name = !short || settings.agents.some(other => other.name === short) ? text : short;
            settings.agents.push(agent);
          }
          show();
          save(settings);
        }
        function close(next = box) {
          keep();
          if (!agent.command) return remove(); // added, and then left empty
          delete item.dataset.open;
          name.setAttribute('aria-expanded', 'false');
          next.focus();
        }
        function remove() {
          if (settings.agents.includes(agent)) {
            settings.agents = settings.agents.filter(other => other !== agent);
            save(settings);
          }
          item.remove();
          go.focus();
        }
        item.addEventListener('focusout', e => { if (!item.contains(e.relatedTarget)) keep(); });
        command.onkeydown = e => {
          if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
          e.preventDefault();
          e.stopPropagation();
          close(go);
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
        show();
        name.setAttribute('aria-expanded', 'false');
        return Object.assign(item, { open, close });
      }
      for (const agent of settings.agents) agent.name ||= program(agent.command);
      agents.append(...settings.agents.map(agentRow));
      addAgent.onclick = () => {
        const item = agentRow({ name: '', command: '', on: true });
        item.querySelector('.name span').textContent = 'New command';
        agents.append(item);
        item.open();
      };

      const options = el('div', 'options');
      options.append(cancel, go);
      warn();
      card.append(
        el('strong', '', (closed ? 'Open ' : 'Switch to ') + project.name + '?'), el('p', '', project.path), warning,
        el('h3', '', 'Start in the terminal'), agents, addAgent,
        el('h3', '', 'Window'),
        option('Close all open tabs', 'Start with a blank slate. Files with unsaved changes stay.', settings.clearTabs,
          on => { settings.clearTabs = on; save(settings); }),
      );
      if (!closed) {
        card.append(option('Use a new window', 'Leave the current window and its terminals as they are.', settings.newWindow,
          on => { settings.newWindow = on; save(settings); warn(); }));
      }
      card.append(options);
      card.onkeydown = e => {
        if (e.isComposing || e.ctrlKey || e.altKey || e.metaKey || e.target.matches('.command')) return;
        const stops = [...card.querySelectorAll('input[type=checkbox], .add, .go')];
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          const at = stops.indexOf(document.activeElement);
          stops[(at + (e.key === 'ArrowDown' ? 1 : -1) + stops.length) % stops.length].focus();
        } else if (e.key === 'Enter' && (e.repeat || e.target.matches('input[type=checkbox]'))) {
          if (!e.repeat) finish(true); // a key still held down from the menu answers nothing
        } else return;
        e.preventDefault();
        e.stopPropagation();
      };
      host.replaceChildren(card);
      host.hidden = false;
      for (const part of behind) part.inert = true;
      go.focus({ preventScroll: true });
      return new Promise(resolve => { settle = resolve; });
    };
  } });
})();
