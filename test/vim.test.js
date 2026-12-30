import { test } from "node:test";
import assert from "node:assert/strict";
import { createVim } from "../src/vim.js";
import { parseVimrc } from "../src/vimrc.js";

/** An editor made of a string. "|" in the input marks the cursor. */
function editor(marked) {
  const at = marked.indexOf("|");
  let text = marked.replace("|", "");
  let sel = { start: at, end: at };
  const undo = [], redo = [], commands = [];
  let group = null;
  const host = {
    text: () => text,
    selection: () => sel,
    select: (start, end) => (sel = { start, end }),
    checkpoint: () => (group ??= { text, caret: sel.start }),
    edit: (t, caret) => { text = t; sel = { start: caret, end: caret }; },
    endGroup: () => { if (group && group.text !== text) { undo.push(group); redo.length = 0; } group = null; },
    undo: () => { const s = undo.pop(); if (s) { redo.push({ text, caret: sel.start }); host.edit(s.text, s.caret); } },
    redo: () => { const s = redo.pop(); if (s) { undo.push({ text, caret: sel.start }); host.edit(s.text, s.caret); } },
    moveLine: () => null,
    halfPage: () => 2,
    copy: () => {},
    command: (c) => commands.push(c),
    status: () => {},
  };
  const vim = createVim(host);
  vim.sync();
  const type = (keys) => {
    for (const k of keys.match(/<[^>]+>|./gsu) || []) {
      const named = { "<esc>": "Escape", "<cr>": "Enter", "<c-r>": "r", "<c-d>": "d" }[k];
      const handled = vim.key(named ?? k, { ctrl: k.startsWith("<c-") });
      // Insert mode leaves typing to the real editor.
      if (!handled) {
        const str = named === "Enter" ? "\n" : k;
        host.edit(text.slice(0, sel.start) + str + text.slice(sel.end), sel.start + str.length);
      }
    }
    return api;
  };
  const show = () => text.slice(0, sel.start) + "|" + text.slice(sel.start);
  const api = { type, show, vim, commands, get text() { return text; }, get sel() { return sel; } };
  return api;
}

const cases = [
  // [start, keys, expected]
  ["|one two three", "w", "one |two three"],
  ["|one two three", "2w", "one two |three"],
  ["one two |three", "b", "one |two three"],
  ["|one two", "e", "on|e two"],
  ["|one two", "$", "one tw|o"],
  ["one |two", "0", "|one two"],
  ["  in|dent", "^", "  |indent"],
  ["a\nb\n|c\n", "gg", "|a\nb\nc\n"],
  ["|a\nb\nc\n", "G", "a\nb\n|c\n"],
  ["|a\nb\nc", "2G", "a\n|b\nc"],
  ["ab|cd\nx\nefgh", "jj", "abcd\nx\nef|gh"],
  ["|say (hi) now", "f)", "say (hi|) now"],
  ["|a,b,c", "f,;", "a,b|,c"],
  ["x (a|bc) y", "%", "x |(abc) y"],
  ["|one two", "x", "|ne two"],
  ["|one two three", "dw", "|two three"],
  ["|one two three", "d2w", "|three"],
  ["one |two\nnext", "dw", "one| \nnext"],
  ["|one two", "cwuno<esc>", "un|o two"],
  ["one |two three", "diw", "one | three"],
  ["one |two three", "daw", "one |three"],
  ['say "he|llo" ok', 'ci"yo<esc>', 'say "y|o" ok'],
  ["f(a, |b)", "di(", "f(|)"],
  ["a\n|b\nc", "dd", "a\n|c"],
  ["a\n|b", "dd", "|a"],
  ["|a\nb\nc", "2dd", "|c"],
  ["|a\nb", "yyp", "a\n|a\nb"],
  ["a\n|b", "ddkP", "|b\na"],
  ["|ab", "xp", "b|a"],
  ["he|llo world", "D", "h|e"],
  ["he|llo", "Cy<esc>", "he|y"],
  ["|one", "A!<esc>", "one|!"],
  ["on|e", "I> <esc>", ">| one"],
  ["  |a\nz", "ob<esc>", "  a\n  |b\nz"],
  ["|a", "Ob<esc>", "|b\na"],
  ["|abc", "rz", "|zbc"],
  ["|abc", "3~", "AB|C"],
  ["|a\n   b", "J", "a| b"],
  ["|a\nb", ">>", "  |a\nb"],
  ["  |a", "<<", "|a"],
  ["|one two", "dwu", "|one two"],
  ["|one two", "dwu<c-r>", "|two"],
  ["|one two three", "dw.", "|three"],
  ["|a b", "cwX<esc>w.", "X |X"],
  ["|x\ny", "A;<esc>j.", "x;\ny|;"],
  ["|one two", "veld", "| two".replace("| ", "|t")],
  ["a\n|b\nc\nd", "Vjd", "a\n|d"],
  ["|one two", "vey$p", "one twoon|e"],
  ["|foo bar foo", "/foo<cr>", "foo bar |foo"],
  ["|ab x ab x", "/x<cr>n", "ab x ab |x"],
  ["|a\nb\nc", ":3<cr>", "a\nb\n|c"],
  ["|😀b", "x", "|b"],
  ["|", "dd", "|"],
];

cases[45] = ["|one two", "ved", "| two"];

for (const [start, keys, expected] of cases) {
  test(`${JSON.stringify(start)} ${keys}`, () => {
    assert.equal(editor(start).type(keys).show(), expected);
  });
}

test("a whole insert session is one undo step", () => {
  const e = editor("|end").type("ihello <esc>u");
  assert.equal(e.text, "end");
});

test("colon commands reach the host", () => {
  const e = editor("|a").type(":w<cr>:wq<cr>:q!<cr>");
  assert.deepEqual(e.commands, ["w", "wq", "q!"]);
});

test("status shows the mode and the command line", () => {
  const e = editor("|a").type(":w");
  assert.equal(e.vim.status, ":w");
  e.type("<esc>i");
  assert.equal(e.vim.status, "-- INSERT --");
});

const rc = `
" comment
set nocompatible
set ignorecase smartcase
set sw=4 expandtab
let mapleader = ","
inoremap jk <Esc>
nnoremap <leader>w :w<CR>
nnoremap H ^
nnoremap L $
nnoremap ; :
vnoremap <Space> <Esc>
nmap <silent> Q dd
nnoremap <C-s> :w<CR>
nnoremap <leader>f <Plug>(fzf)
if has('gui_running')
  nnoremap x dd
endif
`;

function configured(start) {
  const e = editor(start);
  e.vim.configure(parseVimrc(rc));
  return e;
}

test("vimrc: what is read and what is skipped", () => {
  const c = parseVimrc(rc);
  assert.equal(c.mapped, 8);
  assert.equal(c.options.indent, "    ");
  assert.ok(c.skipped >= 3);
  assert.ok(!c.maps.n.some((m) => m.lhs[0] === "x"), "if-blocks are skipped");
});

test("vimrc: insert mapping removes its own keys", () => {
  const e = configured("|end").type("ijo jk");
  assert.equal(e.show(), "jo| end");
  assert.equal(e.vim.mode, "normal");
});

test("vimrc: leader, motions, recursive maps and Ctrl keys", () => {
  assert.deepEqual(configured("|a").type(",w;wq<cr>").commands, ["w", "wq"]);
  assert.equal(configured("  a|bc").type("H").show(), "  |abc");
  assert.equal(configured("|abc").type("L").show(), "ab|c");
  assert.equal(configured("|a\nb").type("Q").show(), "|b");
  const e = configured("|a");
  e.vim.key("s", { ctrl: true });
  assert.deepEqual(e.commands, ["w"]);
});

test("vimrc: keys that only start a mapping still work", () => {
  assert.equal(configured("|one two").type(",x").vim.mode, "normal");
  assert.equal(configured("|a b").type("f,").show(), "|a b");
  assert.equal(configured("|abc").type("x").show(), "|bc");
});

test("vimrc: indent width", () => {
  assert.equal(configured("|a").type(">>").show(), "    |a");
});
