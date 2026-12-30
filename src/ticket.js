// Reading and changing the files behind a board. Text in, text out: no DOM and
// no file access here. Changes touch only the lines they are about, so anything
// else someone wrote in a file survives.

export const PRIORITIES = ["None", "Low", "Medium", "High"];

export const DEFAULT_COLUMNS = [
  { key: "backlog", name: "Backlog" },
  { key: "started", name: "Started" },
  { key: "review", name: "Review" },
  { key: "done", name: "Done" },
];

const FRONT = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/;
const TASK = /^((?:\s|>)*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\]\s+)(.*)$/;

const eolOf = (text) => (text.includes("\r\n") ? "\r\n" : "\n");

// ---------- Front matter ----------

function split(text) {
  const m = text.match(FRONT);
  return m
    ? { lines: m[1] ? m[1].split(/\r?\n/) : [], rest: text.slice(m[0].length), has: true }
    : { lines: [], rest: text, has: false };
}

function join({ lines, rest }, eol) {
  return lines.length ? ["---", ...lines, "---", ""].join(eol) + rest : rest;
}

function readScalar(raw) {
  const s = raw.trim();
  if (/^".*"$/.test(s)) {
    try {
      return JSON.parse(s);
    } catch {
      return s.slice(1, -1);
    }
  }
  if (/^'.*'$/.test(s)) return s.slice(1, -1).replace(/''/g, "'");
  return s.replace(/(^|\s+)#.*$/, "");
}

/** Quoted unless it is plainly safe; a colon is, if no space follows it. */
const writeScalar = (s) =>
  /^[\p{L}\p{N}_](?:(?:[\p{L}\p{N}_./ -]|:(?=\S))*[\p{L}\p{N}_./-])?$/u.test(s) ? s : JSON.stringify(s);

/** Where a field is: its own line, plus any indented lines that belong to it. */
function findField(lines, key) {
  const start = lines.findIndex((l) => l.match(/^([\w-]+)[ \t]*:(?:\s|$)/)?.[1] === key);
  if (start < 0) return null;
  let end = start + 1;
  while (end < lines.length && /^(\s+\S|-\s)/.test(lines[end])) end++;
  return { start, end };
}

export function getField(text, key) {
  const { lines } = split(text);
  const at = findField(lines, key);
  return at ? readScalar(lines[at.start].slice(lines[at.start].indexOf(":") + 1)) : "";
}

/** A list written as `[a, b]`, as `a, b`, or one item per line. */
export function getList(text, key) {
  const { lines } = split(text);
  const at = findField(lines, key);
  if (!at) return [];
  const inline = lines[at.start].slice(lines[at.start].indexOf(":") + 1).trim();
  const items = inline
    ? inline.replace(/^\[(.*)\].*$/, "$1").split(",")
    : lines.slice(at.start + 1, at.end).map((l) => l.replace(/^\s*-\s*/, ""));
  return items.map(readScalar).filter(Boolean);
}

function replaceField(text, key, newLines) {
  const parts = split(text);
  const at = findField(parts.lines, key);
  if (at) parts.lines.splice(at.start, at.end - at.start, ...newLines);
  else parts.lines.push(...newLines);
  return join(parts, eolOf(text));
}

/** An empty value removes the field. */
export const setField = (text, key, value) =>
  replaceField(text, key, value ? [`${key}: ${writeScalar(value)}`] : []);

export const setList = (text, key, items) =>
  replaceField(text, key, items.length ? [`${key}: [${items.map(writeScalar).join(", ")}]`] : []);

// ---------- Tickets and epics ----------

const stem = (name) => name.replace(/\.(md|markdown)$/i, "");

/** The title is a "# heading" if the document starts with one, else the file name. */
function splitTitle(rest) {
  const m = rest.match(/^(\s*)# +(.*?)(?: +#+)?[ \t]*(?:\r?\n|$)/);
  return m ? { title: m[2], body: rest.slice(m[0].length) } : { title: null, body: rest };
}

const trimBlank = (s) => s.replace(/^(?:[ \t]*\r?\n)+/, "").trimEnd();

export function parseTicket(text, name) {
  const { title, body } = splitTitle(split(text).rest);
  const priority = PRIORITIES.findIndex(
    (p) => p.toLowerCase() === getField(text, "priority").toLowerCase()
  );
  const due = getField(text, "due");
  return {
    id: /^[\w-]+$/.test(getField(text, "id")) ? getField(text, "id") : "",
    title: title || stem(name),
    body: trimBlank(body).replace(/\r\n/g, "\n"),
    status: getField(text, "status"),
    priority: Math.max(0, priority),
    epic: getField(text, "epic"),
    due: /^\d{4}-\d\d-\d\d$/.test(due) ? due : "",
    parent: getField(text, "parent"),
    blockedBy: getField(text, "blocked_by"),
    tags: getList(text, "tags"),
    created: getField(text, "created"),
  };
}

export function setContent(text, name, { title, body }) {
  const parts = split(text);
  const eol = eolOf(text);
  const old = splitTitle(parts.rest);
  title = title.replace(/\s+/g, " ").trim();
  // A file that never had a heading only gets one if its title really changed.
  const heading = old.title === null && title === stem(name) ? "" : `# ${title}\n\n`;
  parts.rest = (heading + body.trimEnd()).trimEnd().replace(/\r?\n/g, eol) + eol;
  return parts.has ? join(parts, eol) : parts.rest;
}

/** The checklist items in some Markdown, skipping code blocks. */
export function tasks(markdown) {
  const found = [];
  let fence = null;
  markdown.split("\n").forEach((line, index) => {
    const mark = line.match(/^\s*(`{3,}|~{3,})/)?.[1];
    if (fence) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = null;
      return;
    }
    if (mark) return void (fence = mark);
    const m = line.replace(/\r$/, "").match(TASK);
    if (m) found.push({ index, done: m[2] !== " ", label: m[4] });
  });
  return found;
}

export function setTask(text, n, done) {
  const { rest } = split(text);
  const front = text.slice(0, text.length - rest.length);
  const lines = rest.split("\n");
  const task = tasks(rest)[n];
  if (!task) return text;
  lines[task.index] = lines[task.index].replace(/\[[ xX]\]/, done ? "[x]" : "[ ]");
  return front + lines.join("\n");
}

export function newTicketText({ title, id, created, status, epic, parent }) {
  let text = "";
  text = setField(text, "id", id);
  text = setField(text, "status", status);
  text = setField(text, "epic", epic);
  text = setField(text, "parent", parent);
  text = setField(text, "created", created);
  return `${text}# ${title.replace(/\s+/g, " ").trim()}\n`;
}

export function fileNameFor(title, n = 1) {
  const slug = title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return `${slug || "ticket"}${n > 1 ? `-${n}` : ""}.md`;
}

export const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => (b % 36).toString(36)).join("");

// ---------- History ----------
// One JSON object per line: { at, text } holds the file as it was after a change,
// and { at, note } is something that left the file alone, like a comment.

export const logLine = (entry) => JSON.stringify(entry) + "\n";

export function parseLog(raw) {
  return (raw || "").split("\n").flatMap((line) => {
    try {
      const entry = JSON.parse(line);
      return entry && !Number.isNaN(Date.parse(entry.at)) ? [entry] : [];
    } catch {
      return []; // a blank or half-written line
    }
  });
}

/** What changed between two versions of a ticket. */
export function diff(before, after, name) {
  const a = parseTicket(before, name);
  const b = parseTicket(after, name);
  const changes = [];
  const compare = (field, from, to) => from !== to && changes.push({ field, from, to });
  compare("Title", a.title, b.title);
  compare("Status", a.status, b.status);
  compare("Priority", PRIORITIES[a.priority], PRIORITIES[b.priority]);
  compare("Epic", a.epic, b.epic);
  compare("Parent", a.parent, b.parent);
  compare("Due", a.due, b.due);
  compare("Blocked by", a.blockedBy, b.blockedBy);
  compare("Tags", a.tags.join(", "), b.tags.join(", "));
  if (a.body !== b.body) {
    const [x, y] = [tasks(a.body), tasks(b.body)];
    const unticked = (s, list) => {
      const lines = s.split("\n");
      for (const t of list) lines[t.index] = lines[t.index].replace(/\[[ xX]\]/, "[ ]");
      return lines.join("\n");
    };
    if (unticked(a.body, x) === unticked(b.body, y)) {
      y.forEach((t, i) => {
        if (t.done !== x[i].done) changes.push({ field: "Checklist", item: t.label, done: t.done });
      });
    } else compare("Description", a.body, b.body);
  }
  return changes;
}

/** A log as a list of events, oldest first, each with the changes it made. */
export function events(entries, name) {
  let last = null;
  const list = [];
  for (const e of entries) {
    if (typeof e.text !== "string") {
      if (e.note) list.push({ at: e.at, note: String(e.note), changes: [] });
      continue;
    }
    const changes = last === null ? [] : diff(last, e.text, name);
    if (last === null) list.push({ at: e.at, created: true, changes });
    else if (changes.length) list.push({ at: e.at, outside: Boolean(e.outside), changes });
    last = e.text;
  }
  return list;
}

// ---------- Comments ----------
// Markdown, with a marker line before each comment that a preview does not show.

const COMMENT = /^<!-- comment (\S+) ([\w-]+)(?: edited (\S+))? -->$/;

export function parseComments(raw) {
  const comments = [];
  for (const line of (raw || "").split(/\r?\n/)) {
    const m = line.match(COMMENT);
    if (m) comments.push({ at: m[1], id: m[2], edited: m[3] || "", lines: [] });
    else comments.at(-1)?.lines.push(line);
  }
  return comments.map(({ lines, ...c }) => ({ ...c, text: lines.join("\n").trim() }));
}

export const formatComments = (comments) =>
  comments
    .map(
      (c) =>
        `<!-- comment ${c.at} ${c.id}${c.edited ? ` edited ${c.edited}` : ""} -->\n` +
        // Text that looks like a marker must not split the comment.
        c.text.trim().replace(/^<!-- comment /gm, "&lt;!-- comment ") + "\n"
    )
    .join("\n");

// ---------- Board settings (board.md) ----------

export function parseBoard(text) {
  const { lines } = split(text || "");
  const at = findField(lines, "columns");
  const columns = [];
  for (const line of at ? lines.slice(at.start + 1, at.end) : []) {
    const m = line.match(/^\s*-\s+([\p{L}\p{N}_-]+)\s*:\s+(.*)$/u);
    const name = m && readScalar(m[2]);
    if (name && !columns.some((c) => c.key === m[1])) columns.push({ key: m[1], name });
  }
  if (!columns.length) columns.push(...DEFAULT_COLUMNS.map((c) => ({ ...c })));
  const done = getField(text || "", "done");
  return { columns, done: columns.some((c) => c.key === done) ? done : columns.at(-1).key };
}

export function setBoard(text, folderName, { columns, done }) {
  let out = text ?? `---\ntype: board\n---\n# ${folderName}\n`;
  out = replaceField(out, "columns", [
    "columns:",
    ...columns.map((c) => `  - ${c.key}: ${writeScalar(c.name)}`),
  ]);
  return setField(out, "done", done);
}

/** A column's key never changes, so renaming a column leaves tickets alone. */
export function newColumnKey(name, columns) {
  const base = fileNameFor(name).slice(0, -3);
  let key = base;
  for (let n = 2; columns.some((c) => c.key === key); n++) key = `${base}-${n}`;
  return key;
}

/** A ticket's column; null means none of them ("Unsorted"). */
export function columnOf(status, columns) {
  const s = status.toLowerCase();
  if (!s) return null;
  return (
    columns.find((c) => c.key.toLowerCase() === s) ||
    columns.find((c) => c.name.toLowerCase() === s) ||
    null
  );
}

/** High priority first, then whatever is due soonest. */
export const byUrgency = (a, b) =>
  b.priority - a.priority ||
  (a.due || "9999").localeCompare(b.due || "9999") ||
  a.title.localeCompare(b.title);
