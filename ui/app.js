// The overlay and the line to the program (src/main.rs). The program says when
// to open and what is there; the panels ask it for everything else.
(() => {
  const { el, mount, escape, escapes } = globalThis.Pearl.ui;
  const CLOSE_MS = 260;

  // Requests go out as { id, name, args, project }. ender.reply() and ender.emit() bring back
  // the answers and the news.
  const waiting = new Map();
  let serial = 0;
  function call(name, args = {}) {
    return new Promise((resolve, reject) => {
      waiting.set(++serial, { resolve, reject, session, name });
      window.ipc.postMessage(JSON.stringify({ id: serial, name, args, project: state?.project?.path }));
    });
  }

  const body = document.body;
  const behind = document.querySelector('.behind');
  const page = document.querySelector('.panel');
  // In the middle the projects, the search and the open tabs. The repository pops out on the right
  // of it, and the preview on the left.
  const main = page.appendChild(el('main'));
  const history = main.appendChild(el('div', 'history'));
  const field = main.appendChild(el('div'));
  const rail = main.appendChild(el('nav'));
  const notice = main.appendChild(el('div', 'notice'));
  notice.setAttribute('role', 'alert');
  const side = page.appendChild(el('aside'));
  const left = page.appendChild(el('section'));
  const card = page.appendChild(el('div'));
  const gitCard = page.appendChild(el('div'));
  const sureHost = page.appendChild(el('div'));
  const notify = message => { notice.textContent = message; };

  let state = null, isOpen = false, closing = 0;
  const parts = [main, side, left];
  const { look, ...preview } = mount('preview', left, { call });
  const sure = mount('choice', sureHost, { behind: parts });
  // True once they are kept.
  let saved = Promise.resolve(true), session = 0;
  function save(settings) {
    const snapshot = structuredClone(settings);
    saved = saved.then(() => call('settings', snapshot)).catch(error => notify(error.message));
    return saved;
  }
  const ask = mount('switch', card, {
    behind: parts, save, check: place => call('room', place), browse: folder => call('pick', { folder }).catch(() => null),
  });
  const gits = mount('gits', gitCard, { behind: parts, save, scan });
  const projects = mount('projects', history, {
    call, notify, look, switchTo, make, scan: () => scan('due'), rest: () => search.field,
    configure: () => gits.open(state.settings).then(() => search.focus()),
  });
  const tabs = mount('tabs', rail, { call, notify, look, claim: () => repository.clear(), above: () => search.focus() });
  const repository = mount('repository', side, {
    call, notify, field, look, claim: tabs.clear, above: projects.open, below: () => { if (state.tabs.length) tabs.focus(true); },
    sure: async question => (await sure.ask({ title: question, lines: [], options: [{ label: 'Open', value: true }, { label: 'Cancel', value: false }] })) === true,
  });
  const { search } = repository;
  const mainKeys = mount('keys', main.appendChild(el('ul')));
  const sideKeys = mount('keys', side.appendChild(el('ul')));

  // All projects. A scan for repositories tells of more while it runs, and that news can overtake
  // the answer, which is the older one then.
  let heard = 0;
  function hear(data) {
    heard++;
    projects.found(data);
    gits.update(data.git);
  }
  async function scan(which) {
    const before = heard;
    try {
      const data = await call('projects', { scan: which });
      if (heard === before) hear(data);
    } catch (error) { notify(error.message); }
  }

  // A folder that was no project before: does git start there, too? True, false, or null: not at all.
  const askInit = ({ name, path }) => sure.ask({
    title: 'Start git in ' + name + '?',
    lines: [path, 'This folder is new to VS Code and in no repository yet. "git init" makes it one. It changes no file of yours.'],
    options: [{ label: 'Cancel', value: null }, { label: 'Open without git', value: false }, { label: 'git init', value: true, main: true }],
  });

  // What the card has to know of the window that a switch leaves.
  const leaving = () => ({ settings: state.settings, terminals: state.terminals, unsaved: state.tabs.filter(tab => tab.dirty).length, closed: state.code === 'closed' });

  // A new project: one card asks for all of it. When it cannot be made, the card comes back with the
  // reason, and with what the user has filled in.
  async function make(given) {
    const current = session;
    notify('');
    let project = null;
    while (!project) {
      const wanted = await ask({ create: given, ...leaving() });
      if (!wanted) return search.focus();
      if (!await saved && current === session && !await save(state.settings)) return search.focus();
      if (current !== session) return;
      try { project = await call('make', wanted); } catch (error) { given = { ...wanted, problem: error.message }; }
    }
    try { await call('switch', { path: project.path }); } catch (error) {
      notify(error.message);
      search.focus();
    }
  }

  async function switchTo(project) {
    const current = session;
    notify('');
    let init = false;
    // Already open in another window: go there. Nothing starts and nothing closes.
    const there = project.open && project.path !== state.project?.path;
    if (!there) {
      const fresh = call('fresh', { path: project.path }).catch(() => false);
      const yes = await ask({ project, ...leaving() });
      if (!yes) return search.focus();
      if (!await saved && current === session && !await save(state.settings)) return search.focus();
      const first = await fresh;
      if (current !== session) return;
      if (first) init = await askInit(project);
      if (init === null) return search.focus();
    }
    try {
      if (init) await call('init', { path: project.path });
      if (current === session) await call('switch', { path: project.path, ...(there && { focusOnly: true }) });
    } catch (error) {
      notify(error.message);
      search.focus();
    }
  }

  // Esc, when nothing is open: in words, and to do it. In the search the text goes first. Then nothing
  // is selected any more, and the keyboard is in the search again. From there it leaves.
  function back() {
    const at = document.activeElement, selected = tabs.selected || repository.selected;
    if (at === search.field && search.query) return { what: 'clear search', leave: search.clear };
    if (!selected && (at === search.field || !page.contains(at))) return { what: 'close enderpearl', leave: () => call('leave') };
    return {
      what: selected ? 'clear selection' : 'back to search',
      leave() {
        tabs.clear();
        repository.clear();
        search.focus();
      },
    };
  }

  // Shift+Tab: from the search to the open tabs, to the repository, and back.
  function nextPart() {
    const at = document.activeElement;
    if (side.contains(at)) search.focus();
    else if (!rail.contains(at)) tabs.focus();
    else if (side.hidden) search.focus();
    else repository.focus();
  }

  // Where the keyboard begins: in the search, or in the projects while VS Code has no tab open. From
  // there Tab goes to the search.
  function begin() {
    search.focus();
    if (state.code === 'closed' || !state.tabs.length) projects.open(true);
  }

  function open(next) {
    session++;
    clearTimeout(closing);
    isOpen = true;
    state = next;
    document.documentElement.style.colorScheme = next.dark ? 'dark' : 'light';
    escapeAll();
    notify('');
    side.hidden = !next.project;
    preview.open(next);
    projects.reset();
    projects.update(next);
    tabs.open(next);
    repository.open(next);
    behind.replaceChildren();
    delete behind.dataset.ready;
    if (next.shot) {
      const picture = el('img');
      picture.onload = () => { if (behind.contains(picture)) behind.dataset.ready = ''; };
      picture.src = 'shot.bmp?' + next.shot;
      behind.append(picture);
    }
    void page.offsetWidth; // apply the starting styles before animating
    body.dataset.open = '';
    begin();
  }
  // Cards and menus that were open when enderpearl was left.
  function escapeAll() {
    for (let i = 0; i < 9 && escape(); i++);
  }

  // The program has given the keyboard back already: what is left is to fade out.
  function leave() {
    if (!isOpen) return;
    isOpen = false;
    session++;
    repository.leave();
    document.activeElement.blur(); // a command that is being typed is kept
    delete body.dataset.open;
    clearTimeout(closing);
    closing = setTimeout(() => {
      behind.replaceChildren();
      call('hidden');
    }, CLOSE_MS);
  }

  const carded = () => [card, gitCard, sureHost].some(host => !host.hidden);
  window.addEventListener('keydown', e => {
    if (!isOpen || e.isComposing) return;
    const ctrl = e.ctrlKey && !e.altKey && !e.metaKey;
    const key = e.key.toLowerCase();
    if (e.key === 'Escape') {
      if (!e.repeat && !escape()) back().leave();
    } else if (carded()) return;
    else if (ctrl && !e.shiftKey && key === 'n') repository.startCreate();
    else if (ctrl && !e.shiftKey && key === 'p') search.turn('paths');
    else if (ctrl && !e.shiftKey && key === 'f') search.turn('text');
    else if (ctrl && !e.shiftKey && key === 'r') repository.reload();
    else if (e.key === 'Tab' && e.shiftKey && !ctrl) nextPart();
    else if (!e.target.matches('input') && e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.altKey && !e.metaKey) return search.focus(); // the letter lands there
    else return;
    e.preventDefault();
    e.stopPropagation();
  }, true);
  // Alt alone and F10 would wake the menu of the window, which has none, and it would eat the next key.
  for (const type of ['keydown', 'keyup']) {
    window.addEventListener(type, e => { if (e.key === 'Alt' || e.key === 'F10') e.preventDefault(); }, true);
  }
  // A click beside the panel leaves.
  document.querySelector('.scrim').addEventListener('mousedown', () => call('leave'));
  document.addEventListener('contextmenu', e => e.preventDefault());
  page.addEventListener('paste', e => {
    if (carded() || e.target.matches('input, textarea')) return;
    e.preventDefault();
    search.type(e.clipboardData.getData('text/plain').replace(/\s+/g, ' ').trim());
  });
  // Whatever loses the keyboard, by going away for example, hands it to the search.
  document.addEventListener('focusout', () => setTimeout(() => {
    if (isOpen && document.activeElement === body && !main.inert) search.focus();
  }));

  // At the bottom of each panel: what the keys do right now. The panel with the keyboard has the
  // list, the other one says how to come there. Behind a card there is none: the card has its own.
  function legend() {
    const at = document.activeElement, there = side.contains(at);
    if (carded()) return [mainKeys, sideKeys].forEach(list => list.show([]));
    const keys = [
      ...(projects.keys() || repository.searchKeys() || tabs.keys() || repository.keys()
        || (at.matches('button') ? [['Enter', at.textContent || at.getAttribute('aria-label')?.replace(/\s*\([^)]*\)$/, '') || 'activate']] : [])),
      ['Esc', escapes() || back().what],
    ];
    mainKeys.show(there ? [['Shift+Tab', 'focus search']] : keys);
    sideKeys.show(there ? keys : [['Shift+Tab', rail.contains(at) ? 'focus repository' : 'press twice to focus repository']]);
  }
  // Read again after anything that can change it. A menu that unfolds under the mouse ends in a transition.
  let due = 0;
  function changed() {
    due ||= requestAnimationFrame(() => {
      due = 0;
      if (isOpen) legend();
    });
  }
  for (const type of ['keydown', 'input', 'focusin', 'focusout', 'pointerdown', 'pointerup', 'click', 'transitionend']) {
    window.addEventListener(type, changed, true);
  }
  window.addEventListener('pointermove', e => { if (e.buttons) changed(); }, true); // a marquee

  const news = {
    open, leave,
    state(next) {
      if (!isOpen || (next.revision != null && next.revision <= state.revision)) return;
      const other = 'project' in next && next.project?.path !== state.project?.path;
      const tabsChanged = other || (next.code && next.code !== state.code)
        || (next.tabs && JSON.stringify(next.tabs) !== JSON.stringify(state.tabs));
      state = { ...state, ...next };
      side.hidden = !state.project;
      projects.update(state);
      ask.update(state);
      if (other) {
        session++;
        escapeAll();
        preview.open(state);
        tabs.open(state);
        repository.open(state);
        begin();
      } else if (tabsChanged) {
        preview.update(state);
        tabs.update(state);
        repository.update(state);
      }
    },
    files(changes) {
      if (!isOpen || !state.project || (changes?.root && changes.root !== state.project.path)) return;
      preview.changed(changes?.paths || []);
      repository.changed(changes?.tree ?? true);
    },
    hits: data => repository.hits(data),
    projects: hear,
    notice: notify,
  };
  globalThis.ender = {
    reply(id, ok, value) {
      const { resolve, reject, session: from, name } = waiting.get(id) || {};
      waiting.delete(id);
      if (from !== session && name !== 'settings') return;
      if (ok) resolve?.(value);
      else reject?.(Error(value));
      changed();
    },
    emit(name, data) {
      news[name](data);
      changed();
    },
  };
  call('ready');
})();
