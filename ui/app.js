// The overlay and the line to the program (src/main.rs). The program says when
// to open and what is there; the panels ask it for everything else.
(() => {
  const { el, mount, escape } = globalThis.AIS.ui;
  const CLOSE_MS = 260;

  // Requests go out as { id, name, args }. ender.reply() and ender.emit() bring back
  // the answers and the news.
  const waiting = new Map();
  let serial = 0;
  function call(name, args = {}) {
    return new Promise((resolve, reject) => {
      waiting.set(++serial, { resolve, reject });
      window.ipc.postMessage(JSON.stringify({ id: serial, name, args }));
    });
  }

  const body = document.body;
  const behind = document.querySelector('.behind');
  const page = document.querySelector('.panel');
  const rail = page.appendChild(el('nav'));
  const main = page.appendChild(el('main'));
  const panel = main.appendChild(el('section'));
  const notice = main.appendChild(el('div', 'notice'));
  notice.setAttribute('role', 'alert');
  const card = page.appendChild(el('div'));
  const sureHost = page.appendChild(el('div'));
  const notify = message => { notice.textContent = message; };

  let state = null, isOpen = false, closing = 0;
  const parts = [rail, main];
  const sure = mount('choice', sureHost, { behind: parts });
  const ask = mount('switch', card, { behind: parts, save: settings => call('settings', settings).catch(error => notify(error.message)) });
  const tabs = mount('tabs', rail, { call, notify });
  const repository = mount('repository', panel, {
    call, notify, switchTo,
    sure: async question => (await sure.ask({ title: question, lines: [], options: [{ label: 'Open', value: true }, { label: 'Cancel', value: false }] })) === true,
  });

  async function switchTo(project) {
    notify('');
    // Already open in another window: go there. Nothing starts and nothing closes.
    const there = project.open && project.path !== state.project?.path;
    if (!there) {
      const yes = await ask({ project, settings: state.settings, terminals: state.terminals, unsaved: state.tabs.filter(tab => tab.dirty).length, closed: state.code === 'closed' });
      if (!yes) return repository.focus();
    }
    try {
      await call('switch', { path: project.path });
    } catch (error) {
      notify(error.message);
      repository.focus();
    }
  }

  function open(next) {
    clearTimeout(closing);
    isOpen = true;
    state = next;
    document.documentElement.style.colorScheme = next.dark ? 'dark' : 'light';
    escapeAll();
    notify('');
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
    repository.focus();
  }
  // Cards and menus that were open when enderpearl was left.
  function escapeAll() {
    for (let i = 0; i < 9 && escape(document.body); i++);
  }

  // The program has given the keyboard back already: what is left is to fade out.
  function leave() {
    if (!isOpen) return;
    isOpen = false;
    document.activeElement.blur(); // a command that is being typed is kept
    delete body.dataset.open;
    clearTimeout(closing);
    closing = setTimeout(() => {
      behind.replaceChildren();
      call('hidden');
    }, CLOSE_MS);
  }

  window.addEventListener('keydown', e => {
    if (!isOpen || e.isComposing) return;
    const ctrl = e.ctrlKey && !e.altKey && !e.metaKey;
    const key = e.key.toLowerCase();
    const carded = !card.hidden || !sureHost.hidden;
    if (e.key === 'Escape') {
      if (!e.repeat && !escape(document.body)) call('leave');
    } else if (carded) return;
    else if (ctrl && !e.shiftKey && key === 'n') repository.startCreate();
    else if (ctrl && !e.shiftKey && (key === 'p' || key === 'f')) repository.searchPaths();
    else if (ctrl && e.shiftKey && key === 'f') repository.searchText();
    else if (ctrl && !e.shiftKey && key === 'r') repository.reload();
    else if (e.key === 'Tab' && e.shiftKey && !ctrl) rail.contains(document.activeElement) ? repository.focus() : tabs.focus();
    else if (rail.contains(e.target) && e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.altKey && !e.metaKey) return repository.focus(); // the letter lands there
    else return;
    e.preventDefault();
    e.stopPropagation();
  }, true);
  // Alt alone and F10 would wake the menu of the window, which has none, and it would eat the next key.
  for (const type of ['keydown', 'keyup']) {
    window.addEventListener(type, e => { if (e.key === 'Alt' || e.key === 'F10') e.preventDefault(); }, true);
  }
  // A click beside the panel leaves, as it does for the menu of the skin.
  document.querySelector('.scrim').addEventListener('mousedown', () => call('leave'));
  document.addEventListener('contextmenu', e => e.preventDefault());
  // Whatever loses the keyboard, by going away for example, hands it to the search.
  document.addEventListener('focusout', () => setTimeout(() => {
    if (isOpen && document.activeElement === body && !main.inert) repository.focus();
  }));

  const news = {
    open, leave,
    state(next) {
      if (!state) return;
      state = { ...state, ...next };
      tabs.update(state);
      repository.update(state);
    },
    files: () => repository.reload(),
    hits: data => repository.hits(data),
    notice: notify,
  };
  globalThis.ender = {
    reply(id, ok, value) {
      const { resolve, reject } = waiting.get(id) || {};
      waiting.delete(id);
      if (ok) resolve?.(value);
      else reject?.(Error(value));
    },
    emit: (name, data) => news[name](data),
  };
  call('ready');
})();
