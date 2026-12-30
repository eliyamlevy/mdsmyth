// Connects the Vim engine to the page: keys, the block cursor, the mode line.

import { createVim } from "./vim.js";
import { parseVimrc } from "./vimrc.js";

const KEY = "mdsmyth.vim";
const MODIFIERS = ["Shift", "Control", "Alt", "Meta", "CapsLock"];

/**
 * @param {object} o
 * @param {HTMLElement} o.editor  the contenteditable
 * @param {HTMLElement} o.wrap    its scroll container
 * @param {HTMLElement} o.preview the preview's scroll container
 * @param {HTMLElement} o.label   status bar text
 * @param {object} o.host         text operations, see vim.js
 * @param {() => Promise<?{path: string, contents: string}>} o.readVimrc
 */
export function createVimUi({ editor, wrap, preview, label, host, readVimrc }) {
  const cursor = document.createElement("div");
  cursor.className = "vim-cursor hidden";
  wrap.append(cursor);

  let on = localStorage.getItem(KEY) === "on";

  const lineHeight = () => parseFloat(getComputedStyle(editor).lineHeight) || 26;

  /** The screen box of the character at a text offset. */
  function boxAt(offset) {
    const text = editor.textContent;
    const char = text[offset];
    if (char !== undefined && char !== "\n") {
      const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
      let start = 0;
      for (let node; (node = walker.nextNode()); start += node.data.length) {
        if (offset < start + node.data.length) {
          const range = document.createRange();
          range.setStart(node, offset - start);
          range.setEnd(node, Math.min(node.data.length, offset - start + (text.codePointAt(offset) > 0xffff ? 2 : 1)));
          return range.getClientRects()[0] || range.getBoundingClientRect();
        }
      }
    }
    // An empty line has no character to measure; use the line itself.
    const line = editor.children[text.slice(0, offset).split("\n").length - 1] || editor;
    const box = line.getBoundingClientRect();
    const pad = line === editor ? parseFloat(getComputedStyle(editor).paddingLeft) : 0;
    return { left: box.left + pad, top: box.top, width: 0, height: Math.min(box.height, lineHeight()) };
  }

  /**
   * The offset one row up or down within a wrapped line, or null to leave the
   * line (the engine then moves by whole lines).
   */
  function moveLine(dir) {
    const text = editor.textContent;
    const from = vim.cursor;
    const here = boxAt(from);
    let best = null;
    let row = null;
    for (let i = from + dir; i >= 0 && i < text.length && text[i] !== "\n"; i += dir) {
      const box = boxAt(i);
      if (Math.abs(box.top - here.top) < here.height / 2) continue; // same row
      row ??= box.top;
      if (Math.abs(box.top - row) >= box.height / 2) break; // gone a row too far
      const distance = Math.abs(box.left - here.left);
      if (!best || distance < best.distance) best = { offset: i, distance };
    }
    return best ? best.offset : null;
  }

  function draw({ follow = false } = {}) {
    const block = on && vim.mode !== "insert" && !wrap.classList.contains("hidden");
    editor.classList.toggle("vim-block", block);
    cursor.classList.toggle("hidden", !block);
    if (!block) return;
    let box = boxAt(vim.cursor);
    if (follow) {
      const view = wrap.getBoundingClientRect();
      const over = box.top + box.height - (view.bottom - 30);
      const under = view.top + 30 - box.top;
      if (over > 0) wrap.scrollTop += over;
      else if (under > 0) wrap.scrollTop -= under;
      if (over > 0 || under > 0) box = boxAt(vim.cursor);
    }
    const view = wrap.getBoundingClientRect();
    cursor.style.left = `${box.left - view.left + wrap.scrollLeft}px`;
    cursor.style.top = `${box.top - view.top + wrap.scrollTop}px`;
    cursor.style.width = `${box.width || lineHeight() * 0.36}px`;
    cursor.style.height = `${box.height}px`;
  }

  function status() {
    const editing = on && !wrap.classList.contains("hidden");
    label.classList.toggle("hidden", !on);
    label.textContent = editing ? vim.status : "VIM";
  }

  const refresh = (options) => {
    status();
    draw(options);
  };

  /** How long a mapping waits for a longer one, as in Vim. */
  const delay = (fn) => {
    const timer = setTimeout(fn, 1000);
    return () => clearTimeout(timer);
  };

  const vim = createVim({ ...host, moveLine, delay, status: () => refresh({ follow: true }) });

  async function loadVimrc() {
    const file = await readVimrc().catch(() => null);
    const config = file && parseVimrc(file.contents);
    vim.configure(config);
    return config && { ...config, path: file.path };
  }

  async function setOn(value) {
    on = value;
    localStorage.setItem(KEY, on ? "on" : "off");
    vim.reset();
    if (on) {
      const config = await loadVimrc();
      if (!wrap.classList.contains("hidden")) {
        editor.focus({ preventScroll: true });
        vim.sync();
      }
      if (config) vim.say(`Vim on · ${config.mapped} mappings from ${config.path}, ${config.skipped} lines skipped`);
      else vim.say("Vim on · no vimrc found");
    }
    refresh();
  }

  // Ahead of the editor's own Enter and Tab handling.
  wrap.addEventListener(
    "keydown",
    (e) => {
      if (!on || e.target !== editor || e.metaKey || e.isComposing) return;
      if (MODIFIERS.includes(e.key) || (e.ctrlKey && e.key === "Tab")) return;
      const inserting = vim.mode === "insert";
      const dead = e.key === "Dead" && !inserting;
      if (dead || vim.key(e.key, { ctrl: e.ctrlKey })) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true
  );

  // Text can also arrive without a key: pasted, or dictated.
  wrap.addEventListener("paste", () => on && vim.track(), true);
  wrap.addEventListener("beforeinput", () => on && vim.track(), true);

  // Outside insert mode, nothing types into the document (accents, dictation…).
  editor.addEventListener("beforeinput", (e) => {
    if (on && vim.mode !== "insert" && !["insertFromPaste", "deleteByCut"].includes(e.inputType)) {
      e.preventDefault();
    }
  });

  // The button may be let go outside the editor, so wait for that anywhere.
  editor.addEventListener("mousedown", () => {
    if (on) vim.track(); // the caret has not moved yet
    document.addEventListener("mouseup", () => on && setTimeout(() => vim.sync()), { once: true });
  });

  // Reading in Preview: j, k, Ctrl+d, Ctrl+u, gg and G scroll.
  let g = false;
  document.addEventListener("keydown", (e) => {
    if (!on || preview.classList.contains("hidden") || e.metaKey || e.altKey) return;
    // The editor keeps focus while hidden, so only real text fields are skipped.
    if (e.target.closest?.("input, textarea")) return;
    const half = preview.clientHeight / 2;
    let by = null;
    if (e.ctrlKey) by = { d: half, u: -half }[e.key] ?? null;
    else if (e.key === "j") by = 60;
    else if (e.key === "k") by = -60;
    else if (e.key === "G") by = preview.scrollHeight;
    else if (e.key === "g" && g) by = -preview.scrollHeight;
    g = !g && e.key === "g" && !e.ctrlKey;
    if (by === null) return;
    e.preventDefault();
    preview.scrollBy({ top: by });
  });

  new ResizeObserver(() => draw()).observe(editor);

  if (on) loadVimrc().then(() => refresh());
  refresh();

  return {
    toggle: () => setOn(!on),
    get on() { return on; },
    get indent() { return on ? vim.indent : "  "; },
    /** The document or view is about to change. */
    leave() { vim.reset(); },
    /** A document is now showing, or was changed from outside the engine. */
    arrive() {
      if (on && !wrap.classList.contains("hidden")) vim.sync();
      refresh();
    },
    reload: () => on && loadVimrc(),
  };
}
