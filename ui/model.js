// Paths, trees, search and selections: pure functions, run by Node in the tests.
(() => {
  // The same order as VS Code's Explorer: folders first, numbers by value.
  const { compare } = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

  // The folder tree of a path list, folders first. A path that ends in "/" is a
  // folder with nothing in it. A node is { name, path, children }, where
  // children is null for a file.
  function build(paths) {
    const top = new Map();
    for (const path of paths) {
      let branch = top;
      for (let at = 0; ;) {
        const slash = path.indexOf('/', at);
        if (slash < 0) {
          const name = path.slice(at);
          if (name && !branch.get(name)?.children) branch.set(name, { name, path, children: null });
          break;
        }
        const name = path.slice(at, slash);
        let node = branch.get(name);
        if (!node?.children) branch.set(name, node = { name, path: path.slice(0, slash), children: new Map() });
        branch = node.children;
        at = slash + 1;
      }
    }
    const order = (a, b) => Number(!!b.children) - Number(!!a.children) || compare(a.name, b.name);
    const sort = branch => [...branch.values()].map(node => {
      if (node.children) node.children = sort(node.children);
      return node;
    }).sort(order);
    return sort(top);
  }

  const ancestors = path => {
    const result = [];
    for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) result.push(path.slice(0, i));
    return result;
  };

  // Case folding that keeps every character where it was: an offset in the
  // folded text is the same offset in the original.
  function fold(text) {
    if (!/[^\0-\x7f]/.test(text)) return text.toLowerCase();
    let folded = '';
    for (const char of text) {
      const other = char.toUpperCase().toLowerCase();
      folded += other.length === char.length ? other : char;
    }
    return folded;
  }

  // A query is literal text, where "*" stands for any text inside one path
  // component (it never crosses a slash): "result/*.png" is the PNG files in
  // result. Returns the literal pieces around the stars, folded.
  const pieces = query => fold(query.trim()).split(/\*+/);

  // Every occurrence of the pieces in a folded text, as { start, end, spans },
  // where spans are the ranges the literal pieces cover. From each start the
  // occurrence ends as late as it can. No backtracking: a piece in the middle
  // goes to the first place it fits (a later place never allows more, since the
  // star before and after it stay inside one component), and the last piece to
  // the last place it fits. A leading star starts at the start of a component.
  function occurrences(text, parts) {
    const found = [];
    const first = parts[0], last = parts.length - 1;
    const component = at => {
      const slash = text.indexOf('/', at);
      return slash < 0 ? text.length : slash;
    };
    const from = start => {
      let end = start + first.length;
      const spans = first ? [[start, end]] : [];
      for (let i = 1; i <= last; i++) {
        const part = parts[i], limit = component(end); // the star stops at the next slash
        if (!part) {
          end = limit; // a trailing star
          break;
        }
        const at = i < last ? text.indexOf(part, end) : text.lastIndexOf(part, limit);
        if (at < end || at > limit) return;
        spans.push([at, end = at + part.length]);
      }
      found.push({ start, end, spans });
    };
    if (first) for (let at = text.indexOf(first); at >= 0; at = text.indexOf(first, at + 1)) from(at);
    else for (let at = 0; at >= 0; at = text.indexOf('/', at) + 1 || -1) from(at);
    return found;
  }

  // Where the query's literal text lies in its last occurrence in `text`.
  const spans = (text, query) => (query.trim() ? occurrences(fold(text), pieces(query)).at(-1)?.spans || [] : []);

  // A node matches when an occurrence of the query reaches into its own name,
  // or into the slash before it: "src" finds the folder, "src/" its children.
  // The search tree shows the matches and their ancestors, nothing else, and is
  // never folded, so every leaf in it is a match. It ignores `open` entirely.
  function rows(nodes, query = '', open = () => true) {
    const term = query.trim();
    const result = [];
    if (!term) {
      (function walk(nodes, depth) {
        for (const { name, path, children } of nodes) {
          const unfolded = !!children && open(path);
          result.push({ name, path, depth, directory: !!children, open: unfolded });
          if (unfolded) walk(children, depth + 1);
        }
      })(nodes, 0);
      return result;
    }
    // Every occurrence counts, overlapping ones too: "lib/lib" occurs twice in
    // "lib/lib/lib.js", and only the second reaches the file's name.
    const parts = pieces(term);
    const ancestors = [];
    // Clip each piece of an occurrence to a label, so "lib/ap" lights up both the folder and the file.
    const mark = (row, from, to) => {
      const offset = row.path.length - row.name.length;
      const start = Math.max(0, from - offset), end = Math.min(row.name.length, to - offset);
      if (end > start) row.marks.set(start, Math.max(end, row.marks.get(start) || 0));
    };
    (function walk(nodes, depth) {
      let found = false;
      for (const node of nodes) {
        const { name, path, children } = node;
        const at = result.length;
        const row = { name, path, depth, directory: !!children, open: false, fixed: true, marks: new Map() };
        result.push(row);
        ancestors.push(row);
        const inner = !!children && walk(children, depth + 1);
        ancestors.pop();
        const own = path.length - name.length - 1;
        const hits = occurrences(node.folded ??= fold(path), parts).filter(hit => hit.end > own);
        for (const hit of hits) {
          for (const [start, end] of hit.spans) {
            mark(row, start, end);
            for (const parent of ancestors) mark(parent, start, end);
          }
        }
        // For completions: is this row a match itself (not just an ancestor of
        // one), and does the path start with the query, that same occurrence
        // being one that reaches the name?
        row.hit = hits.length > 0;
        row.prefix = hits.some(hit => hit.start === 0);
        if (inner || hits.length) {
          row.open = inner;
          found = true;
        } else result.length = at;
      }
      return found;
    })(nodes, 0);
    return result;
  }

  // Complete one path component at a time, from the rows of the search tree
  // for the same query. Prefer paths that start with the query, then any match.
  // The tree decides what matches (row.hit, row.prefix), so the two cannot disagree.
  function completions(rows, query) {
    if (!query.trim()) return [];
    const prefixes = [], matches = [];
    for (const { path, directory, hit, prefix } of rows) {
      if (hit) (prefix ? prefixes : matches).push(path + (directory ? '/' : ''));
    }
    const choices = prefixes.length ? prefixes : matches;
    if (choices.length === 1 && choices[0] === query) return [];
    return choices;
  }

  // The start all choices share, when it says more than the query; else ''.
  function shared(choices, query) {
    if (choices.length < 2) return '';
    let common = choices[0];
    for (const choice of choices) {
      while (common && !choice.startsWith(common)) common = common.slice(0, -1);
      if (!common) break;
    }
    // It replaces the query, so it must still hold all of it, stars included:
    // "result/*.png" is not completed to "result/", which would list every file there.
    const holds = occurrences(fold(common), pieces(query)).length > 0;
    return common !== query && holds && !choices.includes(common) ? common : '';
  }

  // The files that a search tree has found, the best first: those whose own name fits the
  // query best, the shorter path on a tie, and then as they stand in the tree.
  function ranked(rows, query) {
    const wanted = fold(query.trim()).split('/').at(-1);
    const score = ({ name, path }) => {
      const own = fold(name);
      const rank = own === wanted ? 0 : own.replace(/\.[^.]*$/, '') === wanted ? 1 : own.startsWith(wanted) ? 2 : own.includes(wanted) ? 3 : 4;
      return rank * 10_000 + Math.min(path.length, 9999);
    };
    return rows.filter(row => row.hit && !row.directory).map(row => [score(row), row]).sort(([a], [b]) => a - b).map(([, row]) => row);
  }

  // What a query would create: { path, directory }, or null when it is no usable
  // path or already exists. `exists` holds every file and folder, folded.
  function creatable(query, exists) {
    const text = query.trim().replace(/\\/g, '/').replace(/^\.?\/+/, '');
    const directory = text.endsWith('/');
    const path = text.replace(/\/+$/, '');
    if (!path || /[<>:"|?*\0-\x1f]/.test(path)) return null;
    if (path.split('/').some(part => !part || /[. ]$/.test(part))) return null; // also "." and ".."
    return exists.has(fold(path)) ? null : { path, directory };
  }

  const inWsl = path => /^\\\\wsl(\.localhost|\$)\\/i.test(path);

  // A path of Linux: /home/me, or ~ for the user's own folder. The others are paths of Windows.
  const isUnix = path => /^[/~]/.test(path);
  // Something in a folder. path: with "/" between the parts, or a name.
  const join = (folder, path) => (isUnix(folder) ? folder.replace(/\/+$/, '') + '/' + path : folder.replace(/[\\/]+$/, '') + '\\' + path.replaceAll('/', '\\'));
  // A path as it can be compared. Windows takes large and small letters for the same.
  const pathKey = path => (isUnix(path) ? path.replace(/\/+$/, '') : path.replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase());

  // The folder around a folder. That of a drive, or of a share on the network, is itself.
  function parent(path) {
    if (isUnix(path)) return path.replace(/\/+$/, '').replace(/\/[^/]*$/, '') || (path[0] === '/' ? '/' : path);
    const root = /^(?:[a-z]:\\|\\\\[^\\]+\\[^\\]+)/i.exec(path)?.[0] ?? '';
    const up = path.replace(/\\+$/, '').replace(/\\[^\\]*$/, '');
    return up.length > root.length ? up : root;
  }

  // The new project that a query names: { folder, name }, or null when it is no name for a folder.
  // It goes beside the others, unless the query is a full path.
  function proposed(query, beside) {
    const [, folder, name] = /^([a-z]:[\\/](?:.*[\\/])?|~?\/(?:.*\/)?)?([^\\/]+)[\\/]?$/i.exec(query.trim()) || [];
    if (!name || name === '~' || !creatable(name, new Set())) return null;
    return { folder: folder ? parent(isUnix(folder) ? folder.replace(/\/+/g, '/') + name : folder.replace(/[\\/]+/g, '\\') + name) : beside, name };
  }

  // The selected files, and the folders selected as a whole (they end in "/").
  // Each belongs to the one gesture that added it: a later marquee over it does
  // not take it away from the earlier one.
  class Selection {
    paths = new Set();
    events = [];

    get files() { return [...this.paths].filter(path => !path.endsWith('/')); }

    add(paths) {
      const added = new Set();
      for (const path of paths) {
        if (this.paths.has(path)) continue;
        this.paths.add(path);
        added.add(path);
      }
      if (added.size) this.events.unshift(added);
    }

    // A folder is no longer whole once something in it is taken out.
    remove(paths) {
      for (const path of [...paths]) {
        this.paths.delete(path);
        for (const folder of ancestors(path)) this.paths.delete(folder + '/');
      }
      this.retain(this.paths);
    }

    retain(known) {
      for (const event of this.events) {
        for (const path of event) {
          if (!known.has(path)) {
            event.delete(path);
            this.paths.delete(path);
          }
        }
      }
      this.events = this.events.filter(event => event.size);
    }

    clear() {
      this.paths.clear();
      this.events = [];
    }

    // What to delete: whole folders, and the files that are in none of them.
    targets() {
      const covered = path => ancestors(path.replace(/\/$/, '')).some(folder => this.paths.has(folder + '/'));
      return [...this.paths].filter(path => !covered(path)).map(path => path.replace(/\/$/, ''));
    }
  }

  // The rows of a full-text search: the files with their folders, as in the
  // search for paths, and under each file its matching lines, unless folded(file).
  function found(files, folded = () => false) {
    const byPath = new Map(files.map(file => [file.path, file]));
    const result = [];
    for (const row of rows(build(byPath.keys()))) {
      const file = byPath.get(row.path);
      if (!file) {
        result.push({ ...row, open: false, fixed: true, hit: false });
        continue;
      }
      const open = !folded(file);
      result.push({ ...row, open, folds: true, hit: true, count: file.matches.length, first: file.matches[0] });
      for (const match of open ? file.matches : []) {
        result.push({ ...match, path: row.path, name: match.text, depth: row.depth + 1, marks: match.spans, match: true });
      }
    }
    return result;
  }

  // The label of a command that was given none: the program that it starts.
  function program(command) {
    const [, quoted, single, word] = /^&?\s*(?:"([^"]+)"|'([^']+)'|(\S*))/.exec(command.trim());
    return (quoted || single || word).split(/[\\/]/).at(-1).replace(/\.(exe|cmd|bat|ps1)$/i, '');
  }

  // The projects that a query names, the best first: those whose name starts with it, then those
  // whose name has it, then those whose path has it. In each group the order stays.
  function projects(list, query) {
    const found = list.flatMap(project => {
      const term = isUnix(project.path) ? query.trim() : query.trim().replaceAll('/', '\\');
      const marks = spans(project.name, term);
      const detailMarks = marks.length ? [] : spans(project.path, term);
      if (!marks.length && !detailMarks.length) return [];
      return [{ project, marks, detailMarks, rank: !marks.length ? 2 : fold(project.name).startsWith(pieces(term)[0]) ? 0 : 1 }];
    });
    return found.sort((a, b) => a.rank - b.rank);
  }

  // Where the matches lie in the line itself, for a match whose text was cut and shows them elsewhere.
  function place({ column, spans }, length) {
    const by = column - spans[0][0];
    return spans.map(([start, end]) => [start + by, Math.min(end + by, length)]).filter(([start, end]) => start < end);
  }

  // The text of a line of Markdown as [{ text, style? }], where style is code, strong or em.
  // Pictures are dropped, and of links and HTML only the words are left.
  function inline(line) {
    const codes = [];
    const rest = line.replace(/(`+)(.+?)\1(?!`)/g, (_, ticks, code) => '\0' + (codes.push(code.trim()) - 1) + '\0')
      .replace(/!\[[^\]]*\](\([^)]*\)|\[[^\]]*\])/g, '')
      .replace(/\[([^[\]]*)\](\([^)]*\)|\[[^\]]*\])/g, '$1')
      .replace(/<(https?:[^>\s]+)>/g, '$1')
      .replace(/<\/?[a-z][^>]*>/gi, '');
    const parts = [];
    const plain = text => text.replace(/\\([\\`*_{}[\]()#+\-.!<>|])/g, '$1').replace(/&(nbsp|amp|lt|gt|quot|#39);/g, (_, name) => ({ nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"' })[name] ?? "'");
    (function walk(text, style) {
      for (const piece of text.split(/(\0\d+\0|\*\*.+?\*\*|(?<!\w)__.+?__(?!\w)|(?<![\w*])\*[^*\s][^*]*\*(?![\w*])|(?<!\w)_[^_\s][^_]*_(?!\w))/)) {
        const code = /^\0(\d+)\0$/.exec(piece), strong = /^(\*\*|__)(.+)\1$/.exec(piece), em = /^([*_])(.+)\1$/.exec(piece);
        if (code) parts.push({ text: codes[code[1]], style: 'code' });
        else if (strong) walk(strong[2], 'strong');
        else if (em) walk(em[2], style || 'em');
        else if (piece) parts.push(style ? { text: plain(piece), style } : { text: plain(piece) });
      }
    })(rest);
    return parts.some(({ text }) => text.trim()) ? parts : [];
  }

  // The start of a README, as the blocks that a small preview can show: { type, parts }, where type is
  // h1 to h6, p, li (with its depth and mark) or quote; { type: 'code', text }; { type: 'table', rows }.
  // No full Markdown: what it does not know, it shows as text. Badges, pictures and comments are dropped.
  function readme(source, most = 60) {
    const lines = source.replace(/\r\n?/g, '\n').replace(/^---\n[^]*?\n---\n/, '').replace(/<!--[^]*?-->/g, '').split('\n');
    const blocks = [];
    let open = null; // the block that the next line can go on with
    const start = (type, text, more) => blocks.push(open = { type, text, ...more });
    for (let i = 0; i < lines.length && blocks.length <= most * 2; i++) {
      const line = lines[i];
      const fence = /^(\s*)(`{3,}|~{3,})/.exec(line);
      if (fence) {
        const code = [];
        while (++i < lines.length && !lines[i].trim().startsWith(fence[2])) code.push(lines[i].startsWith(fence[1]) ? lines[i].slice(fence[1].length) : lines[i]);
        start('code', code.join('\n'));
        open = null;
        continue;
      }
      const heading = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line), item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
      const quote = /^\s*>\s?(.*)$/.exec(line), under = /^ {0,3}(=+|-+)\s*$/.exec(line);
      if (!line.trim()) {
        if (open?.type === 'code') open.text += '\n';
        else if (open?.type !== 'li') open = null; // what is indented after an item belongs to it, and is no code
        else open.gap = true;
      } else if (open?.type === 'p' && under) {
        open.type = under[1][0] === '=' ? 'h1' : 'h2';
        open = null;
      } else if (/^ {0,3}([-*_])(\s*\1){2,}\s*$/.test(line) || /^ {0,3}\[[^\]]+\]:\s/.test(line)) open = null; // a rule, or the address of a link
      else if (heading) {
        start('h' + heading[1].length, heading[2]);
        open = null;
      } else if (/^( {4}|\t)/.test(line) && (!open || open.type === 'code')) {
        const text = line.replace(/^( {4}|\t)/, '');
        if (open) open.text += '\n' + text;
        else start('code', text);
      } else if (item) {
        const depth = Math.min(3, Math.floor(item[1].replaceAll('\t', '    ').length / 2));
        const task = /^\[([ xX])\]\s+/.exec(item[3]);
        start('li', task ? item[3].slice(task[0].length) : item[3], { depth, mark: task ? (task[1] === ' ' ? '☐' : '☑') : /\d/.test(item[2]) ? item[2] : '•' });
      } else if (/^\s*\|.*\|\s*$/.test(line)) {
        if (/^[\s|:-]+$/.test(line)) continue; // the line under the head
        if (open?.type !== 'table') start('table', '', { rows: [] });
        open.rows.push(line.trim().slice(1, -1).split(/(?<!\\)\|/).map(cell => cell.trim()));
      } else if (quote) {
        const text = quote[1].replace(/^\[!\w+\]\s*$/, '');
        if (open?.type === 'quote') open.text = (open.text + ' ' + text).trim();
        else start('quote', text);
      } else if (open && open.type !== 'code' && open.type !== 'table' && !open.gap) open.text += ' ' + line.trim();
      else start('p', line.trim());
    }
    const shown = blocks.flatMap(({ type, text, rows, depth, mark }) => {
      if (type === 'code') return text.trim() ? [{ type, text: text.replace(/^\n+|\s+$/g, '') }] : [];
      if (type === 'table') return [{ type, rows: rows.map(cells => cells.map(inline)) }];
      const parts = inline(text);
      if (!parts.length) return [];
      const html = type === 'p' && /^\s*<h([1-6])\b/i.exec(text);
      return [{ type: html ? 'h' + html[1] : type, parts, ...(type === 'li' && { depth, mark }) }];
    });
    return { blocks: shown.slice(0, most), more: shown.length > most };
  }

  const model = {
    build, ancestors, rows, completions, shared, spans, occurrences, pieces, fold, ranked, creatable, inWsl, isUnix, join, pathKey, parent, proposed, found, program, projects,
    place, readme, Selection,
  };
  if (typeof module === 'object') module.exports = model;
  else globalThis.Pearl.model = model;
})();
