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

export function parseVimrc(source) {
  const config = { maps: { n: [], v: [], i: [] }, options: {}, mapped: 0, skipped: 0 };
  const options = { ignorecase: false, smartcase: false, shiftwidth: 8, tabstop: 8, expandtab: false };
  const touched = new Set();
  let leader = "\\";
  let block = 0; // inside if / function / augroup blocks, which depend on Vimscript

  const lines = source.replace(/\r\n?/g, "\n").replace(/\n[ \t]*\\/g, "").split("\n");
  for (const raw of lines) {
    const text = raw.trim();
    if (!text || text.startsWith('"')) continue;
    if (/^(if|fu|fun|func|funct|functi|functio|function|while|for|try)\b!?/.test(text)) {
      block++;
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
      leader = m[2] === "\\<Space>" ? " " : m[2] === "\\\\" ? "\\" : m[2][0] ?? "\\";
    } else if ((m = text.match(/^([nvxi]?)(nore)?map!?\s+(.*)$/))) {
      const rest = m[3].replace(/^(?:<(?:silent|nowait|buffer|unique|special)>\s*)+/i, "");
      const parts = rest.match(/^(\S+)\s+(.*)$/);
      const lhs = parts && !/<expr>/i.test(rest) && parseKeys(parts[1], leader);
      const rhs = parts && parseKeys(parts[2].trim(), leader);
      // <Plug> and friends call plugins, which are not available.
      if (!lhs?.length || !rhs) {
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
