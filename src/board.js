// The board: columns of tickets, and a page for each ticket or epic.
// What is on disk and how it changes is in board-store.js and ticket.js.

import "./board.css";
import { marked } from "marked";
import DOMPurify from "dompurify";
import { createCardDrag } from "./board-drag.js";
import * as T from "./ticket.js";

const DAY = 864e5;
const EPIC_COLORS = ["italic", "h3", "marker", "code", "link", "quote"];
const HISTORY_SHOWN = 15;

/** Make an element. Attributes starting with "on" are event handlers. */
function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith("on") || k === "value" || k === "checked") node[k] = v;
    else node.setAttribute(k, v === true ? "" : v);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

const stamp = (iso) =>
  new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: new Date(iso).getFullYear() === new Date().getFullYear() ? undefined : "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

function ago(iso) {
  const minutes = Math.floor((Date.now() - Date.parse(iso)) / 6e4);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h ago`;
  return plural(Math.floor(minutes / 1440), "day") + " ago";
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const daysIn = (t) => Math.max(0, Math.floor((Date.now() - Date.parse(t.since)) / DAY));
const time = (iso) => h("time", { datetime: iso, title: new Date(iso).toLocaleString() }, stamp(iso));

function daysUntil(due) {
  const [y, m, d] = due.split("-").map(Number);
  return Math.round((new Date(y, m - 1, d) - new Date().setHours(0, 0, 0, 0)) / DAY);
}

function dueLabel(due) {
  const n = daysUntil(due);
  if (n === 0) return "Due today";
  return n > 0 ? `Due in ${plural(n, "day")}` : `${plural(-n, "day")} overdue`;
}

/** An epic or ticket that another file names, with or without ".md". */
const byName = (list, ref) => (ref ? list.find((i) => i.name === ref || i.name === `${ref}.md`) : undefined);

/**
 * store: see board-store.js
 * app: what the board needs from the rest of the window
 *   ask, showError, openFile(path), followLink(href, fromPath),
 *   loadImages(root, fromPath), hasUnsaved(path), changed(), draftChanged()
 */
export function createBoard(store, app) {
  const { state } = store;
  const root = h("div", { class: "board" });
  const name = store.folder.split("/").filter(Boolean).pop() || "Board";

  let page = null; // path of the open ticket or epic
  const filter = new Set(); // file names of the epics being shown; empty shows everything
  let allEpics = false; // whether the row of epics is opened out
  let adding = null; // a column key, or "epic:"
  let failure = "";
  let loaded = false;
  let showColumns = false;
  let showSource = false;
  let allHistory = false;
  let columnNote = "";
  let choosingDue = null; // path of a ticket about to get a due date

  // Text not saved yet. Kept outside the DOM, so redrawing never loses it.
  const comments = new Map(); // path -> new comment
  const commentEdits = new Map(); // comment id -> text
  const edits = new Map(); // path -> { title, body, base }

  const item = () => (page ? store.find(page) : null);
  const isDone = (t) => T.columnOf(t.status, state.columns)?.key === state.done;
  const statusName = (s) => T.columnOf(s, state.columns)?.name || s || "Unsorted";
  const titleOf = (list, ref) => byName(list, ref)?.title || ref;
  const epicColor = (e) => `var(--${EPIC_COLORS[state.epics.indexOf(e) % EPIC_COLORS.length]})`;
  const chosenEpics = () => [...filter].map((f) => byName(state.epics, f)).filter(Boolean);
  const ticketsIn = (epic) => state.tickets.filter((t) => byName(state.epics, t.epic) === epic);
  const parentOf = (t) => {
    const parent = byName(state.tickets, t.parent);
    return parent === t ? undefined : parent;
  };
  const subTickets = (t) => state.tickets.filter((c) => parentOf(c) === t);
  /** Parent, grandparent and so on. Files can be edited into a loop, so watch for one. */
  function ancestors(t) {
    const list = [];
    for (let p = parentOf(t); p && !list.includes(p); p = parentOf(p)) list.push(p);
    return list;
  }
  const isAbove = (t, other) => ancestors(other).includes(t);
  /**
   * The tickets that get a card. Sub-tickets are shown on their parent's page
   * instead, unless the parent has no card itself (or they are in a loop).
   */
  function carded(matches = () => true) {
    return state.tickets.filter(
      (t) => matches(t) && (isAbove(t, t) || !ancestors(t).some(matches))
    );
  }
  const blocker = (t) => {
    const other = byName(state.tickets, t.blockedBy);
    return other && !isDone(other) && !isDone(t) ? other : null;
  };

  const changedEdit = (e) => e.title !== e.base.title || e.body !== e.base.body;
  const hasDraft = () =>
    [...comments.values()].some((c) => c.trim()) ||
    commentEdits.size > 0 ||
    [...edits.values()].some(changedEdit);

  // ---------- Doing things ----------

  async function refresh() {
    try {
      await store.load();
      failure = "";
    } catch (err) {
      failure = String(err?.message ?? err);
    }
    loaded = true;
    render();
    app.draftChanged();
  }

  /** Make a change, then redraw. True if it worked. */
  async function run(work, path) {
    let ok = false;
    if (path && app.hasUnsaved(path)) {
      await app.showError(
        "Unsaved changes",
        `"${path.split("/").pop()}" is open in another tab with unsaved changes. Save it there first.`
      );
    } else {
      try {
        await work();
        ok = true;
      } catch (err) {
        await app.showError("Could not save the change", String(err?.message ?? err));
      }
    }
    render();
    await app.changed();
    return ok;
  }

  const set = (t, change) => run(() => store.update(t.path, change), t.path);

  function open(path) {
    page = path;
    showSource = allHistory = false;
    choosingDue = adding = null;
    render();
    root.parentElement?.scrollTo(0, 0);
    root.querySelector("[data-key=back]")?.focus({ preventScroll: true });
    app.draftChanged();
  }

  function back() {
    const from = page;
    page = adding = null;
    render();
    root.querySelector(`[data-key="card ${CSS.escape(from)}"]`)?.focus();
    app.draftChanged();
  }

  async function saveEdit(t) {
    const draft = edits.get(t.path);
    if (!draft) return false;
    if (!draft.title.trim()) {
      const error = root.querySelector(".board-error");
      if (error) error.textContent = "Enter a title.";
      root.querySelector("[data-key=title]")?.focus();
      return false;
    }
    if (t.title !== draft.base.title || t.body !== draft.base.body) {
      const overwrite = await app.ask("This was changed somewhere else while you were editing it.", {
        title: "Replace the newer version?",
        kind: "warning",
        okLabel: "Replace",
        cancelLabel: "Cancel",
      });
      if (!overwrite) return false;
    }
    const ok =
      !changedEdit(draft) ||
      (await run(() => store.update(t.path, (text) => T.setContent(text, t.name, draft)), t.path));
    if (ok) {
      edits.delete(t.path);
      render();
      app.draftChanged();
    }
    return ok;
  }

  async function cancelEdit(t) {
    const discard =
      !changedEdit(edits.get(t.path)) ||
      (await app.ask("Your edits to this description will be lost.", {
        title: "Discard edits?",
        kind: "warning",
        okLabel: "Discard",
        cancelLabel: "Keep Editing",
      }));
    if (!discard) return;
    edits.delete(t.path);
    render();
    app.draftChanged();
  }

  async function addComment(t) {
    const text = (comments.get(t.path) || "").trim();
    if (!text) return;
    // Cleared first so a second press cannot post it twice.
    comments.delete(t.path);
    if (!(await run(() => store.addComment(t.path, text), t.path))) comments.set(t.path, text);
    render();
    app.draftChanged();
  }

  async function saveComment(t, c) {
    const text = commentEdits.get(c.id)?.trim();
    if (!text) return;
    if (text === c.text || (await run(() => store.editComment(t.path, c.id, text), t.path))) {
      commentEdits.delete(c.id);
    }
    render();
    app.draftChanged();
  }

  async function removeComment(t, c) {
    const yes = await app.ask("This cannot be undone.", {
      title: "Delete this comment?",
      kind: "warning",
      okLabel: "Delete",
      cancelLabel: "Cancel",
    });
    if (yes) await run(() => store.deleteComment(t.path, c.id), t.path);
  }

  async function remove(t) {
    const links = store.linksTo(t.path);
    const open = links.map((l) => l.ticket).find((l) => app.hasUnsaved(l.path));
    if (open) {
      await app.showError("Unsaved changes", `"${open.name}" links to this and has unsaved changes in another tab. Save it there first.`);
      return;
    }
    const count = (field) => links.filter((l) => l.fields.includes(field)).length;
    const stay = (n, what) =>
      n ? ` ${n === 1 ? `Its ${what} stays` : `Its ${n} ${what}s stay`} on the board.` : "";
    const effect =
      stay(count("epic"), "ticket") +
      stay(count("parent"), "sub-ticket") +
      (count("blocked_by") ? ` ${plural(count("blocked_by"), "ticket")} will no longer be waiting on it.` : "");
    const yes = await app.ask(`The file goes to the Trash, so you can put it back from Finder.${effect}`, {
      title: `Delete the ${t.kind} “${t.title}”?`,
      kind: "warning",
      okLabel: "Delete",
      cancelLabel: "Cancel",
    });
    if (!yes) return;
    await run(() => store.remove(t.path), t.path);
    if (store.find(t.path)) return; // it could not be moved
    edits.delete(t.path);
    comments.delete(t.path);
    for (const c of t.comments) commentEdits.delete(c.id);
    if (t.kind === "epic") filter.delete(t.name);
    if (page === t.path) page = null;
    render();
    app.draftChanged();
  }

  const drag = createCardDrag({
    root,
    onDrop: (path, column) => {
      const t = store.find(path);
      if (t && T.columnOf(t.status, state.columns)?.key !== column) {
        set(t, (text) => T.setField(text, "status", column));
      }
    },
    onEnd: () => render(),
  });

  // ---------- Pieces ----------

  const button = (label, onclick, props = {}) =>
    h("button", { type: "button", class: "wf-btn", onclick, ...props }, label);

  const bars = (p) =>
    p > 0 &&
    h(
      "span",
      { class: "bars", role: "img", "aria-label": `${T.PRIORITIES[p]} priority`, title: `${T.PRIORITIES[p]} priority` },
      [1, 2, 3].map((i) => h("i", { class: i <= p ? "on" : null }))
    );

  const meter = (part, color) =>
    h("span", { class: "meter" }, h("i", { style: `width:${Math.round(part * 100)}%;background:${color}` }));

  const epicName = (e) => h("span", { class: "epic-name", style: `color:${epicColor(e)}` }, e.title);

  function ring(list) {
    const done = list.filter((x) => x.done).length;
    const box = h("span", { class: "ring", title: `${done} of ${list.length} done` });
    box.innerHTML =
      '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6"/>' +
      '<circle class="on" cx="8" cy="8" r="6" pathLength="100" transform="rotate(-90 8 8)"/></svg>';
    box.querySelector(".on").setAttribute("stroke-dasharray", `${(done / list.length) * 100} 100`);
    box.append(`${done}/${list.length}`);
    return box;
  }

  function card(t) {
    const epic = byName(state.epics, t.epic);
    const blocked = blocker(t);
    const parent = parentOf(t);
    const subs = subTickets(t);
    const list = T.tasks(t.body);
    const due = t.due && !isDone(t);
    const total = due ? Math.max(DAY, new Date(t.due) - Date.parse(t.createdAt)) : 0;
    const left = due ? Math.min(1, Math.max(0, (daysUntil(t.due) * DAY) / total)) : 0;
    return h(
      "button",
      {
        type: "button",
        class: `card${blocked ? " blocked" : ""}`,
        "data-key": `card ${t.path}`,
        "data-path": t.path,
        onclick: () => open(t.path),
      },
      epic && epicName(epic),
      parent && h("span", { class: "card-parent" }, `↳ ${parent.title}`),
      h("span", { class: "card-title" }, h("span", {}, t.title), bars(t.priority)),
      blocked && h("span", { class: "warn" }, `Waiting on ${blocked.title}`),
      due && meter(left, daysUntil(t.due) < 3 ? "var(--code)" : "var(--marker)"),
      due && h("span", { class: daysUntil(t.due) < 0 ? "warn" : null }, dueLabel(t.due)),
      t.tags.length > 0 && h("span", { class: "tags" }, t.tags.map((x) => h("span", {}, `#${x}`))),
      subs.length > 0 && meter(subs.filter(isDone).length / subs.length, "var(--h3)"),
      subs.length > 0 && h("span", {}, `${subs.filter(isDone).length} of ${plural(subs.length, "sub-ticket")} done`),
      h(
        "span",
        { class: "card-foot" },
        h("span", { title: `In this column since ${stamp(t.since)}` }, `${daysIn(t)}d here`),
        t.comments.length > 0 && h("span", {}, plural(t.comments.length, "comment")),
        list.length > 0 && ring(list)
      )
    );
  }

  /** The one-line box for a new ticket or epic. */
  function addBox(label, create) {
    const input = h("input", {
      type: "text",
      class: "add-box",
      placeholder: label,
      "aria-label": label,
      "data-key": "add",
      onkeydown: async (e) => {
        if (e.isComposing) return;
        if (e.key === "Escape") {
          adding = null;
          render();
        } else if (e.key === "Enter" && input.value.trim()) {
          const title = input.value.trim();
          input.value = "";
          await run(() => create(title));
        }
      },
      onblur: () => {
        // Leave the box alone if it holds text, or if redrawing removed it.
        if (input.isConnected && !input.value.trim() && !drag.active()) {
          setTimeout(() => {
            if (!input.isConnected || document.activeElement === input) return;
            adding = null;
            render();
          }, 150);
        }
      },
    });
    return input;
  }

  function startAdding(what) {
    adding = what;
    render();
    root.querySelector("[data-key=add]")?.focus();
  }

  // ---------- Board ----------

  function columnSettings() {
    const configure = (change) => run(() => store.configure(change));
    const move = (key, by) =>
      configure((c) => {
        const i = c.columns.findIndex((x) => x.key === key);
        if (i + by >= 0 && i + by < c.columns.length) c.columns.splice(i + by, 0, ...c.columns.splice(i, 1));
        return c;
      });
    return h(
      "section",
      { class: "panel", "aria-label": "Columns" },
      state.columns.map((c, i) =>
        h(
          "div",
          { class: "column-row" },
          h("input", {
            type: "text",
            value: c.name,
            "aria-label": "Column name",
            "data-key": `column ${c.key}`,
            onchange: (e) => {
              const value = e.target.value.replace(/\s+/g, " ").trim();
              columnNote = value ? "" : "A column needs a name.";
              if (!value) return render();
              // Nothing refers to an empty column yet, so its key can follow its name.
              const used = state.tickets.some((t) => T.columnOf(t.status, state.columns)?.key === c.key);
              configure((x) => {
                const column = x.columns.find((y) => y.key === c.key);
                const key = used ? c.key : T.newColumnKey(value, x.columns.filter((y) => y !== column));
                Object.assign(column, { name: value, key });
                return { ...x, done: x.done === c.key ? key : x.done };
              });
            },
          }),
          h(
            "label",
            {},
            h("input", {
              type: "radio",
              name: `done ${store.folder}`,
              checked: c.key === state.done,
              "data-key": `done ${c.key}`,
              onchange: () => configure((x) => ({ ...x, done: c.key })),
            }),
            "Counts as done"
          ),
          button("←", () => move(c.key, -1), { "aria-label": `Move ${c.name} left`, "data-key": `left ${c.key}`, disabled: i === 0 }),
          button("→", () => move(c.key, 1), { "aria-label": `Move ${c.name} right`, "data-key": `right ${c.key}`, disabled: i === state.columns.length - 1 }),
          button(
            "Remove",
            () => {
              const n = state.tickets.filter((t) => T.columnOf(t.status, state.columns)?.key === c.key).length;
              columnNote = n ? `${plural(n, "ticket")} moved to Unsorted.` : "";
              configure((x) => {
                const columns = x.columns.filter((y) => y.key !== c.key);
                return { columns, done: x.done === c.key ? columns.at(-1).key : x.done };
              });
            },
            { "aria-label": `Remove ${c.name}`, disabled: state.columns.length === 1 }
          )
        )
      ),
      h(
        "div",
        { class: "column-row" },
        button("+ Add column", async () => {
          columnNote = "";
          let key;
          await configure((x) => {
            key = T.newColumnKey("New column", x.columns);
            // Before the last one, which is usually "Done".
            x.columns.splice(-1, 0, { key, name: "New column" });
            return x;
          });
          const input = root.querySelector(`[data-key="column ${key}"]`);
          input?.focus();
          input?.select();
        }),
        h("span", { class: "note", role: "status" }, columnNote)
      )
    );
  }

  function boardView() {
    const chosen = chosenEpics();
    const shown = carded((t) => !chosen.length || chosen.includes(byName(state.epics, t.epic))).sort(T.byUrgency);
    const newest = chosen.at(-1); // new tickets go in the epic picked last
    const columns = [...state.columns];
    const unsorted = carded().some((t) => !T.columnOf(t.status, state.columns));
    if (unsorted) columns.unshift({ key: null, name: "Unsorted" });

    return [
      h(
        "header",
        { class: "board-head" },
        h("h2", { title: store.folder }, name),
        button("+ New ticket", () => startAdding(state.columns[0].key), { "data-key": "new" }),
        button(
          "Columns",
          () => {
            showColumns = !showColumns;
            columnNote = "";
            render();
          },
          { "aria-expanded": String(showColumns), "data-key": "columns" }
        )
      ),
      h(
        "div",
        { class: "epics" },
        state.epics.map((e) => {
          const all = ticketsIn(e);
          const done = all.filter(isDone).length;
          return h(
            "span",
            { class: `epic${filter.has(e.name) ? " on" : ""}`, style: `--epic:${epicColor(e)}` },
            h(
              "button",
              {
                type: "button",
                "aria-pressed": String(filter.has(e.name)),
                "data-key": `epic ${e.path}`,
                title: filter.has(e.name) ? "Stop showing this epic" : "Show this epic’s tickets",
                onclick: () => {
                  if (!filter.delete(e.name)) filter.add(e.name);
                  render();
                },
              },
              h("span", { class: "epic-line" }, epicName(e), h("span", {}, `${done}/${all.length}`)),
              meter(all.length ? done / all.length : 0, epicColor(e))
            ),
            h("button", { type: "button", class: "epic-open", "aria-label": `Open ${e.title}`, title: "Open epic", "data-key": `card ${e.path}`, onclick: () => open(e.path) }, "›")
          );
        }),
        h("button", {
          type: "button",
          class: "more-epics",
          "data-key": "more-epics",
          "aria-expanded": String(allEpics),
          onclick: () => {
            allEpics = !allEpics;
            render();
          },
        }),
        chosen.length > 0 &&
          button("Show all", () => {
            filter.clear();
            render();
          }, { title: "Show tickets from every epic" }),
        adding === "epic:"
          ? addBox("Name the epic, then Return", async (title) => {
              await store.createEpic(title);
              adding = null;
            })
          : button("+ Epic", () => startAdding("epic:"))
      ),
      state.skipped.length > 0 &&
        h("p", { class: "note" }, `Could not read ${state.skipped.join(", ")}.`),
      showColumns && columnSettings(),
      h(
        "div",
        { class: "columns", "data-key": "scroller" },
        columns.map((c) => {
          const list = shown.filter((t) => (T.columnOf(t.status, state.columns)?.key ?? null) === c.key);
          return h(
            "section",
            { class: "column", "data-column": c.key, "aria-label": c.name },
            h(
              "h3",
              {},
              h("span", {}, c.name),
              h("span", { class: "count" }, String(list.length)),
              c.key && h("button", { type: "button", "aria-label": `New ticket in ${c.name}`, title: "New ticket", onclick: () => startAdding(c.key) }, "+")
            ),
            c.key && adding === c.key &&
              addBox(newest ? `New ticket in ${newest.title}` : "Name the ticket, then Return", (title) =>
                store.createTicket(title, { status: c.key, epic: newest?.name || "" })
              ),
            list.map(card)
          );
        })
      ),
    ];
  }

  // ---------- Ticket and epic pages ----------

  function markdown(t, text, onTask) {
    const box = h("div", { class: "preview board-text" });
    box.append(DOMPurify.sanitize(marked.parse(text, { gfm: true }), { RETURN_DOM_FRAGMENT: true }));
    app.loadImages(box, t.path);
    const boxes = [...box.querySelectorAll("input")];
    // Only clickable if each box can be matched to its line in the file.
    if (onTask && boxes.length === T.tasks(text).length) {
      boxes.forEach((b, n) => {
        b.disabled = false;
        b.dataset.key = `task ${n}`;
        b.setAttribute("aria-label", T.tasks(text)[n].label);
        b.onchange = () => onTask(n, b.checked);
      });
    }
    box.onclick = (e) => {
      const a = e.target.closest("a");
      if (!a) return;
      e.preventDefault();
      app.followLink(a.getAttribute("href"), t.path);
    };
    return box;
  }

  function choice(label, key, options, value, onPick) {
    if (!options.some(([v]) => v === value)) options.unshift([value, value ? `${value} (missing)` : "None"]);
    const select = h(
      "select",
      { "data-key": key, onchange: () => onPick(select.value) },
      options.map(([v, text]) => h("option", { value: v }, text))
    );
    select.value = value;
    return h("label", {}, label, select);
  }

  function fields(t) {
    const field = (key) => (value) => set(t, (text) => T.setField(text, key, value));
    const hasDue = Boolean(t.due) || choosingDue === t.path;
    const column = T.columnOf(t.status, state.columns);
    const statuses = state.columns.map((c) => [c.key, c.name]);
    if (!column) statuses.unshift([t.status, "Unsorted"]);
    const epic = byName(state.epics, t.epic);
    const other = byName(state.tickets, t.blockedBy);
    return h(
      "div",
      { class: "fields" },
      choice("Status", "status", statuses, column ? column.key : t.status, field("status")),
      choice(
        "Priority", "priority",
        T.PRIORITIES.map((p, i) => [String(i), p]),
        String(t.priority),
        (v) => field("priority")(Number(v) ? T.PRIORITIES[v].toLowerCase() : "")
      ),
      choice("Epic", "epic", [["", "None"], ...state.epics.map((e) => [e.name, e.title])], epic ? epic.name : t.epic, field("epic")),
      choice(
        "Parent", "parent",
        [
          ["", "None"],
          ...state.tickets.filter((o) => o !== t && !isAbove(t, o)).map((o) => [o.name, o.title]),
        ],
        byName(state.tickets, t.parent)?.name ?? t.parent,
        field("parent")
      ),
      choice(
        "Blocked by", "blocked",
        [["", "None"], ...state.tickets.filter((o) => o !== t).map((o) => [o.name, o.title])],
        other ? other.name : t.blockedBy,
        field("blocked_by")
      ),
      h(
        "div",
        { class: "due" },
        h("span", {}, "Due"),
        // An empty date box can show today's date, so it is left out instead.
        hasDue && h("input", {
          type: "date",
          "aria-label": "Due date",
          value: t.due,
          "data-key": "due",
          onchange: (e) => {
            const { value } = e.target;
            // Years arrive digit by digit while typing: 0002, 0020, 0202, 2026.
            if (value !== t.due && !value.startsWith("0")) field("due")(value);
          },
        }),
        h(
          "label",
          {},
          h("input", {
            type: "checkbox",
            checked: !hasDue,
            "data-key": "no-due",
            onchange: (e) => {
              choosingDue = e.target.checked ? null : t.path;
              if (e.target.checked && t.due) return field("due")("");
              render();
              if (choosingDue) root.querySelector("[data-key=due]")?.focus();
            },
          }),
          "No due date"
        )
      ),
      h(
        "label",
        {},
        "Tags",
        h("input", {
          type: "text",
          value: t.tags.join(", "),
          placeholder: "None",
          "data-key": "tags",
          onchange: (e) => {
            const tags = e.target.value.split(",").map((x) => x.trim().replace(/^#+/, "")).filter(Boolean);
            set(t, (text) => T.setList(text, "tags", [...new Set(tags)]));
          },
        })
      )
    );
  }

  /** Cmd+Return presses the button that goes with a text box. */
  const onSubmitKey = (submit) => (e) => {
    if (e.key === "Enter" && e.metaKey && !e.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  function editForm(t) {
    const draft = edits.get(t.path);
    const update = (key) => (e) => {
      draft[key] = e.target.value;
      app.draftChanged();
    };
    const keys = onSubmitKey(() => saveEdit(t));
    return h(
      "div",
      { class: "edit-form" },
      h("input", { type: "text", class: "title-box", value: draft.title, "aria-label": "Title", "data-key": "title", oninput: update("title"), onkeydown: keys }),
      h("textarea", { rows: Math.min(24, Math.max(8, draft.body.split("\n").length + 2)), value: draft.body, "aria-label": "Description, in Markdown", placeholder: "Describe it. Markdown works, and “- [ ] item” makes a checklist.", "data-key": "body", oninput: update("body"), onkeydown: keys }),
      h("div", { class: "row" }, button("Save", () => saveEdit(t)), button("Cancel", () => cancelEdit(t)), h("span", { class: "board-error warn", role: "alert" }))
    );
  }

  function commentList(t) {
    return h(
      "section",
      {},
      h("h3", {}, "Comments"),
      t.comments.map((c) => {
        const editing = commentEdits.has(c.id);
        const keys = onSubmitKey(() => saveComment(t, c));
        return h(
          "article",
          { class: "comment" },
          h(
            "div",
            { class: "comment-head" },
            time(c.at),
            c.edited && h("span", { title: `Edited ${stamp(c.edited)}` }, "edited"),
            !editing &&
              h("button", { type: "button", onclick: () => {
                commentEdits.set(c.id, c.text);
                render();
                app.draftChanged();
                root.querySelector(`[data-key="comment ${c.id}"]`)?.focus();
              } }, "Edit"),
            !editing && h("button", { type: "button", onclick: () => removeComment(t, c) }, "Delete")
          ),
          editing
            ? h(
                "div",
                {},
                h("textarea", { rows: 3, value: commentEdits.get(c.id), "aria-label": "Edit comment", "data-key": `comment ${c.id}`, oninput: (e) => commentEdits.set(c.id, e.target.value), onkeydown: keys }),
                h("div", { class: "row" }, button("Save", () => saveComment(t, c)), button("Cancel", () => {
                  commentEdits.delete(c.id);
                  render();
                  app.draftChanged();
                }))
              )
            : markdown(t, c.text)
        );
      }),
      h("textarea", {
        rows: 3,
        value: comments.get(t.path) || "",
        placeholder: "Add a comment…",
        "aria-label": "Add a comment",
        "data-key": "new-comment",
        oninput: (e) => {
          comments.set(t.path, e.target.value);
          app.draftChanged();
        },
        onkeydown: onSubmitKey(() => addComment(t)),
      }),
      h("div", { class: "row" }, button("Comment", () => addComment(t), { title: "⌘Return" }))
    );
  }

  function changeText(c) {
    if (c.field === "Checklist") return `${c.done ? "Checked" : "Unchecked"} “${c.item}”`;
    if (c.field === "Description") {
      return h(
        "details",
        {},
        h("summary", {}, "Description edited"),
        h("div", { class: "versions" }, h("div", {}, h("b", {}, "Before"), h("pre", {}, c.from || "(empty)")), h("div", {}, h("b", {}, "After"), h("pre", {}, c.to || "(empty)")))
      );
    }
    const label = {
      Status: statusName,
      Epic: (v) => titleOf(state.epics, v),
      Parent: (v) => titleOf(state.tickets, v),
      "Blocked by": (v) => titleOf(state.tickets, v),
    }[c.field] || ((v) => v);
    const show = (v) => (c.field === "Status" ? label(v) : v ? label(v) : "None");
    return h("span", {}, h("b", {}, c.field), ` ${show(c.from)} → ${show(c.to)}`);
  }

  function historyList(t) {
    const list = [...t.events].reverse();
    const shown = allHistory ? list : list.slice(0, HISTORY_SHOWN);
    return h(
      "section",
      {},
      h("h3", {}, "History"),
      h(
        "ol",
        { class: "events" },
        shown.map((e) =>
          h(
            "li",
            {},
            time(e.at),
            h(
              "div",
              {},
              e.created && "Created",
              e.note,
              e.changes.map((c) => h("div", {}, changeText(c))),
              e.outside && h("span", { class: "note" }, "edited in the file")
            )
          )
        )
      ),
      list.length > shown.length &&
        button(`Show all ${list.length}`, () => {
          allHistory = true;
          render();
        })
    );
  }

  /** The tickets in an epic, or under a ticket, and how many are finished. */
  function childBox(t) {
    const isEpic = t.kind === "epic";
    const children = (isEpic ? ticketsIn(t) : subTickets(t)).sort(T.byUrgency);
    const add =
      adding === "child:"
        ? addBox("Name the ticket, then Return", (title) =>
            store.createTicket(title, {
              status: state.columns[0].key,
              epic: isEpic ? t.name : t.epic,
              parent: isEpic ? "" : t.name,
            })
          )
        : button(isEpic ? "+ Ticket" : "+ Sub-ticket", () => startAdding("child:"), { "data-key": "add-child" });
    if (!children.length) return h("div", { class: "row" }, add);

    const done = children.filter(isDone).length;
    const part = done / children.length;
    return h(
      "section",
      { class: "children" },
      h(
        "h3",
        {},
        isEpic ? "Tickets" : "Sub-tickets",
        h("span", { class: "note" }, `${done} of ${children.length} finished · ${Math.floor(part * 100)}%`)
      ),
      meter(part, "var(--h3)"),
      children.map((c) =>
        h(
          "button",
          { type: "button", class: `child${isDone(c) ? " finished" : ""}`, "data-key": `child ${c.path}`, onclick: () => open(c.path) },
          h("span", { class: "mark", "aria-hidden": "true" }, isDone(c) ? "✓" : "○"),
          h("span", { class: "child-title" }, c.title),
          h("span", { class: "note" }, statusName(c.status))
        )
      ),
      h("div", { class: "row" }, add)
    );
  }

  function pageView(t) {
    const epic = t.kind === "ticket" && byName(state.epics, t.epic);
    const waiting = t.kind === "ticket" && blocker(t);
    const parent = t.kind === "ticket" && parentOf(t);
    const editing = edits.has(t.path);
    return [
      h(
        "header",
        { class: "board-head" },
        button(`‹ ${name}`, back, { "data-key": "back" }),
        h("span", { class: "spacer" }),
        button(
          showSource ? "Hide Markdown" : "Show Markdown",
          () => {
            showSource = !showSource;
            render();
          },
          { "aria-expanded": String(showSource), "data-key": "source" }
        ),
        button(`Delete ${t.kind}`, () => remove(t), { "data-key": "delete" })
      ),
      h(
        "div",
        { class: "ticket" },
        showSource &&
          h(
            "div",
            { class: "source" },
            h("div", { class: "row" }, h("span", { class: "note" }, t.path), button("Open file in a tab", () => app.openFile(t.path))),
            h("pre", {}, t.text)
          ),
        epic && h("button", { type: "button", class: "plain", onclick: () => open(epic.path) }, epicName(epic)),
        parent &&
          h(
            "button",
            { type: "button", class: "parent-link", onclick: () => open(parent.path) },
            h("span", { class: "note" }, "Parent ticket"),
            h("b", {}, parent.title),
            h("span", { class: "note" }, statusName(parent.status)),
            h("span", { "aria-hidden": "true" }, "›")
          ),
        t.kind === "epic" && h("span", { class: "note" }, "Epic"),
        !editing && h("h2", {}, t.title),
        h(
          "p",
          { class: "note" },
          "Created ", time(t.createdAt), " · Updated ", h("span", { title: stamp(t.updatedAt) }, ago(t.updatedAt)),
          t.kind === "ticket" && ` · ${plural(daysIn(t), "day")} in ${statusName(t.status)}`,
          t.due && !isDone(t) && ` · ${dueLabel(t.due)}`
        ),
        waiting && h("button", { type: "button", class: "plain warn", onclick: () => open(waiting.path) }, `Waiting on ${waiting.title}`),
        t.kind === "ticket" && fields(t),
        childBox(t),
        editing
          ? editForm(t)
          : [
              t.body
                ? markdown(t, t.body, (n, done) => set(t, (text) => T.setTask(text, n, done)))
                : h("p", { class: "note" }, "No description yet."),
              button("Edit", () => {
                edits.set(t.path, { title: t.title, body: t.body, base: { title: t.title, body: t.body } });
                render();
                root.querySelector("[data-key=body]")?.focus();
              }, { "data-key": "edit" }),
            ],
        commentList(t),
        historyList(t)
      ),
    ];
  }

  // ---------- Drawing ----------

  /**
   * Keep the epics to one row, with a button for the ones that do not fit.
   * Runs after drawing, since only then are the widths known.
   */
  function fitEpics() {
    const row = root.querySelector(".epics");
    const width = row?.clientWidth;
    if (!width) return; // not on screen
    const more = row.querySelector(".more-epics");
    const epics = [...row.querySelectorAll(".epic")];
    const gap = parseFloat(getComputedStyle(row).columnGap) || 0;
    const size = (nodes) => nodes.reduce((sum, n) => sum + n.offsetWidth + gap, 0);
    for (const n of epics) n.hidden = false;
    more.hidden = true;
    const others = [...row.children].filter((n) => n !== more && !epics.includes(n));
    if (size([...epics, ...others]) - gap <= width) return;

    more.hidden = false;
    more.textContent = "See less";
    if (allEpics) return;
    // Measured with its longest possible label, so the row cannot overflow.
    more.textContent = `${epics.length} more (${epics.length} selected)`;
    let room = width + gap - size([...others, more]);
    let fits = 0;
    while (fits < epics.length && (room -= epics[fits].offsetWidth + gap) >= 0) fits++;
    fits = Math.max(1, fits);
    const rest = epics.slice(fits);
    for (const n of rest) n.hidden = true;
    const on = rest.filter((n) => n.classList.contains("on")).length;
    more.textContent = `${rest.length} more${on ? ` (${on} selected)` : ""}`;
    more.hidden = !rest.length;
  }
  new ResizeObserver(fitEpics).observe(root);

  /** Redraw, leaving the keyboard focus, caret and scroll where they were. */
  function render() {
    if (drag.active()) return; // drawn again when the drag ends
    const old = root.contains(document.activeElement) ? document.activeElement : null;
    const key = old?.dataset.key;
    const caret = old && /^(text|textarea)$/.test(old.type) ? [old.selectionStart, old.selectionEnd] : null;
    const typed = key === "add" ? old.value : "";
    const scroll = root.parentElement?.scrollTop ?? 0;
    const across = root.querySelector(".columns")?.scrollLeft ?? 0;

    const t = item();
    if (failure) {
      root.replaceChildren(h("div", { class: "panel" }, h("p", {}, failure), button("Try again", refresh)));
    } else if (!loaded) root.replaceChildren();
    else if (page && !t) {
      root.replaceChildren(
        h("div", { class: "panel" }, h("p", {}, "This file is no longer in the board folder."), button("Back to the board", back))
      );
    } else root.replaceChildren(...(t ? pageView(t) : boardView()).flat().filter(Boolean));

    fitEpics();
    const columns = root.querySelector(".columns");
    if (columns) columns.scrollLeft = across;
    if (root.parentElement) root.parentElement.scrollTop = scroll;
    const next = key && [...root.querySelectorAll("[data-key]")].find((n) => n.dataset.key === key);
    if (next) {
      if (typed) next.value = typed;
      next.focus({ preventScroll: true });
      if (caret && /^(text|textarea)$/.test(next.type)) next.setSelectionRange(...caret);
    }
  }

  return {
    root,
    name,
    folder: store.folder,
    refresh,
    hasDraft,
    open: (path) => (store.find(path) ? (open(path), true) : false),
    restore: (path) => (page = path || null),
    page: () => page,
    back,
    /** Cmd+S: save whichever text is being edited. */
    save: async () => {
      const t = item();
      if (!t) return false;
      if (edits.has(t.path)) return saveEdit(t);
      const c = t.comments.find((x) => commentEdits.has(x.id));
      if (c) return saveComment(t, c);
      return false;
    },
    summary: () => {
      const t = item();
      return t ? t.name : `${plural(state.tickets.length, "ticket")} · ${plural(state.epics.length, "epic")}`;
    },
  };
}
