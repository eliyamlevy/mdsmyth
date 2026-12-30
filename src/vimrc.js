// Reads the parts of a vimrc that make sense here: key mappings, the leader key
// and a few options. Vimscript is never executed; anything else is skipped.

const NAMED = {
  space: " ", cr: "Enter", enter: "Enter", return: "Enter", esc: "Escape",
  tab: "Tab", bs: "Backspace", del: "Delete", lt: "<", bar: "|", bslash: "\\",
  left: "ArrowLeft", right: "ArrowRight", up: "ArrowUp", down: "ArrowDown",
  home: "Home", end: "End", nop: null,
};

/** Modes each map command applies to: n(ormal), v(isual), i(nsert). */
const MAP_MODES = { "": "nv", n: "n", v: "v", x: "v", i: "i" };

/** "<leader>w<CR>" → ["\\", "w", "Enter"], or null if a key is not supported. */
export function parseKeys(source, leader) {
  const keys = [];
  for (const [token] of source.matchAll(/<[^<>\s]+>|./gsu)) {
    if (token.length === 1 || !token.startsWith("<")) {
      keys.push(token);
      continue;
    }
    const name = token.slice(1, -1).toLowerCase();
    const ctrl = name.match(/^c-(.)$/);
    if (name === "leader") keys.push(leader);
    else if (name === "nop") continue;
    else if (name === "cmd") keys.push(":");
    else if (ctrl) keys.push(ctrl[1] === "[" ? "Escape" : "C-" + ctrl[1]);
    else if (NAMED[name] !== undefined) keys.push(NAMED[name]);
    else return null;
  }
  return keys;
}

/** "lua << EOF" and "let x =<< trim END", which run to that word on a line. */
const HEREDOC = /^(?:lua|py(?:thon)?[3x]?|ruby|perl|tcl|mz(?:scheme)?|let\s.*=)\s*<<\s*(?:(?:trim|eval)\s+)*(\S*)/;

export function parseVimrc(source) {
  const config = { maps: { n: [], v: [], i: [] }, options: {}, mapped: 0, skipped: 0 };
  const options = { ignorecase: false, smartcase: false, shiftwidth: 8, tabstop: 8, expandtab: false };
  const touched = new Set();
  let leader = "\\";
  let heredoc = null; // the line that ends a block of Lua, Python or plain text
  let block = 0; // inside if / function / augroup blocks, which depend on Vimscript

  const lines = source.replace(/\r\n?/g, "\n").replace(/\n[ \t]*\\/g, "").split("\n");
  for (const raw of lines) {
    const text = raw.trim();
    if (heredoc !== null) {
      if (text === heredoc) heredoc = null;
      continue;
    }
    if (!text || text.startsWith('"')) continue;
    const embedded = text.match(HEREDOC);
    if (embedded) {
      heredoc = embedded[1] || ".";
      config.skipped++;
      continue;
    }
    if (/^(if|fu|fun|func|funct|functi|functio|function|while|for|try)\b!?/.test(text)) {
      // "if … | endif" on one line is over already.
      if (!/\|\s*(endif|endf\w*|endw\w*|endfo\w*|endt\w*)\b/.test(text)) block++;
      config.skipped++;
      continue;
    }
    if (/^(endif|endf\w*|endw\w*|endfo\w*|endt\w*)\b/.test(text)) {
      block = Math.max(0, block - 1);
      continue;
    }
    if (block) continue;

    let m;
    if ((m = text.match(/^let\s+(?:g:)?mapleader\s*=\s*(["'])(.*?)\1/))) {
      const named = m[2].match(/^\\(<[^<>\s]+>)/); // "\<Space>", in any case
      leader = (named ? parseKeys(named[1], "\\")?.[0] : m[2][0]) ?? "\\";
    } else if ((m = text.match(/^([nvxi]?)(nore)?map!?\s+(.*)$/))) {
      const rest = m[3].replace(/^(?:<(?:silent|nowait|buffer|unique|special)>\s*)+/i, "");
      const parts = rest.match(/^(\S+)\s+(.*)$/);
      const lhs = parts && !/<expr>/i.test(rest) && parseKeys(parts[1], leader);
      const rhs = parts && parseKeys(parts[2].trim(), leader);
      // <Plug> and friends call plugins, which are not available.
      // While inserting, Ctrl keys do nothing here, and what follows one
      // (as in <C-o>h) would be typed as text.
      const escape = rhs?.indexOf("Escape");
      const ctrl = m[1] === "i" && rhs?.findIndex((k) => k.length > 2 && k.startsWith("C-"));
      if (!lhs?.length || !rhs || (m[1] === "i" && ctrl >= 0 && (escape < 0 || ctrl < escape))) {
        config.skipped++;
        continue;
      }
      for (const mode of MAP_MODES[m[1]]) {
        config.maps[mode] = config.maps[mode].filter((x) => x.lhs.join() !== lhs.join());
        config.maps[mode].push({ lhs, rhs, remap: !m[2] });
      }
      config.mapped++;
    } else if ((m = text.match(/^set?\s+(.*)$/))) {
      let used = false;
      for (const word of m[1].split(/\s+/)) {
        if (word.startsWith('"')) break;
        const [, name, value] = word.match(/^([a-z]+)(?:[=:](.*))?$/) || [];
        const full = { ic: "ignorecase", scs: "smartcase", sw: "shiftwidth", ts: "tabstop", et: "expandtab" }[name] || name;
        const off = full?.startsWith("no") ? full.slice(2) : null;
        const key = off ? ({ ic: "ignorecase", scs: "smartcase", et: "expandtab" }[off] || off) : full;
        if (!(key in options)) continue;
        if (typeof options[key] === "boolean") options[key] = !off;
        else if (Number(value) >= 0) options[key] = Number(value);
        touched.add(key);
        used = true;
      }
      if (!used) config.skipped++;
    } else {
      config.skipped++;
    }
  }

  config.options.ignorecase = options.ignorecase;
  config.options.smartcase = options.smartcase;
  if (["shiftwidth", "tabstop", "expandtab"].some((k) => touched.has(k))) {
    const width = options.shiftwidth || options.tabstop;
    config.options.indent = options.expandtab ? " ".repeat(Math.min(width, 16)) : "\t";
  }
  return config;
}
