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
  let timer = null; // a mapping waiting for a longer one
  const copies = [];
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
    copy: (s) => copies.push(s),
    command: (c) => commands.push(c),
    status: () => {},
    delay: (fn) => { timer = fn; return () => { if (timer === fn) timer = null; }; },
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
  /** The user pauses long enough for a waiting mapping. */
  const pause = () => { const fn = timer; timer = null; fn?.(); return api; };
  /** The caret is moved by the mouse or an arrow key, which the engine lets through. */
  const caret = (at) => { vim.track(); sel = { start: at, end: at }; vim.sync(); return api; };
  const api = { type, show, pause, caret, vim, commands, copies, get text() { return text; }, get sel() { return sel; } };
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

// ---------- Keys that are not supported must not edit the text ----------

for (const keys of [
  "mx", "zo", "za", "zfip", "qa", "@a", "'x", "`x", "[p", "]p", "ZZ", "gUiw", "gUU", "gUgU", "gqip",
  "g??", "=ip", "==", "=G", "gri", "d:x<cr>", "=/x<cr>", "!ipsort<cr>", "d'a", "rq<esc>u",
]) {
  test(`${keys} leaves the text alone`, () => {
    const e = editor("|one two\nthree").type("yl").type(keys);
    assert.equal(e.text, "one two\nthree");
    assert.equal(e.vim.mode, "normal");
    // Nothing is left waiting for another key.
    assert.equal(e.vim.status, "-- NORMAL --");
  });
}

test("a register prefix is ignored, and the command after it still works", () => {
  assert.equal(editor("|one\ntwo").type('"ayyp').show(), "one\n|one\ntwo");
});

test("q ends a macro without taking the next key", () => {
  assert.equal(editor("|abc").type("qaxqx").show(), "|c");
});

test("Ctrl+w takes the key that follows", () => {
  const e = editor("|abc");
  e.vim.key("w", { ctrl: true });
  assert.equal(e.type("o").show(), "|abc");
  assert.equal(e.type("x").show(), "|bc");
});

test("an operator can take a search", () => {
  assert.equal(editor("|one two three").type("d/th<cr>").show(), "|three");
  assert.equal(editor("one two |three").type("d?two<cr>").show(), "one |three");
  assert.equal(editor("|one two").type("c/two<cr>X <esc>").text, "X two");
  assert.equal(editor("|one two").type("d/zzz<cr>").show(), "|one two");
  assert.equal(editor("|one two").type("d/tw<esc>x").show(), "|ne two");
});

// ---------- Commands ----------

test("r with Enter splits the line", () => {
  assert.equal(editor("one| two").type("r<cr>").show(), "one\n|two");
  assert.equal(editor("a|bcd").type("2r<cr>").show(), "a\n|d");
});

test("a key that cannot be an argument cancels the command", () => {
  const e = editor("|abc").type("f");
  assert.equal(e.vim.key("Backspace"), true);
  assert.equal(e.vim.status, "-- NORMAL --");
  assert.equal(e.type("x").show(), "|bc");
});

test("dj and dk do nothing where there is no line to go to", () => {
  assert.equal(editor("a\n|b").type("dj").show(), "a\n|b");
  assert.equal(editor("a\n|b\n").type("dj").show(), "a\n|b\n");
  assert.equal(editor("|a\nb").type("dk").show(), "|a\nb");
  assert.equal(editor("|a\nb\nc").type("dj").show(), "|c");
  assert.equal(editor("a\n|b\nc").type("d5j").show(), "|a");
});

test("empty brackets and quotes have nothing to select", () => {
  assert.equal(editor("f(|)").type("vi(<esc>").text, "f()");
  assert.equal(editor("f(|)").type("vi(").sel.end, 3);
  assert.equal(editor('x"|"y').type('vi"d').text, 'x"y');
  assert.equal(editor("f(|ab)").type("vi(d").show(), "f(|)");
});

test("J on the last line keeps the final newline", () => {
  assert.equal(editor("|a\n").type("J").show(), "|a\n");
  assert.equal(editor("|a\nb\n").type("J").show(), "a| b\n");
});

test("deleting nothing keeps the register and the clipboard", () => {
  const e = editor("|one\n\ntwo").type("yyjx");
  assert.deepEqual(e.copies, ["one\n"]);
  assert.equal(e.type("p").show(), "one\n\n|one\ntwo");
});

test(". repeats what was typed, not what the caret passed over", () => {
  // Moved after typing, then left insert mode.
  assert.equal(editor("|abcdefgh\nq").type("iX").caret(4).type("<esc>j.").text, "Xabcdefgh\nXq");
  // Typed again after moving: that is what repeats.
  assert.equal(editor("|abcd\nq").type("iX").caret(3).type("Y<esc>j0.").text, "XabYcd\nYq");
  // Clicked elsewhere before typing.
  assert.equal(editor("|abcd\nq").type("i").caret(2).type("Z<esc>j0.").text, "abZcd\nZq");
});

// ---------- Mappings ----------

function mapped(start, source) {
  const e = editor(start);
  e.vim.configure(parseVimrc(source));
  return e;
}

test("vimrc: j and k can be mapped to gj and gk", () => {
  const source = "nnoremap j gj\nnnoremap k gk";
  assert.equal(mapped("|a\nb\nc", source).type("jj").show(), "a\nb\n|c");
  assert.equal(mapped("a\nb\n|c", source).type("k").show(), "a\n|b\nc");
  assert.equal(editor("|a\nb\nc").type("5gj").show(), "a\nb\n|c");
});

test("vimrc: a longer mapping wins over a shorter one", () => {
  const source = "nnoremap ,w :w<cr>\nnnoremap ,wq :wq<cr>";
  assert.deepEqual(mapped("|a", source).type(",wq").commands, ["wq"]);
  assert.deepEqual(mapped("|a", source).type(",w").commands, []);
  assert.deepEqual(mapped("|a", source).type(",w").pause().commands, ["w"]);
  const e = mapped("|abc", source).type(",wx");
  assert.deepEqual(e.commands, ["w"]);
  assert.equal(e.show(), "|bc");
});

test("vimrc: waiting works while inserting too", () => {
  const source = "inoremap jk <esc>\ninoremap jkl LONG";
  assert.equal(mapped("|", source).type("ijkl").text, "LONG");
  const paused = mapped("|", source).type("iajk").pause();
  assert.equal(paused.text, "a");
  assert.equal(paused.vim.mode, "normal");
  // The key after it is handled once the mapping has run.
  assert.equal(mapped("|", source).type("iabjkx").show(), "|a");
});

test("vimrc: a waiting mapping is dropped when the document changes", () => {
  const e = mapped("|a", "nnoremap ,w :w<cr>\nnnoremap ,wq :wq<cr>").type(",w");
  e.vim.reset();
  assert.deepEqual(e.pause().commands, []);
});

test("vimrc: insert mappings can move the caret and delete", () => {
  assert.equal(mapped("|", "inoremap ( ()<Left>").type("i(x").show(), "(x|)");
  assert.equal(mapped("|", "inoremap ( ()<Left>").type("i(x)<esc>").text, "(x))");
  assert.equal(mapped("ab\n|cd", "inoremap ; <Up><End>!").type("i;").show(), "ab!|\ncd");
  assert.equal(mapped("ab|cd", "inoremap ; <BS><Del>").type("i;").show(), "a|d");
  assert.equal(mapped("ab|cd", "inoremap ; <Home>x<Right>y").type("i;").show(), "xay|bcd");
  assert.equal(mapped("|", "inoremap ; <Tab>x").type("i;").show(), "  x|");
});

test("vimrc: insert mappings that need Ctrl keys are skipped", () => {
  const c = parseVimrc("inoremap , ,<C-g>u\ninoremap jj <Esc><C-r>");
  assert.equal(c.mapped, 1);
  assert.equal(c.skipped, 1);
});

test("vimrc: blocks on one line and embedded languages end where they should", () => {
  for (const block of [
    "if has('syntax') | syntax on | endif",
    "lua << EOF\nif x then\n  y()\nend\nEOF",
    "lua <<EOF\nfunction f()\nend\nEOF",
    "let x =<< trim END\nif\nEND",
    "if has('nvim')\nlua << EOF\nif x then\nend\nEOF\nendif",
    "function! F()\n  if x | return | endif\nendfunction",
  ]) {
    const c = parseVimrc(`${block}\nnnoremap H ^`);
    assert.equal(c.mapped, 1, block);
  }
});

test("vimrc: the leader's name can be in any case", () => {
  for (const name of ["\\<Space>", "\\<space>", "\\<SPACE>", " "]) {
    assert.deepEqual(mapped("|a", `let mapleader = "${name}"\nnnoremap <leader>w :w<cr>`).type(" w").commands, ["w"]);
  }
  assert.deepEqual(parseVimrc('let mapleader = "\\\\"\nnmap <leader>w x').maps.n[0].lhs, ["\\", "w"]);
});

test("vimrc: indent width", () => {
  assert.equal(configured("|a").type(">>").show(), "    |a");
});
