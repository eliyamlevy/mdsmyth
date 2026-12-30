// The terminal under the document: runs a Go or Python code block in a Docker
// container and stays open as a shell afterwards. The container itself is set
// up in src-tauri/src/runtime.rs.

import { Channel, invoke } from "@tauri-apps/api/core";
import "@xterm/xterm/css/xterm.css";

const LANGUAGES = {
  python: { id: "python", name: "Python", size: "50 MB" },
  py: { id: "python", name: "Python", size: "50 MB" },
  python3: { id: "python", name: "Python", size: "50 MB" },
  go: { id: "go", name: "Go", size: "75 MB" },
  golang: { id: "go", name: "Go", size: "75 MB" },
};
const MIN_HEIGHT = 110; // px

/** The language of a rendered code block, if it is one that can run. */
function languageOf(code) {
  const name = code.className.match(/(?:^|\s)language-(\S+)/)?.[1].toLowerCase();
  return Object.hasOwn(LANGUAGES, name ?? "") ? LANGUAGES[name] : null;
}

/**
 * @param {object} o
 * @param {HTMLElement} o.panel  the #terminal section
 * @param {(title: string, text: string) => Promise} o.showError
 * @param {(text: string, options: object) => Promise<boolean>} o.ask
 * @param {() => void} o.onClose  put the focus back in the document
 */
export function createTerminal({ panel, showError, ask, onClose }) {
  const part = (role) => panel.querySelector(`[data-role="${role}"]`);
  const title = part("title");
  const screen = part("screen");
  const handle = part("resize");

  let term = null;
  let fit = null;
  let session = null; // { id: Promise<number>, ended, typed, sending }
  let starting = false;

  // ---------- Appearance ----------

  function applyTheme() {
    if (!term) return;
    const css = getComputedStyle(document.documentElement);
    const color = (name) => css.getPropertyValue(`--${name}`).trim();
    term.options.theme = {
      background: color("panel"),
      foreground: color("ink"),
      cursor: color("ink"),
      cursorAccent: color("panel"),
      selectionBackground: color("soft"),
    };
  }

  const refit = () => term && !panel.classList.contains("hidden") && fit.fit();

  async function load() {
    if (term) return;
    const [{ Terminal }, { FitAddon }] = await Promise.all([
      import("@xterm/xterm"),
      import("@xterm/addon-fit"),
    ]);
    term = new Terminal({
      fontFamily: "ui-monospace, Menlo, monospace",
      fontSize: 12.5,
      cursorBlink: true,
      scrollback: 5000,
      minimumContrastRatio: 4.5, // programs choose colors without knowing the theme
    });
    fit = new FitAddon();
    term.loadAddon(fit);
    term.open(screen);
    applyTheme();
    term.attachCustomKeyEventHandler((e) => {
      if (e.metaKey && e.key.toLowerCase() === "c" && e.type === "keydown" && term.hasSelection()) {
        navigator.clipboard?.writeText(term.getSelection()).catch(() => {});
      }
      // App shortcuts stay with the app; everything else belongs to the program.
      return !e.metaKey && !(e.ctrlKey && e.key === "Tab");
    });
    term.onData(type);
    term.onResize(({ cols, rows }) => {
      const s = session;
      s?.id.then((id) => invoke("terminal_resize", { id, cols, rows })).catch(() => {});
    });
    new ResizeObserver(refit).observe(screen);
    new MutationObserver(applyTheme).observe(document.documentElement, { attributeFilter: ["style"] });
  }

  // ---------- Session ----------

  /** Send keys one message at a time, so they can never arrive out of order. */
  async function type(data) {
    const s = session;
    if (!s || s.ended) return;
    s.typed += data;
    if (s.sending) return;
    s.sending = true;
    try {
      const id = await s.id;
      while (s.typed && !s.ended) {
        const next = s.typed;
        s.typed = "";
        await invoke("terminal_write", { id, data: next });
      }
    } catch {
      // The session never started; run() reports why.
    } finally {
      s.sending = false;
    }
  }

  function finish(s) {
    s.ended = true;
    if (s !== session) return;
    term.write("\r\n\x1b[2m[closed]\x1b[0m\x1b[?25l");
    title.textContent += " · closed";
  }

  /** Whether Docker and the image are there, telling the user if they are not. */
  async function ready(language) {
    const status = await invoke("runtime_status", { language: language.id });
    if (status === "missing") {
      await showError("Docker is needed to run code", "Code runs in a Docker container, away from your files. Install Docker Desktop, then try again.");
    } else if (status === "stopped") {
      await showError("Docker is not running", "Open Docker, wait for it to start, then try again.");
    } else if (status === "download") {
      return ask(`Running ${language.name} code needs a one-time download of about ${language.size}.`, {
        title: `Set up ${language.name}?`,
        okLabel: "Download",
        cancelLabel: "Cancel",
      });
    }
    return status === "ready";
  }

  async function run(language, code) {
    if (starting) return;
    starting = true;
    try {
      if (!(await ready(language))) return;
      await load();
      panel.classList.remove("hidden");
      fit.fit();
      term.reset();
      title.textContent = language.name;

      const s = { ended: false, typed: "", sending: false };
      const output = new Channel();
      output.onmessage = (message) => {
        const bytes = new Uint8Array(message);
        if (!bytes.length) return finish(s);
        const drawn = () =>
          s.id.then((id) => invoke("terminal_drawn", { id, bytes: bytes.length })).catch(() => {});
        // Output still arriving from a session that was replaced.
        if (s === session) term.write(bytes, drawn);
      };
      session = s;
      s.id = invoke("terminal_run", {
        language: language.id, code, cols: term.cols, rows: term.rows, output,
      });
      term.focus();
      await s.id;
    } catch (err) {
      close();
      await showError("Could not run this code", String(err));
    } finally {
      starting = false;
    }
  }

  function close() {
    if (session && !session.ended) invoke("terminal_stop").catch(() => {});
    session = null;
    const focused = panel.contains(document.activeElement);
    panel.classList.add("hidden");
    if (focused) onClose();
  }

  part("close").onclick = close;

  // ---------- Height ----------

  handle.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    const bottom = panel.getBoundingClientRect().bottom;
    const move = (e) => {
      const height = Math.max(MIN_HEIGHT, Math.min(bottom - e.clientY, window.innerHeight * 0.75));
      panel.style.height = `${height}px`;
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("lostpointercapture", () => handle.removeEventListener("pointermove", move), { once: true });
  });

  return {
    /** Whether keystrokes are going to the terminal. */
    get focused() { return screen.contains(document.activeElement); },

    /** Give each code block that can run a button. */
    addButtons(root) {
      for (const code of root.querySelectorAll("pre > code")) {
        const language = languageOf(code);
        if (!language) continue;
        const pre = code.parentElement;
        const block = document.createElement("div");
        block.className = "runnable";
        // Its label is drawn by CSS, so Find and copying never pick it up.
        const button = document.createElement("button");
        button.className = "run-btn";
        button.title = `Run this ${language.name} code in a container`;
        button.setAttribute("aria-label", "Run code");
        button.onclick = () => run(language, code.textContent);
        pre.replaceWith(block);
        block.append(pre, button);
      }
    },
  };
}
