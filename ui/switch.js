// The question before a switch: what to start in the terminal, and whether the
// project begins with no tabs. The answers are kept for the next time.
//
//   const ask = ui.mount('switch', host, { behind, save })
//     behind         - the other parts, out of reach while the card is open
//     save(settings) - a tick or a command changed
//   await ask({ project, settings, terminals, unsaved, closed }) -> true to switch, else false
//     terminals, unsaved - what the current window has: names of terminals, a number of files
(() => {
  const { el, checkbox, define, mount } = globalThis.Pearl.ui;
  const { program } = globalThis.Pearl.model;

  define('switch', { setup(host, { behind, save }) {
    const card = mount('card', host, { behind, keys: () => commands.keys() });
    const title = el('strong'), path = el('p'), warning = el('p', 'warn');
    const agents = el('div'), others = el('div'), options = el('div', 'options');
    const go = el('button', 'go'), cancel = el('button', 'cancel', 'Cancel');
    go.onclick = () => card.finish(true);
    cancel.onclick = () => card.finish(false);
    options.append(cancel, go);
    card.node.append(title, path, warning, el('h3', '', 'Start in the terminal'), agents, el('h3', '', 'Window'), others, options);
    const commands = mount('commands', agents, {
      verb: 'Start', add: 'Add a command', hint: 'The command, as you type it in a terminal', on: true, naming: program, rest: () => go,
    });

    function option(text, detail, on, change) {
      const row = el('label', 'row tall');
      const words = el('span', '', text);
      words.append(el('small', '', detail));
      row.append(checkbox(on, change), words);
      return row;
    }

    let refresh;
    function ask({ project, settings, terminals, unsaved, closed }) {
      title.textContent = (closed ? 'Open ' : 'Switch to ') + project.name + '?';
      path.textContent = project.path;
      go.textContent = closed ? 'Open' : 'Switch';
      const warn = () => {
        const n = terminals.length;
        warning.hidden = !(n || unsaved) || settings.newWindow;
        warning.textContent = [
          n && 'This window has ' + (n === 1 ? 'a terminal' : n + ' terminals') + ' open (' + terminals.join(', ') +
            '). Switching ends ' + (n === 1 ? 'it' : 'them') + ' and what runs there.',
          unsaved && 'VS Code will ask about ' + (unsaved === 1 ? 'a file' : unsaved + ' files') + ' with unsaved changes first.',
        ].filter(Boolean).join(' ');
      };
      refresh = state => {
        terminals = state.terminals;
        unsaved = state.tabs.filter(tab => tab.dirty).length;
        warn();
      };
      warn();
      commands.show(settings.agents, list => {
        settings.agents = list;
        save(settings);
      });
      others.replaceChildren(option('Close all open tabs', 'Start with a blank slate. Files with unsaved changes stay.', settings.clearTabs,
        on => { settings.clearTabs = on; save(settings); }));
      if (!closed) {
        others.append(option('Use a new window', 'Leave the current window and its terminals as they are.', settings.newWindow,
          on => { settings.newWindow = on; save(settings); warn(); }));
      }
      return card.open('Switch to ' + project.name, go);
    }
    ask.update = state => { if (!host.hidden) refresh(state); };
    return ask;
  } });
})();
