// Vim-style modal editing over plain text. Nothing here touches the page: the
// host supplies the text and selection and carries out the changes, so the
// whole engine can be tested without a browser (see test/vim.test.js).
//
// host: text(), selection() → {start, end}, select(start, end),
//       checkpoint(), edit(text, caret), endGroup(), undo(), redo(),
//       moveLine(dir) → new offset or null, halfPage() → line count,
//       copy(str), command(name), status()

const PAIRS = { "(": "()", ")": "()", b: "()", "[": "[]", "]": "[]", "{": "{}", "}": "{}", B: "{}", "<": "<>", ">": "<>" };
const QUOTES = ['"', "'", "`"];
const COMMANDS = {
  w: "w", write: "w", q: "q", quit: "q", "q!": "q!", "quit!": "q!",
  wq: "wq", x: "x", xit: "x",
};
// Without a vimrc, searches ignore case unless the pattern has a capital.
const defaults = () => ({
  maps: { n: [], v: [], i: [] },
  options: { ignorecase: true, smartcase: true },
});

export function createVim(host) {
  let mode = "normal"; // normal | insert | visual | vline
  let anchor = 0;
  let head = 0;
  let pending = ""; // keys of the command typed so far
  let line = null; // the ":" or "/" command line being typed
  let message = "";
  let register = { text: "", linewise: false };
  let lastFind = null; // for ; and ,
  let lastSearch = null; // { pattern, dir }
  let column = null; // remembered column for up/down
  let change = null; // for "."
  let insert = null; // { keys, at, before } while in insert mode
  let replaying = false;
  let config = defaults();
  let typed = []; // keys waiting to see whether they complete a mapping

  // ---------- Text helpers ----------

  const T = () => host.text();
  const lineStart = (p) => T().lastIndexOf("\n", p - 1) + 1;
  const lineStartAt = (p) => (p <= 0 ? 0 : lineStart(p));
  const lineEnd = (p) => {
    const i = T().indexOf("\n", p);
    return i < 0 ? T().length : i;
  };
  const isLow = (p) => /[\udc00-\udfff]/.test(T()[p] || "");
  /** Keep a normal-mode cursor on a character (never on the newline). */
  const clamp = (p) => {
    p = Math.max(0, Math.min(p, T().length));
    const a = lineStartAt(p);
    const b = lineEnd(p);
    if (p >= b) p = Math.max(a, b - 1);
    return isLow(p) ? p - 1 : p;
  };
  const next = (p) => p + (isLow(p + 1) ? 2 : 1);
  const prev = (p) => p - (isLow(p - 1) ? 2 : 1);
  const firstNonBlank = (p) => {
    let i = lineStartAt(p);
    const e = lineEnd(i);
    while (i < e && /[ \t]/.test(T()[i])) i++;
    return i;
  };
  const lineNumber = (p) => T().slice(0, p).split("\n").length; // 1-based
  const lastLine = () => {
    const lines = T().split("\n");
    return Math.max(1, lines.length - (lines.length > 1 && lines.at(-1) === "" ? 1 : 0));
  };
  const startOfLine = (n) => {
    let p = 0;
    for (let i = 1; i < n; i++) {
      const j = T().indexOf("\n", p);
      if (j < 0) break;
      p = j + 1;
    }
    return p;
  };

  const kind = (ch, big) => {
    if (ch === undefined || /\s/.test(ch)) return 0;
    return big || /[\p{L}\p{N}_]/u.test(ch) ? 1 : 2;
  };
  const emptyLine = (p) => T()[p] === "\n" && (p === 0 || T()[p - 1] === "\n");

  function wordForward(p, big) {
    const t = T();
    const k = kind(t[p], big);
    if (k) while (p < t.length && kind(t[p], big) === k) p++;
    else if (emptyLine(p)) p++;
    while (p < t.length && !kind(t[p], big) && !emptyLine(p)) p++;
    return p;
  }
  function wordBack(p, big) {
    const t = T();
    p--;
    while (p > 0 && !kind(t[p], big) && !emptyLine(p)) p--;
    const k = kind(t[p], big);
    if (k) while (p > 0 && kind(t[p - 1], big) === k) p--;
    return Math.max(0, p);
  }
  function wordEnd(p, big) {
    const t = T();
    p++;
    while (p < t.length && !kind(t[p], big)) p++;
    const k = kind(t[p], big);
    while (p + 1 < t.length && kind(t[p + 1], big) === k) p++;
    return Math.min(p, Math.max(0, t.length - 1));
  }

  function findChar(cmd, ch, from, count) {
    const t = T();
    const forward = cmd === "f" || cmd === "t";
    let p = from;
    for (let i = 0; i < count; i++) {
      p = forward ? t.indexOf(ch, p + 1) : p > 0 ? t.lastIndexOf(ch, p - 1) : -1;
      if (p < lineStartAt(from) || p > lineEnd(from) || p < 0) return null;
    }
    if (cmd === "t") p--;
    if (cmd === "T") p++;
    return p;
  }

  function paragraph(p, dir) {
    const lines = T().split("\n");
    let n = lineNumber(p) - 1 + dir;
    while (n > 0 && n < lines.length - 1 && lines[n].trim() === "") n += dir;
    while (n > 0 && n < lines.length - 1 && lines[n].trim() !== "") n += dir;
    return startOfLine(Math.max(0, Math.min(n, lines.length - 1)) + 1);
  }

  /** The range a text object like "iw" or 'a"' covers, or null. */
  function textObject(around, what) {
    const t = T();
    if (what === "w" || what === "W") {
      const big = what === "W";
      const k = kind(t[head], big);
      const same = (ch) => ch !== "\n" && ch !== undefined && kind(ch, big) === k;
      let a = head;
      let b = head;
      while (a > 0 && same(t[a - 1])) a--;
      while (same(t[b])) b++;
      if (around) {
        const before = b;
        while (t[b] === " " || t[b] === "\t") b++;
        if (b === before) while (t[a - 1] === " " || t[a - 1] === "\t") a--;
      }
      return [a, b];
    }
    if (QUOTES.includes(what)) {
      const s = lineStartAt(head);
      const marks = [];
      for (let i = s; i < lineEnd(head); i++) if (t[i] === what && t[i - 1] !== "\\") marks.push(i);
      for (let i = 0; i + 1 < marks.length; i += 2) {
        if (marks[i + 1] >= head) return around ? [marks[i], marks[i + 1] + 1] : [marks[i] + 1, marks[i + 1]];
      }
      return null;
    }
    const pair = PAIRS[what];
    if (!pair) return null;
    const [open, close] = pair;
    let a = -1;
    for (let i = head, depth = 0; i >= 0; i--) {
      if (t[i] === close && i !== head) depth++;
      else if (t[i] === open) {
        if (!depth) { a = i; break; }
        depth--;
      }
    }
    if (a < 0) return null;
    for (let i = a + 1, depth = 0; i < t.length; i++) {
      if (t[i] === open) depth++;
      else if (t[i] === close) {
        if (!depth) return around ? [a, i + 1] : [a + 1, i];
        depth--;
      }
    }
    return null;
  }

  function searchFrom(pattern, dir, from) {
    const { ignorecase, smartcase } = config.options;
    const fold = ignorecase && !(smartcase && pattern !== pattern.toLowerCase());
    const hay = fold ? T().toLowerCase() : T();
    const needle = fold ? pattern.toLowerCase() : pattern;
    if (dir > 0) {
      const i = hay.indexOf(needle, from + 1);
      return i >= 0 ? i : hay.indexOf(needle);
    }
    const i = from > 0 ? hay.lastIndexOf(needle, from - 1) : -1;
    return i >= 0 ? i : hay.lastIndexOf(needle);
  }

  // ---------- Motions ----------
  // Each returns { pos, type } where type is "excl", "incl" or "line".

  function motion(key, arg, count, given, operating) {
    const t = T();
    let p = head;
    const excl = (pos) => ({ pos, type: "excl" });
    const incl = (pos) => ({ pos, type: "incl" });
    const linewise = (n) => ({ pos: startOfLine(Math.max(1, Math.min(n, lastLine()))), type: "line" });
    const repeat = (fn) => {
      for (let i = 0; i < count; i++) p = fn(p);
      return p;
    };

    switch (key) {
      case "h": return excl(repeat((q) => (q > lineStartAt(q) ? prev(q) : q)));
      case "l": return excl(repeat((q) => (q < lineEnd(q) ? next(q) : q)));
      case "j": case "k": {
        const n = lineNumber(head) + (key === "j" ? count : -count);
        const to = linewise(n);
        column ??= head - lineStartAt(head);
        to.pos = Math.min(to.pos + column, Math.max(to.pos, lineEnd(to.pos) - 1));
        to.vertical = true;
        return to;
      }
      case "w": case "W": {
        const big = key === "W";
        let last = p;
        for (let i = 0; i < count; i++) { last = p; p = wordForward(p, big); }
        // "dw" on the last word of a line stops there rather than joining lines.
        if (operating && lineStartAt(p) > lineStartAt(last) && !emptyLine(last)) p = lineEnd(last);
        return excl(p);
      }
      case "b": case "B": return excl(repeat((q) => wordBack(q, key === "B")));
      case "e": case "E": return incl(repeat((q) => wordEnd(q, key === "E")));
      case "0": return excl(lineStartAt(p));
      case "^": case "_": return excl(firstNonBlank(p));
      case "$": {
        for (let i = 1; i < count; i++) p = Math.min(t.length, lineEnd(p) + 1);
        column = Infinity;
        return { pos: Math.max(lineStartAt(p), lineEnd(p) - 1), type: "incl", vertical: true };
      }
      case "gg": return linewise(given ? count : 1);
      case "G": return linewise(given ? count : lastLine());
      case "{": return excl(repeat((q) => paragraph(q, -1)));
      case "}": return excl(repeat((q) => paragraph(q, 1)));
      case "f": case "F": case "t": case "T": {
        lastFind = { key, arg };
        const at = findChar(key, arg, p, count);
        return at === null ? null : (key === "f" || key === "t" ? incl(at) : excl(at));
      }
      case ";": case ",": {
        if (!lastFind) return null;
        const flip = { f: "F", F: "f", t: "T", T: "t" };
        const k = key === ";" ? lastFind.key : flip[lastFind.key];
        const at = findChar(k, lastFind.arg, p, count);
        return at === null ? null : (k === "f" || k === "t" ? incl(at) : excl(at));
      }
      case "%": {
        const e = lineEnd(p);
        let i = p;
        while (i < e && !"()[]{}".includes(t[i])) i++;
        if (i >= e) return null;
        const pair = PAIRS[t[i]];
        const forward = t[i] === pair[0];
        for (let j = i, depth = 0; j >= 0 && j < t.length; j += forward ? 1 : -1) {
          if (t[j] === t[i]) depth++;
          else if (t[j] === pair[forward ? 1 : 0] && !--depth) return incl(j);
        }
        return null;
      }
      case "n": case "N": {
        if (!lastSearch) return null;
        const dir = key === "n" ? lastSearch.dir : -lastSearch.dir;
        for (let i = 0; i < count; i++) {
          const at = searchFrom(lastSearch.pattern, dir, p);
          if (at < 0) return null;
          p = at;
        }
        return excl(p);
      }
      default: return null;
    }
  }

  // ---------- Changes ----------

  function put(p) {
    head = anchor = clamp(p);
    host.select(head, head);
  }

  function replace(a, b, str, caret) {
    host.checkpoint();
    const t = T();
    host.edit(t.slice(0, a) + str + t.slice(b), caret);
    host.endGroup();
  }

  function startInsert(at, keys) {
    host.checkpoint(); // typing until Esc is one undo step
    mode = "insert";
    anchor = head = at;
    host.select(at, at);
    insert = { keys, at, before: T().slice(0, at) };
  }

  function yank(text, linewise) {
    register = { text, linewise };
    if (!replaying) host.copy(text);
  }

  /** Apply d, c, y, > or < to the range [a, b) (or to whole lines). */
  function operate(op, a, b, linewise, keys) {
    const t = T();
    if (linewise) {
      a = lineStartAt(a);
      b = lineEnd(b);
    }
    if (op === ">" || op === "<") {
      a = lineStartAt(a);
      b = lineEnd(b);
      const out = t.slice(a, b).split("\n")
        .map((l) => (op === ">" ? (l ? indentUnit() + l : l) : outdent(l)))
        .join("\n");
      replace(a, b, out, a);
      put(firstNonBlank(a));
      return true;
    }
    yank(t.slice(a, b) + (linewise ? "\n" : ""), linewise);
    if (op === "y") {
      put(linewise ? Math.min(head, a + (head - lineStartAt(head))) : a);
      return false;
    }
    if (op === "c") {
      host.checkpoint();
      const indent = linewise ? t.slice(a, b).match(/^[ \t]*/)[0] : "";
      host.edit(t.slice(0, a) + indent + t.slice(b), a + indent.length);
      startInsert(a + indent.length, keys);
      return true;
    }
    if (linewise) {
      if (b < t.length) b++;
      else if (a > 0) a--;
    }
    replace(a, b, "", a);
    put(linewise ? firstNonBlank(Math.min(a, T().length)) : a);
    return true;
  }

  const indentUnit = () => config.options.indent ?? "  ";
  const outdent = (l) => {
    if (l.startsWith("\t")) return l.slice(1);
    const width = indentUnit() === "\t" ? 8 : indentUnit().length;
    return l.slice(Math.min(width, l.length - l.trimStart().length));
  };

  function paste(after, count) {
    if (!register.text) return false;
    const str = register.text.repeat(count);
    if (register.linewise) {
      if (after) {
        const e = lineEnd(head);
        replace(e, e, "\n" + str.slice(0, -1), e + 1);
        put(firstNonBlank(e + 1));
      } else {
        const a = lineStartAt(head);
        replace(a, a, str, a);
        put(firstNonBlank(a));
      }
    } else {
      const at = after && lineEnd(head) > head ? next(head) : head;
      replace(at, at, str, at + str.length);
      put(at + str.length - 1);
    }
    return true;
  }

  // ---------- Command line ----------

  function runLine() {
    const { prefix, text } = line;
    line = null;
    if (prefix === ":") {
      if (/^\d+$/.test(text)) put(firstNonBlank(startOfLine(Math.min(Number(text), lastLine()))));
      else if (COMMANDS[text]) host.command(COMMANDS[text]);
      else if (text && !/^noh/.test(text)) message = `Not a command: ${text}`;
      return;
    }
    const dir = prefix === "/" ? 1 : -1;
    const pattern = text || lastSearch?.pattern;
    if (!pattern) return;
    lastSearch = { pattern, dir };
    const at = searchFrom(pattern, dir, head);
    if (at < 0) message = `Not found: ${pattern}`;
    else if (mode === "normal") put(at);
    else visualTo(at);
  }

  function lineKey(key) {
    if (key === "Escape" || (key === "Backspace" && !line.text)) line = null;
    else if (key === "Enter") runLine();
    else if (key === "Backspace") line.text = line.text.slice(0, -1);
    else if (key.length === 1) line.text += key;
  }

  // ---------- Visual mode ----------

  function showVisual() {
    const a = Math.min(anchor, head);
    const b = Math.max(anchor, head);
    if (mode === "vline") host.select(lineStartAt(a), Math.min(T().length, lineEnd(b) + 1));
    else host.select(a, Math.min(T().length, next(b)));
  }

  function visualTo(p) {
    head = clamp(p);
    showVisual();
  }

  function toNormal(p = head) {
    mode = "normal";
    put(p);
  }

  // ---------- Parsing ----------

  /**
   * Run the pending keys if they form a whole command.
   * Returns false while more keys are needed.
   */
  function run() {
    const visual = mode !== "normal";
    // ["register-free" count] [operator [count]] key [argument]
    const m = pending.match(/^([1-9]\d*)?(?:([dcy<>])([1-9]\d*)?)?(.*)$/s);
    let [, n1, op, n2, rest] = m;
    if (visual && op) {
      // In visual mode the operator acts on the selection at once.
      rest = op;
      op = null;
    }
    if (!rest) return false;
    const given = Boolean(n1 || n2);
    const count = Math.min(9999, (Number(n1) || 1) * (Number(n2) || 1));
    let key = rest[0];
    let arg = rest.slice(1);

    if (key === "g") {
      if (!arg) return false;
      key = "g" + arg;
      arg = "";
    }
    const needsArg = "fFtTr".includes(key) || ((op || visual) && "ia".includes(key));
    if (needsArg && !arg) return false;

    const keys = pending;
    const changed = () => { change = { keys, typed: "" }; };

    // Text objects: diw, ci", va( …
    if ((op || visual) && (key === "i" || key === "a")) {
      const range = textObject(key === "a", arg);
      if (!range || range[0] > range[1]) return true;
      if (visual) {
        anchor = range[0];
        visualTo(range[1] - 1);
      } else if (operate(op, range[0], range[1], false, keys)) changed();
      return true;
    }

    // dd, cc, yy, >>, <<
    if (op && key === op) {
      const to = startOfLine(Math.min(lineNumber(head) + count - 1, lineNumber(T().length)));
      if (operate(op, head, to, true, keys) && op !== "y") changed();
      return true;
    }

    // Motions
    let mkey = key;
    if (op === "c" && (key === "w" || key === "W") && kind(T()[head], key === "W")) {
      // "cw" changes to the end of the word, leaving the space.
      const k = kind(T()[head], key === "W");
      let p = head;
      for (let i = 0; i < count; i++) {
        if (i) p = wordForward(p, key === "W");
        while (kind(T()[p + 1], key === "W") === (i ? kind(T()[p], key === "W") : k)) p++;
      }
      if (operate(op, head, p + 1, false, keys)) changed();
      return true;
    }
    const to = motion(mkey, arg, count, given, Boolean(op));
    if (to) {
      if (!to.vertical) column = null;
      if (op) {
        let a = Math.min(head, to.pos);
        let b = Math.max(head, to.pos);
        if (to.type === "incl") b = next(b);
        if (operate(op, a, b, to.type === "line", keys) && op !== "y") changed();
      } else if (visual) visualTo(to.pos);
      else put(to.pos);
      return true;
    }
    if (op) return true; // unknown motion: drop the command

    if (visual) {
      const a = Math.min(anchor, head);
      const b = Math.max(anchor, head);
      const linewise = mode === "vline";
      if (key === "v" || key === "V") {
        const want = key === "v" ? "visual" : "vline";
        if (mode === want) toNormal();
        else { mode = want; showVisual(); }
      } else if (key === "o") {
        [anchor, head] = [head, anchor];
        showVisual();
      } else if ("dxcsy<>".includes(key)) {
        const which = key === "x" ? "d" : key === "s" ? "c" : key;
        mode = "normal";
        head = anchor = a;
        operate(which, a, linewise ? b : next(b), linewise, keys);
        change = null;
      } else if (key === "p" || key === "P") {
        const { text, linewise: whole } = register;
        const from = linewise ? lineStartAt(a) : a;
        const end = linewise ? lineEnd(b) : next(b);
        yank(T().slice(from, end), linewise);
        replace(from, end, whole && linewise ? text.slice(0, -1) : text, from);
        toNormal(from);
      } else if (key === "~" || key === "u" || key === "U") {
        const from = linewise ? lineStartAt(a) : a;
        const end = linewise ? lineEnd(b) : next(b);
        const src = T().slice(from, end);
        const out = key === "u" ? src.toLowerCase() : key === "U" ? src.toUpperCase() : swapCase(src);
        replace(from, end, out, from);
        toNormal(from);
      } else if (key === ":" || key === "/" || key === "?") {
        line = { prefix: key, text: "" };
      }
      return true;
    }

    const e = lineEnd(head);
    switch (key) {
      case "i": startInsert(head, keys); changed(); break;
      case "a": startInsert(head < e ? next(head) : head, keys); changed(); break;
      case "I": startInsert(firstNonBlank(head), keys); changed(); break;
      case "A": startInsert(e, keys); changed(); break;
      case "o": case "O": {
        const indent = T().slice(lineStartAt(head), firstNonBlank(head));
        const a = key === "o" ? e : lineStartAt(head);
        const at = key === "o" ? a + 1 + indent.length : a + indent.length;
        host.checkpoint();
        const t = T();
        host.edit(t.slice(0, a) + (key === "o" ? "\n" + indent : indent + "\n") + t.slice(a), at);
        startInsert(at, keys);
        changed();
        break;
      }
      case "x": case "X": case "s": {
        let a = head;
        let b = head;
        for (let i = 0; i < count; i++) {
          if (key === "X") { if (a > lineStartAt(head)) a = prev(a); }
          else if (b < e) b = next(b);
        }
        if (operate(key === "s" ? "c" : "d", a, b, false, keys)) changed();
        break;
      }
      case "D": case "C":
        if (operate(key === "D" ? "d" : "c", head, e, false, keys)) changed();
        break;
      case "S": if (operate("c", head, head, true, keys)) changed(); break;
      case "Y": operate("y", head, head, true, keys); break;
      case "p": case "P": if (paste(key === "p", count)) changed(); break;
      case "r": {
        let b = head;
        for (let i = 0; i < count; i++) {
          if (b >= e) return true;
          b = next(b);
        }
        replace(head, b, arg.repeat(count), head);
        put(head + arg.length * count - 1);
        changed();
        break;
      }
      case "~": {
        let b = head;
        for (let i = 0; i < count && b < e; i++) b = next(b);
        replace(head, b, swapCase(T().slice(head, b)), head);
        put(b);
        changed();
        break;
      }
      case "J": {
        let at = head;
        for (let i = 0; i < Math.max(1, count - 1); i++) {
          const end = lineEnd(at);
          if (end >= T().length) break;
          let b = end + 1;
          while (/[ \t]/.test(T()[b] || "")) b++;
          replace(end, b, " ", end);
          put(end);
          at = end;
        }
        changed();
        break;
      }
      case "u": for (let i = 0; i < count; i++) host.undo(); put(host.selection().start); break;
      case "v": case "V":
        mode = key === "v" ? "visual" : "vline";
        anchor = head;
        showVisual();
        break;
      case ".": {
        if (!change) break;
        const { keys: again, typed } = change;
        const saved = change;
        replaying = true;
        pending = given ? count + again.replace(/^\d+/, "") : again;
        run();
        pending = "";
        if (mode === "insert") {
          const at = head;
          const t = T();
          host.edit(t.slice(0, at) + typed + t.slice(at), at + typed.length);
          insert.at = -1; // keep the recorded text as it is
          leaveInsert(at + typed.length);
        }
        replaying = false;
        change = saved;
        break;
      }
      case ":": case "/": case "?": line = { prefix: key, text: "" }; break;
    }
    return true;
  }

  function leaveInsert(at) {
    const t = T();
    // Remember what was typed, for ".".
    if (insert && change && insert.at >= 0 && at >= insert.at && t.slice(0, insert.at) === insert.before) {
      change.typed = t.slice(insert.at, at);
    }
    insert = null;
    host.endGroup();
    toNormal(at > lineStartAt(at) ? prev(at) : at);
    column = null;
  }

  const ALIASES = {
    ArrowLeft: "h", ArrowRight: "l", ArrowUp: "k", ArrowDown: "j",
    Backspace: "h", Home: "0", End: "$", Delete: "x", Enter: "j",
  };

  // ---------- Keys and mappings ----------

  /** A key with no mappings applied. Returns true if the editor should not see it. */
  function press(token) {
    const ctrl = token.length > 2 && token.startsWith("C-");
    const k = ctrl ? token.slice(2) : token;
    const escape = k === "Escape" || (ctrl && k === "[");
    if (mode === "insert") {
      if (!escape) return false;
      leaveInsert(host.selection().start);
      return true;
    }

    message = "";
    if (line) {
      lineKey(escape ? "Escape" : k);
    } else if (escape) {
      pending = "";
      if (mode !== "normal") toNormal();
    } else if (ctrl) {
      if (k === "r") {
        host.redo();
        put(host.selection().start);
      } else if (k === "d" || k === "u") {
        const n = lineNumber(head) + (k === "d" ? 1 : -1) * host.halfPage();
        const p = startOfLine(Math.max(1, Math.min(n, lastLine())));
        if (mode === "normal") put(firstNonBlank(p));
        else visualTo(p);
      }
      // Other Ctrl keys are swallowed: macOS would edit the text with some.
    } else {
      // Plain up/down in normal mode follows wrapped lines on screen.
      const vertical = { j: 1, k: -1, ArrowDown: 1, ArrowUp: -1 }[k];
      if (vertical && mode === "normal" && !pending) {
        const to = host.moveLine(vertical);
        if (to !== null) {
          put(to);
          return true;
        }
      }
      const name = pending && "fFtTr".includes(pending.at(-1)) ? k : ALIASES[k] ?? k;
      if (name.length !== 1) return name === "Tab";
      pending += name;
      if (run()) pending = "";
    }
    return true;
  }

  /** Feed a key that may come from a mapping. remap: apply mappings to it too. */
  function play(token, remap, depth) {
    if (mode === "insert") {
      if (!press(token) && token.length <= 2) type(token);
      else if (mode === "insert" && token === "Enter") type("\n");
    } else if (remap && depth < 10) feed(token, depth);
    else press(token);
  }

  function type(str) {
    const { start, end } = host.selection();
    const t = T();
    host.edit(t.slice(0, start) + str + t.slice(end), start + str.length);
  }

  /** Which mapping table applies right now, if any. */
  function table() {
    // Not in the middle of a command: "dj" or "fx" take keys literally.
    if (line || (mode !== "insert" && !/^([1-9]\d*)?$/.test(pending))) return [];
    return config.maps[mode === "insert" ? "i" : mode === "normal" ? "n" : "v"];
  }

  const startsWith = (lhs, keys) => keys.every((k, i) => lhs[i] === k);

  function feed(token, depth = 0) {
    const maps = table();
    typed.push(token);
    let candidates = maps.filter((m) => startsWith(m.lhs, typed));
    if (!candidates.length && typed.length > 1) {
      // Not a mapping after all: let the waiting keys through, then start over.
      const waiting = typed.slice(0, -1);
      typed = [];
      if (mode !== "insert") for (const k of waiting) press(k);
      return feed(token, depth);
    }
    const hit = candidates.find((m) => m.lhs.length === typed.length);
    if (hit) {
      if (mode === "insert") {
        // The earlier keys were typed into the text as usual; take them back out.
        const n = hit.lhs.length - 1;
        const at = host.selection().start;
        if (n && T().slice(at - n, at) !== hit.lhs.slice(0, n).join("")) {
          typed = [];
          return press(token);
        }
        if (n) host.edit(T().slice(0, at - n) + T().slice(at), at - n);
      }
      typed = [];
      // A mapping that starts with its own keys must not expand itself again.
      const recurse = hit.remap && !startsWith(hit.rhs, hit.lhs);
      for (const k of hit.rhs) play(k, recurse, depth + 1);
      return true;
    }
    if (candidates.length) {
      // Waiting for more keys. While inserting they still appear as typed.
      return mode !== "insert";
    }
    typed = [];
    return press(token);
  }

  /** Handle one key. Returns true if the editor should not see it. */
  function key(k, { ctrl = false } = {}) {
    const handled = feed(ctrl ? "C-" + k : k);
    host.status();
    return handled;
  }

  /** Pick up a caret or selection the user made with the mouse. */
  function sync() {
    if (mode === "insert") return;
    const { start, end } = host.selection();
    pending = "";
    column = null;
    if (end > start) {
      mode = "visual";
      anchor = start;
      head = prev(end);
    } else {
      mode = "normal";
      put(start);
    }
    host.status();
  }

  /** Start over in normal mode, e.g. after switching documents. */
  function reset() {
    if (mode === "insert") host.endGroup();
    mode = "normal";
    pending = "";
    typed = [];
    line = null;
    message = "";
    column = null;
    insert = null;
  }

  return {
    key,
    /** Apply a parsed vimrc, or go back to the defaults with null. */
    configure(next) {
      config = defaults();
      if (next) {
        config.maps = next.maps;
        Object.assign(config.options, next.options);
      }
      typed = [];
    },
    get indent() { return indentUnit(); },
    say(text) { message = text; },
    sync,
    reset,
    get mode() { return mode; },
    get cursor() { return head; },
    get status() {
      if (line) return line.prefix + line.text;
      if (message) return message;
      const name = { normal: "NORMAL", insert: "INSERT", visual: "VISUAL", vline: "V-LINE" }[mode];
      const waiting = pending + (mode === "insert" ? "" : typed.join(""));
      return `-- ${name} --` + (waiting ? `  ${waiting}` : "");
    },
  };
}

function swapCase(s) {
  return [...s].map((c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase())).join("");
}
