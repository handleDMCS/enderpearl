// What the switch card asks of a project that is yet to be made: its name, the folder it goes in, and
// what it begins with. The ticks are kept for the next time. Nothing is made here.
//
//   const create = ui.mount('create', host, { option, check, browse, save, ready })
//     option          - makes a row with a tick (card.js)
//     check({ folder, name }) -> { path, git } or { problem }: whether it can go there. git: "free",
//                       "inside" a repository already, or "none" that works there
//     browse(folder) -> the folder that the user has chosen instead, as { path }, or null
//     save(settings)  - a tick changed
//     ready(yes)      - whether it can be made as it stands
//   create.show({ folder, name, problem? }, settings)   problem - why it could not be made just now
//   create.answer() -> { folder, name, init, readme }
//   create.field    - takes the cursor first
//   create.keys()   - what the keys do in a part that has its own, or null
(() => {
  const { el, button, define } = globalThis.Pearl.ui;
  const { join } = globalThis.Pearl.model;
  const WAIT = 120; // ms after the last letter
  const GIT = { free: 'Make it a repository', inside: 'In a repository already', none: 'No git works here' };

  const css = `
  @scope (.ui-create) {
    .place { min-height: 19px; }
    .place.error { color: var(--error); }
    .field { display: flex; align-items: center; gap: 10px; margin-top: 8px; font-size: 13px; }
    .field:nth-child(2) { margin-top: 14px; }
    .field > span { flex: none; width: 42px; color: var(--muted); }
    .field input { flex: 1; height: 34px; padding: 0 10px; border-radius: 8px; background: var(--bg-hover); }
    .field input:focus { box-shadow: inset 0 0 0 1.5px var(--accent); }
    .field input:focus-visible { outline: none; }
    .ticks { display: grid; grid-template-columns: 1fr 1fr; gap: 0 18px; margin-top: 12px; }
    .ticks .row.tall + .row.tall { margin-top: 0; }
    .row:has(:disabled) { cursor: default; color: var(--muted); }
    .row :disabled { opacity: .5; cursor: default; }
  }
  `;

  define('create', { css, setup(host, { option, check, browse, save, ready }) {
    const place = el('p', 'place');
    place.setAttribute('role', 'status');
    function row(label) {
      const line = el('label', 'field'), field = el('input');
      field.setAttribute('aria-label', label === 'In' ? 'Folder' : label);
      field.spellcheck = false;
      field.autocomplete = 'off';
      field.oninput = () => changed(WAIT);
      line.append(el('span', '', label), field);
      host.append(line);
      return field;
    }
    host.append(place);
    const name = row('Name'), folder = row('In');
    const other = button('Choose another folder', 'folder');
    folder.after(other);
    const ticks = host.appendChild(el('div', 'ticks'));
    let settings = {}, init, readme;
    let failed = '', serial = 0, timer = 0;

    function say(text, error) {
      place.textContent = text;
      place.classList.toggle('error', !!error);
    }
    // Where git cannot start, its tick is empty, but what the user wants elsewhere is kept.
    function git(state) {
      if (state !== 'free' && document.activeElement === init) name.focus();
      init.disabled = state !== 'free';
      init.checked = !init.disabled && settings.gitInit;
      init.parentNode.querySelector('small').textContent = GIT[state];
    }
    // Whether it can go there is for the program to say. An answer that comes late is about another name.
    function look(wait) {
      const asked = ++serial, wanted = { folder: folder.value.trim(), name: name.value.trim() };
      const missing = !wanted.name ? 'Type a name for it.' : !wanted.folder ? 'Choose the folder it goes in.' : '';
      clearTimeout(timer);
      say(failed || missing || join(wanted.folder, wanted.name), failed);
      ready(!missing);
      if (missing) return;
      timer = setTimeout(async () => {
        const { problem, path, git: state } = await check(wanted).catch(error => ({ problem: error.message }));
        if (asked !== serial) return;
        say(problem || failed || path, problem || failed);
        if (state) git(state);
        ready(!problem);
      }, wait);
    }
    function changed(wait = 0) {
      failed = '';
      look(wait);
    }
    other.onclick = async () => {
      const picked = await browse(folder.value.trim());
      if (picked) {
        folder.value = picked.path;
        changed();
      }
      name.focus();
    };

    return {
      field: name,
      keys: () => (document.activeElement === other ? [['Enter', 'choose folder']] : null),
      answer: () => ({ folder: folder.value.trim(), name: name.value.trim(), init: init.checked, readme: readme.checked }),
      show(given, next) {
        settings = next;
        const tick = (text, detail, key) => {
          const line = option(text, detail, settings[key], on => {
            settings[key] = on;
            save(settings);
            changed();
          });
          ticks.append(line);
          return line.querySelector('input');
        };
        ticks.replaceChildren();
        init = tick('git init', GIT.free, 'gitInit');
        readme = tick('README.md', 'With the name as its title', 'readme');
        [name.value, folder.value] = [given.name || '', given.folder || ''];
        failed = given.problem || '';
        look(0);
      },
    };
  } });
})();
