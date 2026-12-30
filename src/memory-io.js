// A board folder held in memory, behaving like src-tauri/src/board.rs.
import { CHANGED } from "./board-store.js";

export function memoryIo(files = {}) {
  const disk = new Map(Object.entries(files).map(([p, text]) => [p, { text, created: 1e12, modified: 1e12 }]));
  const list = (dir, pattern) =>
    [...disk]
      .filter(([p]) => p.startsWith(dir + "/") && pattern.test(p.slice(dir.length + 1)))
      .map(([path, f]) => ({ path, ...f }));
  const put = (path, text) =>
    disk.set(path, { created: Date.now(), ...disk.get(path), text, modified: Date.now() });
  const md = /^(?!\.)[^/]+\.(md|markdown)$/i;
  return {
    disk,
    put,
    text: (p) => disk.get(p)?.text ?? null,
    read: async (folder) => ({
      board: disk.get(`${folder}/board.md`)?.text ?? null,
      tickets: [
        ...list(folder, md).filter((f) => !/\/(board|readme)\.md$/i.test(f.path)),
        ...list(`${folder}/tickets`, md),
      ],
      epics: list(`${folder}/epics`, md),
      comments: list(`${folder}/comments`, md),
      history: list(`${folder}/.history`, /^[^/]+\.jsonl$/),
      skipped: [],
    }),
    readText: async (path) => disk.get(path)?.text ?? null,
    write: async (path, text, expected) => {
      if ((disk.get(path)?.text ?? null) !== expected) throw new Error(CHANGED);
      put(path, text);
    },
    trash: async (path) => {
      if (!disk.delete(path)) throw new Error(`Could not move ${path} to the Trash.`);
    },
    append: async (path, text) => put(path, (disk.get(path)?.text ?? "") + text),
  };
}
