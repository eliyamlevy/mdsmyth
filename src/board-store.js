// The files of one board folder:
//
//   board.md           column names and order
//   tickets/*.md       tickets (.md files directly in the folder count too)
//   epics/*.md         epics
//   comments/<id>.md   comments on one ticket or epic
//   .history/<id>.jsonl  every version of it
//
// `io` does the actual reading and writing, so tests can use memory instead.

import * as T from "./ticket.js";

/** The error text from io.write when a file is not what we last read. */
export const CHANGED = "changed-on-disk";

const base = (path) => path.split("/").pop();
const isConflict = (err) => String(err?.message ?? err) === CHANGED;

export function createStore(io, folder) {
  const state = { columns: [], done: "", tickets: [], epics: [], skipped: [] };
  let boardText = null;
  let queue = Promise.resolve();

  /** One thing at a time, so a refresh never sees a change half made. */
  const enqueue = (work) => {
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
  };

  const logPath = (id) => `${folder}/.history/${id}.jsonl`;
  const commentsPath = (id) => `${folder}/comments/${id}.md`;
  const append = (id, entry) => io.append(logPath(id), T.logLine(entry));
  const now = () => new Date().toISOString();

  async function load() {
    const files = await io.read(folder);
    boardText = files.board;
    Object.assign(state, T.parseBoard(boardText));
    state.skipped = files.skipped;

    const byId = (list, ext) => new Map(list.map((f) => [base(f.path).slice(0, -ext.length), f.text]));
    const logs = byId(files.history, ".jsonl");
    const comments = byId(files.comments, ".md");

    // A copied file has its original's id. The older file keeps it.
    const ids = new Set();
    const owner = new Map();
    const all = [...files.tickets, ...files.epics];
    for (const f of [...all].sort((a, b) => a.created - b.created)) {
      const { id } = T.parseTicket(f.text, base(f.path));
      if (id && !ids.has(id)) owner.set(f.path, id);
      ids.add(id);
    }

    const build = async (kind, f) => {
      const name = base(f.path);
      const item = { ...T.parseTicket(f.text, name), kind, name, path: f.path, text: f.text };
      item.fileCreated = new Date(f.created).toISOString();
      item.id = owner.get(f.path) || "";
      const log = item.id ? T.parseLog(logs.get(item.id)) : [];
      const last = log.findLast((e) => typeof e.text === "string");
      if (last && last.text !== f.text) {
        // Edited in the file itself, here or in another program.
        const at = new Date(Math.max(f.modified, Date.parse(log.at(-1).at))).toISOString();
        const entry = { at, outside: true, text: f.text };
        await append(item.id, entry);
        log.push(entry);
      }
      item.events = T.events(log, name);
      item.commentsText = item.id ? comments.get(item.id) ?? null : null;
      item.comments = T.parseComments(item.commentsText);
      const created = Date.parse(item.created) ? item.created : item.fileCreated;
      if (!item.events.length) item.events.push({ at: created, created: true, changes: [] });
      item.createdAt = item.events[0].at;
      item.updatedAt = item.events.at(-1).at;
      item.since = item.events.findLast(
        (e) => e.created || e.changes.some((c) => c.field === "Status")
      ).at;
      return item;
    };
    state.tickets = await Promise.all(files.tickets.map((f) => build("ticket", f)));
    state.epics = (await Promise.all(files.epics.map((f) => build("epic", f)))).sort((a, b) =>
      a.createdAt.localeCompare(b.createdAt)
    );
    return state;
  }

  const find = (path) => [...state.tickets, ...state.epics].find((i) => i.path === path);

  /** Current version of a file; it may have been deleted since it was shown. */
  function need(path) {
    const item = find(path);
    if (!item) throw new Error("This file is no longer in the board folder.");
    return item;
  }

  /** Run a change; if the file moved on underneath us, reread it and try again. */
  async function retrying(work) {
    try {
      await work();
    } catch (err) {
      if (!isConflict(err)) throw err;
      await load();
      await work();
    } finally {
      await load();
    }
  }

  /**
   * Write a change and log it. A file that was never changed from the board
   * gets an id here, and a first log entry holding how it was before.
   */
  async function write(item, change) {
    let text = item.text;
    const before = { at: item.createdAt, text };
    const isNew = !item.id || (await io.readText(logPath(item.id))) === null;
    if (!item.id) {
      item.id = T.newId();
      text = T.setField(text, "id", item.id);
      if (!item.created) text = T.setField(text, "created", item.createdAt);
    }
    text = change(text);
    if (text !== item.text) await io.write(item.path, text, item.text);
    if (isNew) await append(item.id, before);
    if (text !== item.text) await append(item.id, { at: now(), text });
  }

  async function create(dir, title, fields) {
    const id = T.newId();
    const text = T.newTicketText({ ...fields, title, id, created: now() });
    for (let n = 1; ; n++) {
      const path = `${folder}/${dir}/${T.fileNameFor(title, n)}`;
      // Names are used to refer to tickets, so avoid ones used elsewhere too.
      if ([...state.tickets, ...state.epics].some((i) => i.name === base(path))) continue;
      try {
        await io.write(path, text, null);
      } catch (err) {
        if (isConflict(err) && n < 1000) continue;
        throw err;
      }
      await append(id, { at: now(), text });
      await load();
      return path;
    }
  }

  /** The tickets that name a file as their epic, parent or blocker, and in which fields. */
  function linksTo(item) {
    const kinds = item.kind === "epic" ? { epic: "epic" } : { parent: "parent", blocked_by: "blockedBy" };
    return state.tickets
      .filter((t) => t.path !== item.path)
      .map((ticket) => ({
        ticket,
        fields: Object.keys(kinds).filter((f) =>
          [item.name, item.name.replace(/\.md$/, "")].includes(ticket[kinds[f]])
        ),
      }))
      .filter((l) => l.fields.length);
  }

  const editComments = (path, note, change) =>
    enqueue(() =>
      retrying(async () => {
        const item = need(path);
        await write(item, (t) => t);
        const text = T.formatComments(change(item.comments));
        await io.write(commentsPath(item.id), text, item.commentsText);
        await append(item.id, { at: now(), note });
      })
    );

  return {
    state,
    folder,
    find,
    load: () => enqueue(load),

    /** change: the file's text -> its new text */
    update: (path, change) =>
      enqueue(() =>
        retrying(async () => {
          const item = need(path);
          if (change(item.text) === item.text) return;
          await write(item, change);
        })
      ),

    linksTo: (path) => linksTo(need(path)),

    /** Move a ticket or epic to the Trash, then clear the links to it. */
    remove: (path) =>
      enqueue(async () => {
        await load();
        const item = need(path);
        const links = linksTo(item);
        await io.trash(path);
        await load();
        // Another file of the same name, elsewhere in the folder, still fits the links.
        const others = item.kind === "epic" ? state.epics : state.tickets;
        if (others.some((o) => o.name === item.name)) return;
        for (const { ticket, fields } of links) {
          const clear = (text) => fields.reduce((s, f) => T.setField(s, f, ""), text);
          await retrying(() => write(need(ticket.path), clear));
        }
      }),

    createTicket: (title, fields) => enqueue(() => create("tickets", title, fields)),
    createEpic: (title) => enqueue(() => create("epics", title, {})),

    /** change: { columns, done } -> the same, changed */
    configure: (change) =>
      enqueue(() =>
        retrying(async () => {
          const next = change({ columns: state.columns.map((c) => ({ ...c })), done: state.done });
          await io.write(`${folder}/board.md`, T.setBoard(boardText, base(folder), next), boardText);
        })
      ),

    addComment: (path, text) =>
      editComments(path, "Comment added", (list) => [...list, { at: now(), id: T.newId(), edited: "", text }]),
    editComment: (path, id, text) =>
      editComments(path, "Comment edited", (list) =>
        list.map((c) => (c.id === id ? { ...c, text, edited: now() } : c))
      ),
    deleteComment: (path, id) =>
      editComments(path, "Comment deleted", (list) => list.filter((c) => c.id !== id)),
  };
}
