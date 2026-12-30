// A sample board for the browser preview, which has no native shell to read files.
import { memoryIo } from "./memory-io.js";
import { logLine } from "./ticket.js";

const DAY = 864e5;
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();
const day = (days) => ago(-days).slice(0, 10);

export function demoIo(folder) {
  const io = memoryIo();
  const add = (dir, name, id, created, versions) => {
    const file = (text) => `---\nid: ${id}\ncreated: ${ago(created)}\n${text}`;
    const list = versions.map(([days, text]) => ({ at: ago(days), text: file(text) }));
    io.put(`${folder}/${dir}/${name}`, list.at(-1).text);
    io.put(`${folder}/.history/${id}.jsonl`, list.map(logLine).join(""));
  };
  add("epics", "first-release.md", "e1", 20, [[20, "---\n# First release\n\nEverything needed before other people can install it.\n"]]);
  add("epics", "better-editing.md", "e2", 18, [[18, "---\n# Better editing\n"]]);
  const sign = (p) => `status: backlog\npriority: ${p}\nepic: first-release.md\ndue: ${day(3)}\ntags: [release]\n---\n# Sign the macOS build\n\nCopies sent to another Mac are blocked by Gatekeeper.\n\n- [ ] Get a certificate\n- [ ] Notarize\n`;
  add("tickets", "sign-build.md", "t1", 9, [[9, sign("medium")], [4, sign("high")]]);
  const vim = (s, x) => `status: ${s}\npriority: medium\nepic: better-editing.md\ntags: [editor]\n---\n# Vim mode\n\nOptional **Vim keys** in Edit mode. See [the build](sign-build.md).\n\n- [x] Motions\n- [${x}] Visual mode\n- [ ] Update README\n`;
  add("tickets", "vim-mode.md", "t2", 8, [[8, vim("backlog", " ")], [5, vim("started", " ")], [1, vim("started", "x")]]);
  add("tickets", "publish.md", "t3", 9, [[9, "status: review\npriority: high\nepic: first-release.md\nblocked_by: sign-build.md\n---\n# Publish first release\n"]]);
  io.put(`${folder}/tickets/finder.md`, "---\nparent: vim-mode.md\n---\n# Open files from Finder\n\nNo status yet.\n");
  io.put(`${folder}/tickets/find.md`, "---\nparent: vim-mode.md\nstatus: done\n---\n# Search with slash\n");
  io.put(`${folder}/comments/t2.md`, `<!-- comment ${ago(2)} c1 -->\nVisual line mode works *too*.\n`);
  return io;
}
