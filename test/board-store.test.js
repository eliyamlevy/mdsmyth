import { test } from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../src/board-store.js";
import { setField, setTask } from "../src/ticket.js";
import { memoryIo } from "../src/memory-io.js";

const setup = async (files) => {
  const io = memoryIo(files);
  const store = createStore(io, "/b");
  await store.load();
  return { io, store };
};

test("opening a folder changes nothing in it", async () => {
  const { io, store } = await setup({ "/b/note.md": "hello\n", "/b/README.md": "x", "/b/tickets/a.md": "# A\n" });
  assert.equal(io.disk.size, 3);
  assert.deepEqual(store.state.tickets.map((t) => t.name), ["note.md", "a.md"]);
});

test("a change is written, tracked and shown in the history", async () => {
  const { io, store } = await setup({ "/b/note.md": "hello\n" });
  await store.update("/b/note.md", (t) => setField(t, "status", "started"));
  const item = store.find("/b/note.md");
  assert.ok(item.id);
  assert.match(io.text("/b/note.md"), /^---\nid: \w+\ncreated: .*\nstatus: started\n---\nhello\n$/);
  assert.equal(item.events.length, 2);
  assert.deepEqual(item.events[1].changes, [{ field: "Status", from: "", to: "started" }]);
  assert.equal(item.since, item.events[1].at);
});

test("creates tickets with unique names", async () => {
  const { store } = await setup({});
  const a = await store.createTicket("Same", { status: "backlog", epic: "" });
  const b = await store.createTicket("Same", { status: "backlog", epic: "" });
  assert.equal(a, "/b/tickets/same.md");
  assert.equal(b, "/b/tickets/same-2.md");
  assert.equal(store.find(a).events.length, 1);
});

test("edits made in the file are logged once", async () => {
  const { io, store } = await setup({});
  const path = await store.createTicket("A", { status: "backlog" });
  io.put(path, setField(io.text(path), "status", "done"));
  await store.load();
  await store.load();
  const { events } = store.find(path);
  assert.equal(events.length, 2);
  assert.equal(events[1].outside, true);
});

test("an outside edit is not lost when the board changes the same file", async () => {
  const { io, store } = await setup({});
  const path = await store.createTicket("A", { status: "backlog" });
  io.put(path, io.text(path) + "\nadded elsewhere\n");
  await store.update(path, (t) => setField(t, "status", "done"));
  assert.match(io.text(path), /status: done/);
  assert.match(io.text(path), /added elsewhere/);
});

test("quick changes in a row all count", async () => {
  const { io, store } = await setup({ "/b/a.md": "- [ ] x\n- [ ] y\n" });
  await Promise.all([0, 1].map((n) => store.update("/b/a.md", (t) => setTask(t, n, true))));
  assert.match(io.text("/b/a.md"), /- \[x\] x\n- \[x\] y/);
  assert.equal(store.find("/b/a.md").events.length, 3);
});

test("comments can be added, edited and deleted", async () => {
  const { io, store } = await setup({ "/b/a.md": "# A\n" });
  await store.addComment("/b/a.md", "first");
  await store.addComment("/b/a.md", "second");
  let item = store.find("/b/a.md");
  assert.deepEqual(item.comments.map((c) => c.text), ["first", "second"]);
  await store.editComment("/b/a.md", item.comments[0].id, "changed");
  await store.deleteComment("/b/a.md", item.comments[1].id);
  item = store.find("/b/a.md");
  assert.equal(item.comments.length, 1);
  assert.equal(item.comments[0].text, "changed");
  assert.ok(item.comments[0].edited);
  assert.deepEqual(item.events.slice(1).map((e) => e.note), [
    "Comment added", "Comment added", "Comment edited", "Comment deleted",
  ]);
  assert.ok(!io.text("/b/a.md").includes("first"));
});

test("a copied file gets its own identity", async () => {
  const { io, store } = await setup({});
  const path = await store.createTicket("A", { status: "backlog" });
  io.disk.get(path).created = 5;
  io.put("/b/tickets/copy.md", io.text(path));
  await store.load();
  await store.update("/b/tickets/copy.md", (t) => setField(t, "status", "done"));
  const [a, b] = [store.find(path), store.find("/b/tickets/copy.md")];
  assert.notEqual(a.id, b.id);
  assert.equal(a.events.length, 1);
});

test("renaming a file keeps its history", async () => {
  const { io, store } = await setup({});
  const path = await store.createTicket("A", { status: "backlog" });
  await store.addComment(path, "hi");
  io.disk.set("/b/tickets/new.md", io.disk.get(path));
  io.disk.delete(path);
  await store.load();
  assert.equal(store.find("/b/tickets/new.md").comments.length, 1);
});

test("columns are saved in board.md", async () => {
  const { io, store } = await setup({});
  await store.configure((c) => ({ ...c, columns: [...c.columns, { key: "later", name: "Later" }] }));
  assert.equal(store.state.columns.length, 5);
  assert.match(io.text("/b/board.md"), /- later: Later/);
});

test("deleting an epic keeps its tickets and clears their links", async () => {
  const { io, store } = await setup({});
  const epic = await store.createEpic("Big");
  const a = await store.createTicket("A", { status: "backlog", epic: "big.md" });
  const b = await store.createTicket("B", { status: "backlog", epic: "other.md" });
  assert.deepEqual(store.linksTo(epic).map((l) => l.ticket.path), [a]);
  await store.remove(epic);
  assert.equal(store.find(epic), undefined);
  assert.equal(io.text(epic), null);
  assert.ok(!io.text(a).includes("epic:"));
  assert.match(io.text(b), /epic: other\.md/);
  assert.deepEqual(store.find(a).events.at(-1).changes, [{ field: "Epic", from: "big.md", to: "" }]);
});

test("deleting a ticket unblocks the ones waiting on it", async () => {
  const { io, store } = await setup({ "/b/tickets/b.md": "---\nblocked_by: a\n---\n# B\n" });
  const a = await store.createTicket("A", { status: "backlog" });
  await store.remove(a);
  assert.deepEqual(store.state.tickets.map((t) => t.name), ["b.md"]);
  assert.equal(store.find("/b/tickets/b.md").blockedBy, "");
});

test("nothing is unlinked if the file cannot be deleted", async () => {
  const { io, store } = await setup({});
  const epic = await store.createEpic("Big");
  const a = await store.createTicket("A", { status: "backlog", epic: "big.md" });
  io.trash = async () => {
    throw new Error("no");
  };
  await assert.rejects(store.remove(epic), /no/);
  assert.match(io.text(a), /epic: big\.md/);
});

test("deleting a parent keeps its sub-tickets and clears every link to it", async () => {
  const { io, store } = await setup({});
  const top = await store.createTicket("Top", { status: "backlog" });
  const sub = await store.createTicket("Sub", { status: "backlog", parent: "top.md" });
  const below = await store.createTicket("Below", { status: "backlog", parent: "sub.md" });
  await store.update(sub, (t) => setField(t, "blocked_by", "top"));
  assert.equal(store.find(sub).parent, "top.md");
  assert.deepEqual(store.linksTo(top)[0].fields, ["parent", "blocked_by"]);
  await store.remove(top);
  assert.ok(!/parent|blocked_by/.test(io.text(sub)));
  assert.equal(store.find(below).parent, "sub.md");
  assert.deepEqual(store.find(sub).events.at(-1).changes.map((c) => c.field), ["Parent", "Blocked by"]);
});
