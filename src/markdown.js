// Live Markdown highlighter.
//
// Converts raw Markdown source into HTML where the *formatting is applied*
// (headings are big, bold is bold, code is monospace...) while the Markdown
// syntax characters (#, **, `, [ ]...) stay in the text but are dimmed.
//
// IMPORTANT: the concatenated textContent of the output must equal the source
// exactly. The editor uses text offsets to keep the caret in place while
// re-rendering, so no characters may be added, dropped or reordered here.

const esc = (s) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const mk = (s) => `<span class="mk">${esc(s)}</span>`;

// Inline patterns, in priority order. Groups:
//  1 backtick run, 2 code body,
//  3 **bold**, 4 __bold__, 5 ~~strike~~, 6 *italic*, 7 _italic_,
//  8 "!" (images), 9 link/image text, 10 url
const INLINE_SRC =
  "(`+)([^`\\n]+?)\\1" +
  "|\\*\\*(?=\\S)([^\\n]*?\\S)\\*\\*" +
  "|__(?=\\S)([^\\n]*?\\S)__" +
  "|~~(?=\\S)([^\\n]*?\\S)~~" +
  "|(?<!\\*)\\*(?=[^\\s*])([^*\\n]*?[^\\s*])\\*(?!\\*)" +
  "|(?<!\\w)_(?=\\S)([^_\\n]*?\\S)_(?!\\w)" +
  "|(!?)\\[([^\\]\\n]*)\\]\\(([^)\\s\\n]*)\\)";

function inline(text) {
  if (!text) return "";
  const re = new RegExp(INLINE_SRC, "g");
  let out = "";
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    out += esc(text.slice(last, m.index));
    last = re.lastIndex;

    if (m[1] !== undefined) {
      out += mk(m[1]) + `<span class="code">${esc(m[2])}</span>` + mk(m[1]);
    } else if (m[3] !== undefined) {
      out += mk("**") + `<span class="b">${inline(m[3])}</span>` + mk("**");
    } else if (m[4] !== undefined) {
      out += mk("__") + `<span class="b">${inline(m[4])}</span>` + mk("__");
    } else if (m[5] !== undefined) {
      out += mk("~~") + `<span class="s">${inline(m[5])}</span>` + mk("~~");
    } else if (m[6] !== undefined) {
      out += mk("*") + `<span class="i">${inline(m[6])}</span>` + mk("*");
    } else if (m[7] !== undefined) {
      out += mk("_") + `<span class="i">${inline(m[7])}</span>` + mk("_");
    } else if (m[9] !== undefined) {
      const bang = m[8] || "";
      out +=
        mk(bang + "[") +
        `<span class="lk">${inline(m[9])}</span>` +
        mk(`](${m[10]})`);
    }
  }
  out += esc(text.slice(last));
  return out;
}

/** Render Markdown source as highlighted HTML (one block span per line). */
export function highlight(src) {
  if (src === "") return "";

  const lines = src.split("\n");
  const lastIndex = lines.length - 1;
  let fence = null; // opening fence string while inside a fenced code block
  const out = [];

  lines.forEach((line, i) => {
    const nl = i < lastIndex ? "\n" : "";
    let cls = "";
    let body;

    const openFence = line.match(/^\s*(`{3,}|~{3,})/);
    const closeFence = fence && line.match(/^\s*(`{3,}|~{3,})\s*$/);

    if (fence) {
      if (
        closeFence &&
        closeFence[1][0] === fence[0] &&
        closeFence[1].length >= fence.length
      ) {
        fence = null;
        cls = "fence";
      } else {
        cls = "codeblock";
      }
      body = esc(line);
    } else if (openFence) {
      fence = openFence[1];
      cls = "fence";
      body = esc(line);
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      cls = "hr";
      body = mk(line);
    } else if (/^#{1,6}\s/.test(line)) {
      const h = line.match(/^(#{1,6})(\s+)(.*)$/);
      cls = `h h${h[1].length}`;
      body = mk(h[1] + h[2]) + inline(h[3]);
    } else if (/^\s*>/.test(line)) {
      const q = line.match(/^(\s*)((?:>\s?)+)(.*)$/);
      cls = "quote";
      body = esc(q[1]) + mk(q[2]) + inline(q[3]);
    } else if (/^\s*([-*+]|\d+[.)])\s/.test(line)) {
      // list item, optionally with a task checkbox
      const li = line.match(
        /^(\s*)([-*+]|\d+[.)])(\s+)(?:(\[[ xX]\])(\s+))?(.*)$/
      );
      cls = "li";
      const checkbox = li[4]
        ? `<span class="chk">${esc(li[4])}</span>${esc(li[5])}`
        : "";
      body = esc(li[1]) + mk(li[2] + li[3]) + checkbox + inline(li[6]);
    } else {
      body = line === "" && i === lastIndex ? "<br>" : inline(line);
    }

    if (body === undefined) body = "";
    out.push(`<span class="ln ${cls}">${body}${nl}</span>`);
  });

  return out.join("");
}
