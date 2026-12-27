// The question before a switch: what to start in the terminal, and whether the
// project begins with no tabs. The answers are kept for the next time. For a new project the same
// card asks what to make as well (create.js), so there is one question and not two.
//
//   const ask = ui.mount('switch', host, { behind, save, check, browse })
//     behind         - the other parts, out of reach while the card is open
//     save(settings) - a tick or a command changed
//     check, browse  - for a new project: see create.js
//   await ask({ project, settings, terminals, unsaved, closed }) -> true to switch, else false
//     terminals, unsaved - what the current window has: names of terminals, a number of files
//   await ask({ create: { folder, name, problem? }, ... })       -> what to make, as create.js has it, else false
(() => {
  const { el, define, mount } = globalThis.Pearl.ui;
  const { program } = globalThis.Pearl.model;

  define('switch', { setup(host, { behind, save, check, browse }) {
    const card = mount('card', host, { behind, keys: () => create.keys() || commands.keys() });
    const title = el('strong'), path = el('p'), making = el('div'), warning = el('p', 'warn');
    const agents = el('div'), others = el('div'), options = el('div', 'options'), about = el('h3', '', 'Window');
    const go = el('button', 'go'), cancel = el('button', 'cancel', 'Cancel');
    go.onclick = () => card.finish(true);
    cancel.onclick = () => card.finish(false);
    options.append(cancel, go);
    card.node.append(title, path, making, warning, el('h3', '', 'Start in the terminal'), agents, about, others, options);
    const create = mount('create', making, {
      option: card.option, check, browse, save,
      ready(yes) {
        if (!yes && document.activeElement === go) create.field.focus(); // or the keyboard is nowhere
        go.disabled = !yes;
        card.tell();
      },
    });
    const commands = mount('commands', agents, {
      verb: 'Start', add: 'Add a command', hint: 'The command, as you type it in a terminal', on: true, naming: program, rest: () => (go.disabled ? create.field : go),
    });

    let refresh;
    async function ask({ project, create: given, settings, terminals, unsaved, closed }) {
      title.textContent = given ? 'New project' : (closed ? 'Open ' : 'Switch to ') + project.name + '?';
      path.textContent = given ? '' : project.path;
      path.hidden = !!given;
      making.hidden = !given;
      go.textContent = given ? 'Create' : closed ? 'Open' : 'Switch';
      go.disabled = false;
      if (given) create.show(given, settings);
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
      others.replaceChildren();
      if (!given) { // a new one has no tabs yet
        others.append(card.option('Close all open tabs', 'Start with a blank slate. Files with unsaved changes stay.', settings.clearTabs,
          on => { settings.clearTabs = on; save(settings); }));
      }
      if (!closed) {
        others.append(card.option('Use a new window', 'Leave the current window and its terminals as they are.', settings.newWindow,
          on => { settings.newWindow = on; save(settings); warn(); }));
      }
      about.hidden = !others.firstChild;
      if (!given) return card.open('Switch to ' + project.name, go);
      return await card.open('New project', create.field) && create.answer();
    }
    ask.update = state => { if (!host.hidden) refresh(state); };
    return ask;
  } });
})();
