// Decide what a clicked Markdown link points at.

/** Heading text -> anchor name, the way GitHub does it. */
export const slugify = (s) =>
  s.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");

const decode = (s) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s; // a literal "%" in a file name
  }
};

/** Join a relative link onto the folder of the file that contains it. */
function resolvePath(fromFile, target) {
  const parts = target.startsWith("/") ? [] : fromFile.split("/").slice(0, -1);
  for (const part of target.split("/")) {
    if (part === "..") parts.pop();
    else if (part !== "." && part !== "") parts.push(part);
  }
  return "/" + parts.filter(Boolean).join("/");
}

/**
 * @param {string} href     link target as written
 * @param {?string} fromFile absolute path of the current document, if saved
 * @returns {{type: "web"|"anchor"|"file"|"unsaved"|"unsupported"|"none", ...}}
 */
export function classifyLink(href, fromFile) {
  if (!href) return { type: "none" };
  if (/^(https?:|mailto:)/i.test(href)) return { type: "web", url: href };
  if (/^www\./i.test(href)) return { type: "web", url: "https://" + href };
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("//")) return { type: "none" };

  const hash = href.indexOf("#");
  const anchor = hash >= 0 ? decode(href.slice(hash + 1)) : "";
  let target = decode((hash >= 0 ? href.slice(0, hash) : href).split("?")[0]);
  if (!target) return { type: "anchor", anchor };

  const ext = target.split("/").pop().match(/\.([a-z0-9]+)$/i);
  if (!ext) target = target.replace(/\/+$/, "") + ".md";
  else if (!/^(md|markdown|mdown|txt)$/i.test(ext[1])) return { type: "unsupported", target };

  if (!target.startsWith("/") && !fromFile) return { type: "unsaved" };
  return { type: "file", path: resolvePath(fromFile || "/", target), anchor };
}

/** The file a picture refers to, or null if it is not a local file. */
export function localImagePath(src, fromFile) {
  if (!src || /^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith("//")) return null;
  const target = decode(src.split(/[?#]/)[0]);
  if (!target.startsWith("/") && !fromFile) return null;
  return resolvePath(fromFile || "/", target);
}
