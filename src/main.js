import "./styles.css";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open, save, ask, message } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { marked } from "marked";
import DOMPurify from "dompurify";
import { createBoard } from "./board.js";
import { createStore } from "./board-store.js";
import { highlight } from "./markdown.js";
import { classifyLink, localImagePath, slugify } from "./links.js";
import { createFind } from "./find.js";
import { clearImages, loadImage } from "./images.js";
import { createReference } from "./reference.js";
import { createTabDrag } from "./tab-drag.js";
import { createTerminal } from "./terminal.js";
import { createToc } from "./toc.js";
import { createVimUi } from "./vim-ui.js";
import { initTheme } from "./theme.js";
import { getCurrentWindow } from "@tauri-apps/api/window";

const isTauri = "__TAURI_INTERNALS__" in window;
const MD_EXT = /\.(md|markdown|mdown|txt)$/i;
const MD_FILTERS = [{ name: "Markdown", extensions: ["md", "markdown", "mdown", "txt"] }];
const UNDO_LIMIT = 300;
const COALESCE_MS = 1000;

// ---------- State ----------
// Each tab: { id, path, name, text, saved, undo[], redo[], caret, scroll, lastEdit }
let tabs = [];
let activeId = null;
let nextId = 1;
let composing = false;
let viewMode = "edit"; // "edit" | "preview" | "settings" | "board"

// ---------- Elements ----------
const $ = (id) => document.getElementById(id);
const el = {
  tabs: $("tabs"),
  editor: $("editor"),
  wrap: $("editor-wrap"),
  previewWrap: $("preview-wrap"),
  preview: $("preview"),
  modes: $("modes"),
  settings: $("settings-wrap"),
  boards: $("board-wrap"),
  zoom: $("zoom"),
  zoomLevel: $("zoom-level"),
  back: $("btn-back"),
  forward: $("btn-forward"),
  empty: $("empty"),
  stPath: $("st-path"),
  stStats: $("st-stats"),
  stState: $("st-state"),
};

const active = () => tabs.find((t) => t.id === activeId) || null;
const isDocument = (t) => Boolean(t) && t.mode !== "settings" && t.mode !== "board";
const isDirty = (t) => (t.board ? t.board.hasDraft() : t.text !== t.saved);
const basename = (p) => p.split(/[\\/]/).pop();

const toc = createToc({
  stage: document.querySelector(".stage"),
  views: [
    { wrap: el.wrap, root: el.editor, selector: ".ln.h" },
    { wrap: el.previewWrap, root: el.preview, selector: "h1, h2, h3, h4, h5, h6" },
  ],
  tick: () => isTauri && invoke("haptic_tick"),
});

createReference({
  stage: document.querySelector(".stage"),
  editorWrap: el.wrap,
  tick: () => isTauri && invoke("haptic_tick"),
});

const find = createFind({
  stage: document.querySelector(".stage"),
  views: [
    { wrap: el.wrap, root: el.editor },
    { wrap: el.previewWrap, root: el.preview },
    { wrap: el.boards, root: el.boards },
  ],
});

const terminal = createTerminal({
  panel: $("terminal"),
  showError: (title, text) => showError(title, text),
  ask,
  onClose: () => viewMode === "edit" && el.editor.focus(),
});

// ---------- Selection helpers (text offsets, so the caret survives re-renders) ----------

function getSelectionOffsets() {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const r = sel.getRangeAt(0);
  if (!el.editor.contains(r.startContainer) || !el.editor.contains(r.endContainer)) {
    return null;
  }
  const pre = document.createRange();
  pre.selectNodeContents(el.editor);
  pre.setEnd(r.startContainer, r.startOffset);
  const start = pre.toString().length;
  pre.setEnd(r.endContainer, r.endOffset);
  const end = pre.toString().length;
  return { start, end };
}

function locate(offset) {
  const walker = document.createTreeWalker(el.editor, NodeFilter.SHOW_TEXT);
  let acc = 0;
  let last = null;
  let node;
  while ((node = walker.nextNode())) {
    const len = node.data.length;
    if (offset <= acc + len) return { node, offset: offset - acc };
    acc += len;
    last = node;
  }
  return last ? { node: last, offset: last.data.length } : { node: el.editor, offset: 0 };
}

function setSelectionOffsets(sel) {
  if (!sel) return;
  const text = el.editor.textContent;
  const position = (off) => {
    const o = Math.min(off, text.length);
    // At the end of a text node ending in "\n" the webview draws (and types)
    // the caret before the newline, so target the next line's element instead.
    if (o > 0 && text[o - 1] === "\n") {
      const line = el.editor.children[text.slice(0, o).split("\n").length - 1];
      if (line) return { node: line, offset: 0 };
    }
    return locate(o);
  };
  const s = position(sel.start);
  const e = position(sel.end);
  window.getSelection().setBaseAndExtent(s.node, s.offset, e.node, e.offset);
}

/** Re-render the editor from a tab's text, keeping caret and scroll. */
function paint(t, caret) {
  el.editor.innerHTML = highlight(t.text);
  if (caret && viewMode === "edit") setSelectionOffsets(caret);
  if (t.scroll != null) el.wrap.scrollTop = t.scroll;
}

// ---------- Preview ----------

let imagesLoaded = Promise.resolve();

/** Load the local pictures in some rendered Markdown. fromPath: its file. */
function loadImages(root, fromPath) {
  const loading = [];
  for (const img of root.querySelectorAll("img[src]")) {
    const path = isTauri && localImagePath(img.getAttribute("src"), fromPath);
    if (!path) continue;
    img.removeAttribute("src");
    loading.push(loadImage(img, path));
  }
  return Promise.all(loading);
}

function renderPreview() {
  const t = active();
  if (!t) return;
  // Show YAML front matter as a code block, not as a rule plus a giant heading.
  const source = t.text.replace(
    /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/,
    (_, meta) => "~~~yaml\n" + meta + "\n~~~\n"
  );
  const page = DOMPurify.sanitize(marked.parse(source, { gfm: true }), {
    RETURN_DOM_FRAGMENT: true,
  });
  imagesLoaded = loadImages(page, t.path);
  el.preview.replaceChildren(page);
  if (isTauri) terminal.addButtons(el.preview);

  // Name each heading so "#section" links can find it. (A data attribute, not an
  // id, so a heading can never collide with the app's own element ids.)
  const seen = new Map();
  for (const h of el.preview.querySelectorAll("h1, h2, h3, h4, h5, h6")) {
    const slug = slugify(h.textContent);
    const n = seen.get(slug) || 0;
    seen.set(slug, n + 1);
    h.dataset.slug = n ? `${slug}-${n}` : slug;
  }
}

function scrollToAnchor(anchor) {
  if (!anchor) return;
  if (viewMode !== "preview") setMode("preview");
  const wanted = anchor.toLowerCase();
  const heading = [...el.preview.querySelectorAll("[data-slug]")].find(
    (h) => h.dataset.slug === wanted
  );
  if (heading) toc.scrollToHeading(heading);
}

// ---------- Zoom and settings ----------

function applyZoom() {
  const zoom = active()?.zoom ?? 1;
  el.wrap.style.setProperty("--zoom", zoom);
  el.previewWrap.style.setProperty("--zoom", zoom);
  el.zoomLevel.textContent = `${Math.round(zoom * 100)}%`;
}

/** step: +1 zooms in, -1 zooms out, 0 resets. Applies to the current tab only. */
function zoomBy(step) {
  const t = active();
  if (!isDocument(t)) return;
  const next = step ? Math.round((t.zoom + step * 0.1) * 10) / 10 : 1;
  t.zoom = Math.min(2.5, Math.max(0.5, next));
  applyZoom();
}

function openSettings() {
  let t = tabs.find((x) => x.mode === "settings");
  if (!t) {
    t = makeTab({ name: "Settings", text: "" });
    t.mode = "settings";
    tabs.push(t);
  }
  activate(t.id);
}

// ---------- Boards ----------

const LAST_BOARD = "mdsmyth.board";

const boardIo = {
  read: (folder) => invoke("read_board", { folder }),
  readText: (path) => invoke("read_if_exists", { path }),
  write: (path, contents, expected) => invoke("write_board_file", { path, contents, expected }),
  append: (path, contents) => invoke("append_board_file", { path, contents }),
  trash: (path) => invoke("trash_board_file", { path }),
};

/** A tab showing the board in a folder. page: the ticket to show, if any. */
async function makeBoardTab(folder, page) {
  const io = isTauri ? boardIo : (await import("./board-demo.js")).demoIo(folder);
  const t = makeTab({ text: "" });
  let hadDraft = false;
  t.mode = "board";
  t.board = createBoard(createStore(io, folder), {
    ask: (text, options) => (isTauri ? ask(text, options) : window.confirm(`${options.title}\n\n${text}`)),
    showError,
    openFile: openPath,
    followLink: (href, from) => {
      const link = classifyLink(href, from);
      if (link.type !== "file" || !t.board.open(link.path)) followLink(href, { newTab: true, from });
    },
    loadImages: (root, from) => loadImages(root, from),
    hasUnsaved: (path) => tabs.some((x) => x.path === path && isDirty(x)),
    changed: () => (isTauri ? checkDisk() : updateChrome()),
    draftChanged: () => {
      if (hadDraft !== t.board.hasDraft()) {
        hadDraft = !hadDraft;
        renderTabs();
      }
      updateChrome();
    },
  });
  t.name = t.board.name;
  t.board.restore(page);
  return t;
}

async function openBoard(folder) {
  let t = tabs.find((x) => x.board?.folder === folder);
  if (!t) {
    t = await makeBoardTab(folder);
    tabs.push(t);
  }
  localStorage.setItem(LAST_BOARD, folder);
  activate(t.id);
}

async function pickBoard() {
  if (!isTauri) return openBoard("/Sample board");
  const folder = await open({ directory: true, title: "Choose a folder for the board" });
  if (folder) await openBoard(folder);
}

/** The Board button: the board you have open, or had last, or a new choice. */
function showBoard() {
  const t = tabs.find((x) => x.board);
  if (t) return activate(t.id);
  const last = localStorage.getItem(LAST_BOARD);
  return last ? openBoard(last) : pickBoard();
}

// ---------- Back / Forward ----------

/** Where a tab is right now, so it can be returned to. */
function snapshot(t) {
  const live = t.id === activeId;
  return {
    path: t.path,
    mode: t.mode,
    scroll: live && t.mode === "edit" ? el.wrap.scrollTop : t.scroll,
    previewScroll: live && t.mode === "preview" ? el.previewWrap.scrollTop : t.previewScroll,
  };
}

let travelling = false;

/** direction: "back" or "forward" */
async function travel(direction) {
  const from = active();
  if (from?.board) return direction === "back" && from.board.page() ? from.board.back() : undefined;
  const other = direction === "back" ? "forward" : "back";
  const entry = from?.[direction].at(-1);
  if (!entry || travelling) return;

  const here = from.path ? snapshot(from) : null;
  const open = tabs.find((t) => t.path === entry.path);
  if (open) {
    // Already in a tab (possibly with unsaved edits): go there, don't reload it.
    from[direction].pop();
    if (here) open[other].push(here);
    activate(open.id);
    return;
  }
  if (isDirty(from)) {
    await showError("Unsaved changes", `Save "${from.name}" first, or Shift-click links to keep it open.`);
    return;
  }

  travelling = true;
  try {
    const text = await invoke("read_text_file", { path: entry.path });
    const i = tabs.indexOf(from);
    if (i < 0 || isDirty(from)) return;
    const t = makeTab({ path: entry.path, name: basename(entry.path), text });
    Object.assign(t, entry);
    t.zoom = from.zoom;
    t[direction] = from[direction].slice(0, -1);
    t[other] = here ? [...from[other], here] : from[other];
    tabs.splice(i, 1, t);
    activate(t.id);
  } catch (err) {
    await showError("Could not open file", String(err));
  } finally {
    travelling = false;
  }
}

// ---------- Links ----------

/**
 * Show a document in place of the current tab's. A tab with unsaved changes is
 * never replaced, so the document opens next to it in a new tab instead.
 */
async function openInPlace(path) {
  const from = active();
  if (!from || isDirty(from) || tabs.some((t) => t.path === path)) {
    const origin = from?.path && from.path !== path ? snapshot(from) : null;
    const t = await openPath(path);
    if (t && origin) {
      t.back.push(origin);
      t.forward = [];
      updateChrome();
    }
    return t;
  }
  try {
    const text = await invoke("read_text_file", { path });
    const i = tabs.indexOf(from);
    // The tab may have been closed or edited while the file was loading.
    if (i < 0 || isDirty(from)) return openPath(path);
    const t = makeTab({ path, name: basename(path), text });
    t.zoom = from.zoom;
    if (from.path) t.back = [...from.back, snapshot(from)];
    tabs.splice(i, 1, t);
    activate(t.id);
    return t;
  } catch (err) {
    await showError("Could not open file", String(err));
    return null;
  }
}

/** Web links go to the browser; links to other documents open in a tab. */
async function followLink(href, { newTab = false, from = active()?.path } = {}) {
  const link = classifyLink(href, from);
  if (link.type === "web") {
    if (isTauri) await openUrl(link.url);
    else window.open(link.url, "_blank", "noopener");
  } else if (link.type === "anchor") {
    scrollToAnchor(link.anchor);
  } else if (link.type === "file") {
    const opened = await (newTab ? openPath(link.path) : openInPlace(link.path));
    if (opened) scrollToAnchor(link.anchor);
  } else if (link.type === "unsaved") {
    await showError("Cannot follow link", "Save this document first, so relative links have a folder to start from.");
  } else if (link.type === "unsupported") {
    await showError("Cannot open link", `Only Markdown and text files open in tabs: ${link.target}`);
  }
}

/** Show the editor or the rendered preview for the active tab. */
function showView() {
  const editing = viewMode === "edit";
  el.wrap.classList.toggle("hidden", !editing);
  el.previewWrap.classList.toggle("hidden", viewMode !== "preview");
  el.settings.classList.toggle("hidden", viewMode !== "settings");
  el.boards.classList.toggle("hidden", viewMode !== "board");
  el.modes.classList.toggle("disabled", !isDocument(active()));
  for (const b of el.modes.children) {
    b.classList.toggle("on", b.dataset.mode === viewMode);
  }
  if (viewMode === "preview") renderPreview();
  if (viewMode === "board") {
    const { board } = active();
    if (board.root.parentElement !== el.boards) el.boards.replaceChildren(board.root);
    board.refresh();
  }
}

function setMode(mode) {
  if (mode === viewMode || !isDocument(active())) return;
  const t = active();
  if (viewMode === "edit") {
    t.caret = getSelectionOffsets() || t.caret;
    t.scroll = el.wrap.scrollTop;
  }
  vim.leave();
  viewMode = t.mode = mode;
  showView();
  if (mode === "edit") {
    el.editor.focus();
    setSelectionOffsets(t.caret);
    el.wrap.scrollTop = t.scroll;
  }
  vim.arrive();
}

// ---------- Tabs ----------

function makeTab({ path = null, name, text }) {
  return {
    id: nextId++,
    path,
    name,
    text,
    saved: text,
    undo: [],
    redo: [],
    caret: { start: 0, end: 0 },
    scroll: 0,
    previewScroll: 0,
    zoom: 1,
    mode: path ? "preview" : "edit", // files open to read; blank pages to write
    back: [],
    forward: [],
    lastEdit: 0,
  };
}

function untitledName() {
  const used = new Set(tabs.map((t) => t.name));
  let n = 1;
  while (used.has(n === 1 ? "Untitled.md" : `Untitled ${n}.md`)) n++;
  return n === 1 ? "Untitled.md" : `Untitled ${n}.md`;
}

function newTab(text = "", name = untitledName()) {
  const t = makeTab({ name, text });
  tabs.push(t);
  activate(t.id);
  return t;
}

async function openPath(path) {
  const existing = tabs.find((t) => t.path === path);
  if (existing) {
    activate(existing.id);
    return existing;
  }
  try {
    const text = await invoke("read_text_file", { path });
    const t = makeTab({ path, name: basename(path), text });
    tabs.push(t);
    activate(t.id);
    return t;
  } catch (err) {
    await showError("Could not open file", String(err));
    return null;
  }
}

async function openFileDialog() {
  if (!isTauri) return;
  const picked = await open({ multiple: true, filters: MD_FILTERS });
  if (!picked) return;
  for (const p of Array.isArray(picked) ? picked : [picked]) {
    await openPath(p);
  }
}

function activate(id) {
  vim.leave(); // while the old tab is still the active one
  const prev = active();
  if (prev && viewMode === "edit") {
    prev.caret = getSelectionOffsets() || prev.caret;
    prev.scroll = el.wrap.scrollTop;
  } else if (prev?.board) {
    prev.scroll = el.boards.scrollTop;
  } else if (prev) {
    prev.previewScroll = el.previewWrap.scrollTop;
  }

  const t = tabs.find((x) => x.id === id);
  if (!t) return;
  activeId = id;
  viewMode = t.mode;

  el.empty.classList.add("hidden");
  showView();
  applyZoom();
  el.previewWrap.scrollTop = t.previewScroll;
  if (t.board) el.boards.scrollTop = t.scroll;
  paint(t, t.caret);
  renderTabs();
  updateChrome();
  if (viewMode === "preview") {
    // Pictures add height as they load; restore the position again afterwards.
    const applied = el.previewWrap.scrollTop;
    imagesLoaded.then(() => {
      if (activeId === t.id && el.previewWrap.scrollTop === applied) {
        el.previewWrap.scrollTop = t.previewScroll;
      }
    });
  }
  if (viewMode === "edit") {
    el.editor.focus();
    setSelectionOffsets(t.caret);
    el.wrap.scrollTop = t.scroll;
  }
  vim.arrive();
}

function showEmpty() {
  activeId = null;
  el.wrap.classList.add("hidden");
  el.previewWrap.classList.add("hidden");
  el.settings.classList.add("hidden");
  el.boards.classList.add("hidden");
  el.modes.classList.add("disabled");
  el.empty.classList.remove("hidden");
  renderTabs();
  updateChrome();
}

async function closeTab(id, { force = false } = {}) {
  const t = tabs.find((x) => x.id === id);
  if (!t) return;
  if (isDirty(t) && !force) {
    const discard = await ask(`"${t.name}" has changes that have not been saved.`, {
      title: "Discard unsaved changes?",
      kind: "warning",
      okLabel: "Discard",
      cancelLabel: "Cancel",
    });
    if (!discard) return;
  }
  const idx = tabs.indexOf(t);
  tabs = tabs.filter((x) => x.id !== id);
  if (activeId === id) {
    const next = tabs[idx] || tabs[idx - 1];
    if (next) activate(next.id);
    else showEmpty();
  } else {
    renderTabs();
  }
}

/** Three columns of different heights, to tell a board's tab from a file's. */
function boardIcon() {
  const icon = document.createElement("span");
  icon.className = "tab-icon";
  icon.setAttribute("role", "img");
  icon.setAttribute("aria-label", "Board");
  icon.innerHTML =
    '<svg viewBox="0 0 14 14" aria-hidden="true"><rect x="1" y="1" width="3" height="12" rx="1"/>' +
    '<rect x="5.5" y="1" width="3" height="7" rx="1"/><rect x="10" y="1" width="3" height="10" rx="1"/></svg>';
  return icon;
}

function renderTabs() {
  el.tabs.replaceChildren();
  for (const t of tabs) {
    const tab = document.createElement("div");
    tab.className = "tab" + (t.id === activeId ? " active" : "");
    tab.title = t.path || t.board?.folder || t.name;

    const name = document.createElement("span");
    name.className = "tab-name";
    name.textContent = t.name;

    const dirty = document.createElement("span");
    dirty.className = "dirty";
    dirty.textContent = isDirty(t) ? "●" : "";

    const close = document.createElement("button");
    close.className = "tab-close";
    close.textContent = "×";
    close.title = "Close tab (⌘W)";
    close.onclick = (e) => {
      e.stopPropagation();
      closeTab(t.id);
    };

    tab.append(name, dirty, close);
    if (t.board) tab.prepend(boardIcon());
    tab.onclick = () => activate(t.id);
    el.tabs.append(tab);
  }
  const current = el.tabs.querySelector(".tab.active");
  if (current) current.scrollIntoView({ inline: "nearest", block: "nearest" });
}

createTabDrag({
  strip: el.tabs,
  keepFocus: el.editor,
  // The session is written from this array, so the new order is remembered.
  onMove: (from, to) => tabs.splice(to, 0, ...tabs.splice(from, 1)),
});

function updateChrome() {
  const t = active();
  el.back.disabled = !t?.back.length;
  el.forward.disabled = !t?.forward.length;
  el.zoom.classList.toggle("hidden", !isDocument(t));
  if (t?.board) {
    el.back.disabled = !t.board.page();
    el.stPath.textContent = t.board.folder;
    el.stStats.textContent = t.board.summary();
    el.stState.textContent = isDirty(t) ? "Unsaved text" : "";
    document.title = t.name;
    return;
  }
  if (t && !isDocument(t)) {
    el.stPath.textContent = "Settings";
    el.stStats.textContent = el.stState.textContent = "";
    document.title = "Settings";
    return;
  }
  if (!t) {
    el.stPath.textContent = "No file";
    el.stStats.textContent = "";
    el.stState.textContent = "";
    document.title = "mdsmyth";
    return;
  }
  const words = t.text.trim() ? t.text.trim().split(/\s+/).length : 0;
  const lines = t.text === "" ? 0 : t.text.split("\n").length;
  el.stPath.textContent = t.path || t.name;
  el.stStats.textContent = `${words} words · ${lines} lines`;
  el.stState.textContent = t.stale
    ? "Changed on disk · unsaved changes"
    : isDirty(t) ? "Unsaved changes" : "Saved";
  document.title = (isDirty(t) ? "• " : "") + t.name;
}

// ---------- Editing ----------

/** Called after the DOM changed from user input. Reads the text, records undo, re-renders. */
function onEdited() {
  const t = active();
  if (!t) return;
  const caret = getSelectionOffsets();
  const text = el.editor.textContent;
  if (text === t.text) return;

  const now = Date.now();
  if (!t.group && (now - t.lastEdit > COALESCE_MS || t.undo.length === 0)) {
    t.undo.push({ text: t.text, caret: t.caret });
    if (t.undo.length > UNDO_LIMIT) t.undo.shift();
  }
  t.lastEdit = now;
  t.redo = [];

  t.text = text;
  t.caret = caret || { start: text.length, end: text.length };
  t.scroll = el.wrap.scrollTop; // stay where the user is, not where they were
  paint(t, t.caret);
  renderTabs();
  updateChrome();
}

function undo() {
  if (active()?.board) return void document.execCommand("undo"); // its text boxes
  endGroup();
  const t = active();
  if (!t || t.undo.length === 0) return;
  t.redo.push({ text: t.text, caret: getSelectionOffsets() || t.caret });
  const snap = t.undo.pop();
  restore(t, snap);
}

function redo() {
  if (active()?.board) return void document.execCommand("redo");
  endGroup();
  const t = active();
  if (!t || t.redo.length === 0) return;
  t.undo.push({ text: t.text, caret: getSelectionOffsets() || t.caret });
  const snap = t.redo.pop();
  restore(t, snap);
}

function restore(t, snap) {
  t.lastEdit = 0;
  if (viewMode === "edit") t.scroll = el.wrap.scrollTop;
  t.text = snap.text;
  t.caret = snap.caret;
  paint(t, snap.caret);
  if (viewMode === "preview") renderPreview();
  renderTabs();
  updateChrome();
}

/** Insert plain text at the caret (used for Enter, Tab and paste). */
function insertAtCaret(str) {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return;
  const range = sel.getRangeAt(0);
  if (!el.editor.contains(range.commonAncestorContainer)) return;

  range.deleteContents();
  const node = document.createTextNode(str);
  range.insertNode(node);

  const after = document.createRange();
  after.setStartAfter(node);
  after.collapse(true);
  sel.removeAllRanges();
  sel.addRange(after);

  onEdited();
}

/** Enter: continue lists and block quotes on the next line. */
function enterText() {
  const t = active();
  const sel = getSelectionOffsets();
  if (!t || !sel || sel.start !== sel.end) return "\n";

  const before = t.text.slice(0, sel.start);
  const lineStart = before.lastIndexOf("\n") + 1;
  const line = before.slice(lineStart);
  const m = line.match(/^(\s*)([-*+]|\d+[.)]|>)(\s+(?:\[[ xX]\]\s+)?)?\S/);
  if (!m) return "\n";

  let marker = m[2];
  if (/^\d+/.test(marker)) {
    const n = parseInt(marker, 10) + 1;
    marker = n + marker.slice(String(parseInt(marker, 10)).length);
  }
  const box = m[3] && m[3].includes("[") ? m[3].replace(/\[[xX]\]/, "[ ]") : m[3] || " ";
  return "\n" + m[1] + marker + box;
}

// ---------- Saving ----------

function withMdExtension(p) {
  return /\.(md|markdown|mdown|txt)$/i.test(p) ? p : p + ".md";
}

/** Ask before saving over changes another program made to the file. */
async function confirmOverwrite(t, contents) {
  const disk = await invoke("read_if_exists", { path: t.path });
  if (disk === null || disk === t.saved || disk === contents) return true;
  return ask(
    `"${t.name}" was changed by another program since you opened it.\n\n` +
      "Overwrite replaces those changes with yours. To keep both, cancel and use Save As (⇧⌘S).",
    { title: "File changed on disk", kind: "warning", okLabel: "Overwrite", cancelLabel: "Cancel" }
  );
}

/** Pick up outside edits: reload untouched tabs, flag edited ones. */
async function checkDisk() {
  for (const t of [...tabs]) {
    if (!t.path) continue;
    let disk;
    try {
      disk = await invoke("read_if_exists", { path: t.path });
    } catch {
      continue;
    }
    if (disk === null || disk === t.saved) {
      t.stale = false;
    } else if (isDirty(t)) {
      t.stale = disk !== t.text;
    } else {
      t.undo.push({ text: t.text, caret: t.caret });
      t.text = t.saved = disk;
      if (t.id === activeId) {
        if (viewMode === "edit") {
          t.scroll = el.wrap.scrollTop;
          paint(t, null);
        } else renderPreview();
      }
    }
  }
  renderTabs();
  updateChrome();
}

async function saveTab(t, { saveAs = false } = {}) {
  if (t.board) return t.board.save();
  if (!isTauri || t.mode === "settings") return false;
  try {
    if (!t.path || saveAs) {
      const picked = await save({ defaultPath: t.name, filters: MD_FILTERS });
      if (!picked) return false;
      t.path = withMdExtension(picked);
      t.name = basename(t.path);
    }
    const contents = t.text;
    if (!saveAs && !(await confirmOverwrite(t, contents))) return false;
    await invoke("write_text_file", { path: t.path, contents });
    t.saved = contents;
    t.stale = false;
    renderTabs();
    updateChrome();
    return true;
  } catch (err) {
    await showError("Could not save file", String(err));
    return false;
  }
}

async function saveActive(opts) {
  const t = active();
  if (t) await saveTab(t, opts);
}

async function showError(title, text) {
  if (isTauri) {
    await message(text, { title, kind: "error" });
  } else {
    console.error(title, text);
  }
}

// ---------- Session ----------

let lastSession = "";
let sessionQueue = Promise.resolve();
let sessionTimer = 0;
let quitting = false;

/**
 * The open tabs, as stored between launches. Unsaved text is included so that
 * nothing is lost if the app is closed in a way that skips the quit warning.
 */
function serializeSession({ keepUnsaved }) {
  const docs = tabs.filter(
    (t) => t.board || (t.mode !== "settings" && (t.path || (keepUnsaved && t.text)))
  );
  return JSON.stringify({
    active: Math.max(0, docs.findIndex((t) => t.id === activeId)),
    tabs: docs.map((t) => t.board ? { mode: "board", folder: t.board.folder, page: t.board.page() } : ({
      ...snapshot(t),
      name: t.name,
      zoom: t.zoom,
      back: t.back,
      forward: t.forward,
      ...(keepUnsaved && isDirty(t) ? { text: t.text, saved: t.saved } : {}),
    })),
  });
}

function writeSession(options) {
  const contents = serializeSession(options);
  if (contents !== lastSession) {
    lastSession = contents;
    sessionQueue = sessionQueue
      .then(() => invoke("save_session", { contents }))
      .catch((err) => console.error("Could not save session", err));
  }
  return sessionQueue;
}

const startSessionTimer = () => {
  sessionTimer = setInterval(() => writeSession({ keepUnsaved: true }), 1000);
};

async function restoreSession() {
  let stored;
  try {
    stored = await invoke("load_session");
  } catch (err) {
    // Leave the file alone rather than overwrite what could not be read.
    console.error("Could not load session", err);
    return;
  }
  try {
    const session = JSON.parse(stored || "{}");
    let current = null;
    for (const [i, entry] of (session.tabs || []).entries()) {
      if (entry.mode === "board") {
        const t = await makeBoardTab(entry.folder, entry.page);
        tabs.push(t);
        if (i === session.active) current = t;
        continue;
      }
      const { text, saved, ...state } = entry;
      const unsaved = typeof text === "string";
      const disk = state.path
        ? await invoke("read_if_exists", { path: state.path }).catch(() => null)
        : null;
      if (!unsaved && disk === null) continue; // the file is gone
      const t = makeTab({ path: state.path, name: state.name, text: unsaved ? text : disk });
      Object.assign(t, state);
      if (unsaved) t.saved = disk === text ? text : saved ?? "";
      tabs.push(t);
      if (i === session.active) current = t;
    }
    const t = current || tabs[0];
    if (t) activate(t.id);
  } catch (err) {
    console.error("Could not restore session", err);
  }
  startSessionTimer();
}

async function requestQuit() {
  if (quitting) return;
  quitting = true;
  const unsaved = tabs.filter(isDirty);
  if (unsaved.length) {
    const names = unsaved.map((t) => `• ${t.name}`).join("\n");
    const discard = await ask(`These have changes that have not been saved:\n\n${names}`, {
      title: "Quit without saving?",
      kind: "warning",
      okLabel: "Quit Without Saving",
      cancelLabel: "Cancel",
    });
    if (!discard) {
      quitting = false;
      return;
    }
  }
  clearInterval(sessionTimer);
  await writeSession({ keepUnsaved: false });
  await invoke("exit_app");
}

// ---------- Vim mode ----------

/** End the undo step that a Vim command or insert session opened. */
function endGroup() {
  const t = active();
  if (!t?.group) return;
  if (t.group.text !== t.text) {
    t.undo.push(t.group);
    if (t.undo.length > UNDO_LIMIT) t.undo.shift();
    t.redo = [];
  }
  t.group = null;
  t.lastEdit = 0;
}

const caretNow = () => getSelectionOffsets() || active()?.caret || { start: 0, end: 0 };

function select(start, end) {
  const t = active();
  if (!t) return;
  t.caret = { start, end };
  setSelectionOffsets(t.caret);
}

const vim = createVimUi({
  editor: el.editor,
  wrap: el.wrap,
  preview: el.previewWrap,
  label: $("st-vim"),
  readVimrc: async () => (isTauri ? invoke("read_vimrc") : null),
  host: {
    text: () => active()?.text ?? "",
    selection: caretNow,
    select,
    checkpoint() {
      const t = active();
      if (t) t.group ??= { text: t.text, caret: caretNow() };
    },
    edit(text, caret) {
      const t = active();
      if (!t || text === t.text) return select(caret, caret);
      t.text = text;
      t.caret = { start: caret, end: caret };
      t.scroll = el.wrap.scrollTop;
      paint(t, t.caret);
      renderTabs();
      updateChrome();
    },
    endGroup,
    undo,
    redo,
    halfPage: () => Math.max(1, Math.floor(el.wrap.clientHeight / 2 / parseFloat(getComputedStyle(el.editor).lineHeight))),
    copy: (str) => navigator.clipboard?.writeText(str).catch(() => {}),
    async command(name) {
      const t = active();
      if (!t) return;
      if (name === "w") return saveActive();
      if (name === "q") return closeTab(t.id);
      if (name === "q!") return closeTab(t.id, { force: true });
      // :wq and :x close only once the save has succeeded.
      if (!isDirty(t) || (await saveTab(t))) closeTab(t.id);
    },
  },
});

// ---------- Events ----------

el.editor.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.isComposing) {
    e.preventDefault();
    insertAtCaret(enterText());
  } else if (e.key === "Tab" && !e.shiftKey) {
    e.preventDefault();
    insertAtCaret(vim.indent);
  }
});

el.editor.addEventListener("paste", (e) => {
  e.preventDefault();
  const text = (e.clipboardData.getData("text/plain") || "").replace(/\r\n?/g, "\n");
  insertAtCaret(text);
  if (vim.on) vim.arrive();
});

el.editor.addEventListener("compositionstart", () => (composing = true));
el.editor.addEventListener("compositionend", () => {
  composing = false;
  onEdited();
});
el.editor.addEventListener("input", (e) => {
  if (!composing) onEdited();
  // Vim's selection was just cut, so its offsets no longer hold.
  if (vim.on && e.inputType === "deleteByCut") vim.arrive();
});

for (const b of el.modes.children) b.onclick = () => setMode(b.dataset.mode);

// Click follows a link in place; Shift-click opens it in a new tab.
// Links never navigate the app window itself; see followLink.
el.preview.addEventListener("click", (e) => {
  const a = e.target.closest("a");
  if (!a) return;
  e.preventDefault();
  followLink(a.getAttribute("href"), { newTab: e.shiftKey });
});

// Edit mode works the same way on a link's label. Option-click puts the caret
// there instead, for editing the label.
const editorLink = (e) => (e.altKey ? null : e.target.closest(".lk"));

el.editor.addEventListener("mousedown", (e) => {
  // Stop Shift-click from extending the text selection up to the link.
  if (e.shiftKey && editorLink(e)) e.preventDefault();
});

el.editor.addEventListener("click", (e) => {
  const label = editorLink(e);
  if (!label) return;
  // A drag that selects text is not a click on the link.
  if (!e.shiftKey && !window.getSelection().isCollapsed) return;
  // The URL is in the dimmed "](url)" right after the label.
  const url = label.nextElementSibling?.textContent.match(/^\]\((.*)\)$/);
  if (url) followLink(url[1], { newTab: e.shiftKey });
});

// Cmd+E toggles Edit / Preview.
document.addEventListener("keydown", (e) => {
  if (e.metaKey && e.key.toLowerCase() === "e") {
    e.preventDefault();
    setMode(viewMode === "edit" ? "preview" : "edit");
  }
});

// Ctrl+Tab / Ctrl+Shift+Tab cycle tabs (menu handles the rest).
document.addEventListener("keydown", (e) => {
  if (e.ctrlKey && e.key === "Tab" && tabs.length > 1) {
    e.preventDefault();
    const i = tabs.findIndex((t) => t.id === activeId);
    const step = e.shiftKey ? -1 : 1;
    activate(tabs[(i + step + tabs.length) % tabs.length].id);
  }
});

el.back.onclick = () => travel("back");
el.forward.onclick = () => travel("forward");
$("btn-settings").onclick = () => openSettings();
$("zoom-in").onclick = () => zoomBy(1);
$("zoom-out").onclick = () => zoomBy(-1);
el.zoomLevel.onclick = () => zoomBy(0);
const STORAGE_KEY = "mdsmyth.settings";
const JSON_FILTERS = [{ name: "Theme", extensions: ["json"] }];

initTheme(el.settings, {
  // A file in the app's config folder; localStorage only for the browser preview.
  load: async () =>
    (isTauri ? await invoke("load_settings") : null) ??
    localStorage.getItem(STORAGE_KEY) ??
    localStorage.getItem("mdsmyth.theme"), // from earlier versions
  save: async (contents) =>
    isTauri ? invoke("save_settings", { contents }) : localStorage.setItem(STORAGE_KEY, contents),
  importFile: async () => {
    if (!isTauri) return null;
    const path = await open({ filters: JSON_FILTERS });
    return path ? invoke("read_text_file", { path }) : null;
  },
  exportFile: async (name, contents) => {
    if (!isTauri) return;
    const fileName = name.replace(/[^\p{L}\p{N} _-]/gu, "").trim() || "theme";
    const path = await save({ defaultPath: `${fileName}.theme.json`, filters: JSON_FILTERS });
    if (path) await invoke("write_text_file", { path, contents });
  },
  setWindowTheme: (theme) => isTauri && getCurrentWindow().setTheme(theme),
  showError,
});
$("btn-new").onclick = () => newTab();
$("empty-new").onclick = () => newTab();
$("btn-open").onclick = () => openFileDialog();
$("empty-open").onclick = () => openFileDialog();
$("btn-board").onclick = () => showBoard();
$("btn-save").onclick = () => saveActive();

// Native menu (File / Edit) emits these ids; see src-tauri/src/lib.rs.
const menuActions = {
  new: () => newTab(),
  open: () => openFileDialog(),
  open_board: () => pickBoard(),
  save: () => saveActive(),
  save_as: () => saveActive({ saveAs: true }),
  close_tab: () => activeId !== null && closeTab(activeId),
  back: () => travel("back"),
  forward: () => travel("forward"),
  settings: () => openSettings(),
  zoom_in: () => zoomBy(1),
  zoom_out: () => zoomBy(-1),
  zoom_reset: () => zoomBy(0),
  find: () => find.open(),
  vim: () => vim.toggle(),
  find_next: () => find.step(1),
  find_previous: () => find.step(-1),
  quit: () => requestQuit(),
  // While typing in the terminal, these must not change the document behind it.
  undo: () => { if (terminal.focused) return; vim.leave(); undo(); vim.arrive(); },
  redo: () => { if (terminal.focused) return; vim.leave(); redo(); vim.arrive(); },
};

if (isTauri) {
  listen("menu", (e) => menuActions[e.payload]?.());

  // Drag .md files onto the window to open them.
  getCurrentWebview().onDragDropEvent((event) => {
    if (event.payload.type === "drop") {
      for (const p of event.payload.paths) {
        if (MD_EXT.test(p)) openPath(p);
      }
    }
  });
} else {
  // The native menu owns this shortcut in the app.
  document.addEventListener("keydown", (e) => {
    if (e.metaKey && e.shiftKey && e.key.toLowerCase() === "v") {
      e.preventDefault();
      vim.toggle();
    }
  });

  // Browser preview (no native shell): open a sample so the editor can be seen.
  newTab(
    "# Hello, mdsmyth\n\nThis is **live** Markdown with *formatting applied* as you type.\n\n## Lists\n\n- A bullet with `inline code`\n- Another with a [link](https://example.com)\n\n> A block quote\n\n```js\nconst x = 1;\n```\n",
    "sample.md"
  );
  // (table and link sample for checking the preview)
  active().text += "\n| Name | Qty |\n|:-----|----:|\n| Apples | 3 |\n| [Docs](https://example.com) | 12 |\n";
  paint(active(), null);
}

if (isTauri) {
  showEmpty();
  restoreSession();
  getCurrentWindow().onCloseRequested((e) => {
    e.preventDefault();
    requestQuit();
  });
  getCurrentWindow().onFocusChanged(({ payload: focused }) => {
    if (!focused) return;
    clearImages();
    vim.reload();
    if (viewMode === "preview" && el.preview.querySelector("img")) renderPreview();
    checkDisk();
    active()?.board?.refresh();
  });
}
