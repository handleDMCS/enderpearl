// The gits of this computer, each with a tick. The search of the projects goes through the
// repositories of those that are ticked. None is at first, and one that is not is never started
// for a search: the one in WSL would bring up a virtual machine that takes gigabytes of memory.
//
//   const gits = ui.mount('gits', host, { behind, save, scan })
//     save(settings) - resolves once a tick or a command is kept
//     scan(which)    - look for repositories. '': only tell how it stands, 'due': where that was
//                      long ago or never, 'all': with every ticked git
//   await gits.open(settings)
//   gits.update(sources)  - how it stands with each: [{ command, wsl, count, scanned, busy, error }]
(() => {
  const { el, define, mount, windows } = globalThis.Pearl.ui;

  define('gits', { setup(host, { behind, save, scan }) {
    const card = mount('card', host, { behind, keys: () => commands.keys() });
    const list = el('div'), options = el('div', 'options');
    const again = el('button', '', 'Scan now'), done = el('button', 'go', 'Done');
    again.onclick = () => scan('all');
    done.onclick = () => card.finish(true);
    options.append(again, done);
    card.node.append(
      el('strong', '', 'Find projects with git'),
      el('p', '', 'The search of the projects also finds every repository that a ticked git can see. A git without a tick is never started for it.'),
      el('h3', '', 'Gits on this computer'), list, options,
    );
    let settings = { git: [] }, sources = [];

    const commands = mount('commands', list, {
      verb: 'Search', add: 'Add a git', hint: windows ? 'wsl -d Debian git, or "D:\\my git\\git.exe"' : '"/opt/my git/bin/git"', on: false, naming: text => text, rest: () => done,
      about(entry) {
        const { wsl, count, scanned, busy, error } = sources.find(source => source.command === entry.command) || {};
        const found = count + (count === 1 ? ' repository' : ' repositories');
        if (!entry.on) return wsl ? 'A scan starts WSL, which takes memory' : 'Not searched';
        if (error) return { text: error, error: true };
        if (busy) return 'Scanning… ' + (count ? found : '');
        if (!scanned) return 'Not scanned yet';
        return found + (wsl ? ' · scanned again only while WSL runs, or now' : '');
      },
    });

    function update(next) {
      sources = next;
      again.disabled = !settings.git.some(git => git.on) || sources.some(source => source.busy);
      commands.describe();
    }

    return {
      update,
      open(next) {
        settings = next;
        commands.show(settings.git, async git => {
          settings.git = git;
          update(sources);
          if (await save(settings)) scan('due');
        });
        update(sources);
        scan('');
        return card.open('Find projects with git', list.querySelector('input') || done);
      },
    };
  } });
})();
