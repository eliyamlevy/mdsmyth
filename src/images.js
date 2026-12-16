// Pictures on disk can't be loaded by the webview directly: read them through
// the native side and show them from memory.
import { invoke } from "@tauri-apps/api/core";

const TYPES = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
  webp: "image/webp", svg: "image/svg+xml", bmp: "image/bmp", avif: "image/avif",
};
const cache = new Map(); // path -> Promise<object URL>

function urlFor(path) {
  if (!cache.has(path)) {
    const type = TYPES[path.split(".").pop().toLowerCase()];
    cache.set(
      path,
      invoke("read_image", { path }).then((bytes) => URL.createObjectURL(new Blob([bytes], { type })))
    );
  }
  return cache.get(path);
}

/** Point an <img> at a file; resolves once it has a size (or has failed). */
export async function loadImage(img, path) {
  try {
    img.src = await urlFor(path);
    await img.decode();
  } catch {
    cache.delete(path);
    img.title = `Could not load ${path}`;
  }
}

/** Forget loaded pictures, so files changed on disk are read again. */
export function clearImages() {
  for (const url of cache.values()) url.then(URL.revokeObjectURL, () => {});
  cache.clear();
}
