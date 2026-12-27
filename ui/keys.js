// What the keys do at this moment, as a list with bullets. It only shows them: each part knows its
// own, and says them in its keys(), beside the code that handles them.
//
//   const list = ui.mount('keys', host)     host - an <ul>
//   list.show([['Enter', 'open'], ['↑ ↓', 'navigate']])
//     A space stands between two keys that do the same. What is false is left out.
(() => {
  const { el, define } = globalThis.Pearl.ui;

  const css = `
  @scope (.ui-keys) {
    :scope { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); grid-auto-rows: 18px; gap: 2px 8px; align-content: start;
             margin: 0; padding: 0; list-style: none; font-size: 11px; line-height: 18px; color: var(--muted); }
    li { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    li:only-child { grid-column: 1 / -1; }
    li::before { content: '•'; margin-right: 6px; color: var(--text-disabled); }
    kbd { width: auto; height: 15px; padding: 0 4px; margin: 1px 3px 0 0; border-radius: 4px; font: 10px/1 var(--font); vertical-align: top; }
  }
  `;

  define('keys', { css, setup(host) {
    let shown = '';
    return {
      show(keys) {
        const list = keys.filter(Boolean), next = JSON.stringify(list);
        if (next === shown) return;
        shown = next;
        host.replaceChildren(...list.map(([names, words]) => {
          const line = el('li');
          line.append(...names.split(' ').map(name => el('kbd', '', name)), words);
          line.title = names.replace(' ', ', ') + ': ' + words;
          return line;
        }));
      },
    };
  } });
})();
