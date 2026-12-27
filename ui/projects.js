// The project card on top: the current project, and the recent ones to switch to. Typing in
// it searches all projects that VS Code remembers, and the repositories of the ticked gits.
//
//   const projects = ui.mount('projects', host, { call, notify, look, scan, configure, switchTo, make, rest })
//     look(target, mouse) - what the user is on, for the preview (preview.js)
//     scan()            - ask for all projects, and look for new ones: update() of the list follows
//     configure()       - the button beside it: which gits are searched
//     switchTo(project) - the user picked another project
//     make({ folder, name }) - the user wants a new one, there and with this name so far
//     rest()            - the element that takes the cursor afterwards
//   projects.open(tabbed)  - from the keyboard. tabbed: with Tab, and another Tab goes back (switcher.js)
//   projects.update(state)
//   projects.found({ list, git }) - all projects, and how it stands with the gits
//   projects.keys()        - for the list of keys (keys.js), or null
//   projects.reset()       - read the list of all projects again when it is needed next
(() => {
  const model = globalThis.Pearl.model;
  const { el, button, define, mount } = globalThis.Pearl.ui;
  const MAX = 50; // found by a search

  const css = `
  @scope (.ui-projects) {
    :scope { display: flex; align-items: center; gap: 6px; }
    .picker { flex: 1; }
    .state { flex: none; display: flex; align-items: center; gap: 7px; font-size: 11.5px; color: var(--muted); }
    .state i { width: 7px; height: 7px; border-radius: 50%; flex: none; background: var(--text-disabled);
               transition: background-color 200ms var(--ease); }
    .state[data-code=live] i { background: var(--success); }
    .state[data-code=cached] i { background: var(--warning); }
    .recents { max-height: min(420px, 60vh); overflow: auto; overscroll-behavior: contain; }
  }
  `;

  const STATES = {
    live: ['VS Code', 'Connected: tabs open, close and update as they do in VS Code.'],
    cached: ['VS Code (read only)', "The helper inside VS Code does not answer, so the open tabs come from VS Code's cache. Tabs can be opened but not closed. The tray icon's menu can install the helper again."],
    closed: ['VS Code is closed', 'The open tabs are those it will open with.'],
  };

  define('projects', { css, setup(host, { call, notify, look, scan, configure, switchTo, make, rest }) {
    let state = { project: null, recents: [] };
    let every = null; // all projects, read when the user starts to search them
    const forgotten = new Set();
    const pathKey = path => path.replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase();
    let open = null;
    let gits = [];
    const status = el('span', 'state'), words = el('span'); // how VS Code is
    status.append(el('i'), words);
    const picker = host.appendChild(el('div', 'picker'));
    const gear = button('Which gits the project search goes through', 'gear');
    gear.onclick = configure;
    host.append(gear);
    const switcher = mount('switcher', picker, {
      label: 'Search projects', find: () => render(), rest, extra: status,
      look: (entry, mouse) => look(entry?.key && !entry.add ? { folder: entry.key, name: entry.name } : null, mouse),
    });

    async function run(name, args) {
      notify('');
      try { return await call(name, args); } catch (error) { notify(error.message); }
    }

    function entry({ project, marks, detailMarks }) {
      if (open) project = { ...project, open: open.has(pathKey(project.path)) };
      const current = state.project && pathKey(project.path) === pathKey(state.project.path);
      return {
        key: project.path, label: (current ? 'Stay in ' : 'Switch to ') + project.name,
        name: project.name, does: state.code === 'closed' ? 'open project' : current ? 'keep current' : project.open ? 'focus window' : 'switch project', detail: project.path, marks, detailMarks, symbol: current ? 'check' : project.found ? 'branch' : 'folder', current,
        title: project.path + (project.open && !current ? '\nOpen in another window' : '') + (project.found ? '\nFound by git' : ''),
        open: () => (current && state.code !== 'closed' ? undefined : switchTo(project)),
        removeLabel: 'Remove ' + project.name + ' from the recent projects (Shift+Del)',
        remove: current || project.found ? null : async () => {
          const key = pathKey(project.path);
          forgotten.add(key);
          render();
          if (!await run('forget', { path: project.path })) {
            forgotten.delete(key);
            render();
          }
        },
      };
    }

    // For one that is not there yet. What was typed becomes its name, unless a project has that place.
    function newcomer(query) {
      // In WSL none can be made for now, so then it goes beside the last project that is not there.
      const beside = model.parent([state.project, ...state.recents].find(project => project && !model.inWsl(project.path))?.path || '');
      const at = model.proposed(query, beside), path = at && at.folder.replace(/\\+$/, '') + '\\' + at.name;
      const named = at && ![...state.recents, ...(every || [])].some(project => pathKey(project.path) === pathKey(path));
      return {
        key: 'new', label: named ? 'Make a new project ' + at.name : 'Make a new project', name: named ? 'New project ' + at.name : 'New project…',
        does: 'new project', symbol: 'plus', add: true, offer: !!named, ...(named && at.folder && { detail: path }),
        open: () => make(named ? at : { folder: beside, name: '' }),
      };
    }

    // The recent ones, or what a search finds among all of them.
    function render() {
      const { query } = switcher;
      if (query.trim() && !every) {
        every = state.recents; // until the others are here
        scan();
      }
      const kept = project => project.found || !forgotten.has(pathKey(project.path));
      const found = query.trim() ? model.projects(every.filter(kept), query).slice(0, MAX) : state.recents.filter(kept).map(project => ({ project }));
      switcher.render({
        text: state.project?.name || 'No project',
        title: state.project?.path || 'Open a project',
        none: 'No matching projects.' + (gits.some(git => git.on) ? '' : ' With the gear, git finds others on this computer.'),
        note: query.trim() && gits.some(git => git.busy) ? 'Looking for repositories…' : '',
        entries: [...found.map(entry), newcomer(query), {
          key: '', label: 'Open another folder', name: 'Open folder…', does: 'browse folder', symbol: 'folderPlus', add: true,
          async open() {
            const picked = await run('pick');
            if (picked) switchTo(picked);
          },
        }],
      });
    }

    return {
      open: switcher.open, keys: switcher.keys,
      reset() { every = null; forgotten.clear(); },
      found({ list, git }) {
        [every, gits] = [list, git];
        if (switcher.query.trim()) render();
      },
      update(next) {
        open = next.openFolders && new Set(next.openFolders.map(pathKey));
        state = next;
        [words.textContent, status.title] = STATES[state.code];
        status.dataset.code = state.code;
        render();
      },
    };
  } });
})();
