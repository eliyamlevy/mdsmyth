import { test } from "node:test";
import assert from "node:assert/strict";
import * as T from "../src/ticket.js";

const SAMPLE = `---
# kept
status: started
custom: {a: 1}
tags:
  - editor
  - "two words"
priority: HIGH
---

# Vim mode

Some text.

- [x] one
- [ ] two

\`\`\`
- [ ] not a task
\`\`\`
`;

test("reads fields, lists, title and body", () => {
  const t = T.parseTicket(SAMPLE, "vim.md");
  assert.equal(t.title, "Vim mode");
  assert.equal(t.status, "started");
  assert.equal(t.priority, 3);
  assert.deepEqual(t.tags, ["editor", "two words"]);
  assert.ok(t.body.startsWith("Some text."));
});

test("changing a field touches only its line", () => {
  assert.equal(T.setField(SAMPLE, "status", "done"), SAMPLE.replace("status: started", "status: done"));
  assert.equal(
    T.setList(SAMPLE, "tags", ["x"]),
    SAMPLE.replace('tags:\n  - editor\n  - "two words"', "tags: [x]")
  );
  assert.equal(T.setField(SAMPLE, "priority", ""), SAMPLE.replace("priority: HIGH\n", ""));
});

test("adds front matter to a plain file, and removes it when empty", () => {
  const text = T.setField("Just notes\n", "status", "done");
  assert.equal(text, "---\nstatus: done\n---\nJust notes\n");
  assert.equal(T.setField(text, "status", ""), "Just notes\n");
});

test("a rule at the top is not front matter", () => {
  const text = "---\n\nnotes, no closing rule\n";
  assert.equal(T.setField(text, "status", "done"), "---\nstatus: done\n---\n" + text);
});

test("empty front matter is kept usable", () => {
  assert.equal(T.setField("---\n---\nHi\n", "status", "a"), "---\nstatus: a\n---\nHi\n");
});

test("keeps Windows line endings", () => {
  const crlf = SAMPLE.replace(/\n/g, "\r\n");
  assert.equal(T.setField(crlf, "status", "done"), SAMPLE.replace("started", "done").replace(/\n/g, "\r\n"));
  assert.equal(T.setTask(crlf, 1, true), SAMPLE.replace("- [ ] two", "- [x] two").replace(/\n/g, "\r\n"));
  const edited = T.setContent(crlf, "vim.md", { title: "A", body: "b\nc" });
  assert.ok(!/[^\r]\n/.test(edited));
});

test("awkward values survive a round trip", () => {
  for (const v of ["a: b", "#1", "say \"hi\"", "- x", "[y]", "it's", "true story #2", "back\\slash"]) {
    assert.equal(T.getField(T.setField("", "epic", v) + "x", "epic"), v);
    assert.deepEqual(T.getList(T.setList("", "tags", [v]) + "x", "tags"), [v]);
  }
});

test("checklist items are found and set outside code blocks", () => {
  assert.equal(T.tasks(SAMPLE).length, 2);
  assert.equal(T.setTask(SAMPLE, 1, true), SAMPLE.replace("- [ ] two", "- [x] two"));
  assert.equal(T.setTask(SAMPLE, 9, true), SAMPLE);
});

test("title falls back to the file name and is not added needlessly", () => {
  const text = "plain\n";
  assert.equal(T.parseTicket(text, "my note.md").title, "my note");
  assert.equal(T.setContent(text, "my note.md", { title: "my note", body: "new" }), "new\n");
  assert.equal(T.setContent(text, "my note.md", { title: "Other", body: "new" }), "# Other\n\nnew\n");
});

test("diff names what changed", () => {
  const next = T.setTask(T.setField(SAMPLE, "status", "done"), 1, true);
  assert.deepEqual(T.diff(SAMPLE, next, "vim.md"), [
    { field: "Status", from: "started", to: "done" },
    { field: "Checklist", item: "two", done: true },
  ]);
  const body = T.setContent(SAMPLE, "vim.md", { title: "Vim mode", body: "New" });
  assert.deepEqual(T.diff(SAMPLE, body, "vim.md").map((c) => c.field), ["Description"]);
});

test("comments round trip, including ones that look like markers", () => {
  const list = [
    { at: "2026-01-01T00:00:00.000Z", id: "a", edited: "", text: "Hello\n\n- list" },
    { at: "2026-01-02T00:00:00.000Z", id: "b", edited: "2026-01-03T00:00:00.000Z", text: "x\n<!-- comment 1 c -->" },
  ];
  const back = T.parseComments(T.formatComments(list));
  assert.equal(back.length, 2);
  assert.deepEqual(back[0], list[0]);
  assert.equal(back[1].text, "x\n&lt;!-- comment 1 c -->");
});

test("board settings round trip and fall back to defaults", () => {
  assert.equal(T.parseBoard(null).columns.length, 4);
  assert.equal(T.parseBoard(null).done, "done");
  const config = { columns: [{ key: "a", name: "To: do" }, { key: "b", name: "Finished" }], done: "b" };
  const text = T.setBoard(null, "Work", config);
  assert.deepEqual(T.parseBoard(text), config);
  const more = { columns: [...config.columns, { key: "c", name: "C" }], done: "c" };
  assert.deepEqual(T.parseBoard(T.setBoard(text + "\nNotes\n", "Work", more)), more);
  assert.ok(T.setBoard(text + "\nNotes\n", "Work", more).endsWith("# Work\n\nNotes\n"));
});

test("columns match by key or name", () => {
  const columns = T.DEFAULT_COLUMNS;
  assert.equal(T.columnOf("Started", columns).key, "started");
  assert.equal(T.columnOf("nope", columns), null);
  assert.equal(T.columnOf("", columns), null);
  assert.equal(T.newColumnKey("Done", columns), "done-2");
});

test("file names are safe", () => {
  assert.equal(T.fileNameFor("Fix: the /etc/../ thing!"), "fix-the-etc-thing.md");
  assert.equal(T.fileNameFor("🙂"), "ticket.md");
});
