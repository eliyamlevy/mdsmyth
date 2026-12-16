// The theme section of Settings: choosing, editing, saving, importing and
// exporting themes. Everything chosen here is kept in the settings file.

import { BUILT_IN, CHOICES, PICKERS, cleanColors, fromThemeFile, toThemeFile } from "./themes.js";

const systemDark = window.matchMedia("(prefers-color-scheme: dark)");

/** Turn stored JSON into settings, dropping anything unusable. */
function parseSettings(text) {
  const settings = { theme: "system", edits: {}, custom: {} };
  let data;
  try {
    data = JSON.parse(text) || {};
  } catch {
    return settings;
  }
  for (const [id, t] of Object.entries(data.custom || {})) {
    if (!/^custom-\d+$/.test(id)) continue;
    const appearance = t.appearance === "light" ? "light" : "dark";
    settings.custom[id] = {
      name: String(t.name || "My theme"),
      appearance,
      colors: { ...BUILT_IN[appearance].colors, ...cleanColors(t.colors) },
    };
  }
  for (const [id, colors] of Object.entries(data.edits || {})) {
    if (BUILT_IN[id]) settings.edits[id] = cleanColors(colors);
  }
  // "appearance" is what earlier versions called the theme.
  const chosen = data.theme || data.appearance;
  if (CHOICES.some(([id]) => id === chosen) || settings.custom[chosen]) settings.theme = chosen;
  return settings;
}

/**
 * @param {HTMLElement} panel  the settings page
 * @param {object} io
 * @param {() => Promise<?string>} io.load      stored settings JSON
 * @param {(text: string) => Promise} io.save
 * @param {() => Promise<?string>} io.importFile  text of a file the user picks
 * @param {(name: string, text: string) => Promise} io.exportFile
 * @param {(appearance: ?string) => void} io.setWindowTheme
 * @param {(title: string, text: string) => Promise} io.showError
 */
export async function initTheme(panel, io) {
  const find = (role) => panel.querySelector(`[data-role="${role}"]`);
  const button = (action) => panel.querySelector(`[data-action="${action}"]`);
  const list = find("themes");
  const pickers = find("pickers");
  const nameInput = find("name");
  const status = find("status");

  let settings = parseSettings(null);
  let queue = Promise.resolve();
  let timer = 0;

  /** The theme on screen: its storage id and its colors including edits. */
  function current() {
    let id = settings.theme;
    const mode = systemDark.matches ? "dark" : "light";
    if (id === "system") id = mode;
    if (id === "original") id = `original-${mode}`;
    const base = BUILT_IN[id] || settings.custom[id];
    return { id, ...base, colors: { ...base.colors, ...settings.edits[id] } };
  }

  /** Write settings now; saves run one after another. */
  function persist() {
    clearTimeout(timer);
    const text = JSON.stringify(settings, null, 2);
    queue = queue
      .then(() => io.save(text))
      .catch((err) => io.showError("Could not save settings", String(err)));
  }

  function paintColors() {
    const { colors, appearance } = current();
    const root = document.documentElement;
    for (const [key, value] of Object.entries(colors)) root.style.setProperty(`--${key}`, value);
    root.style.colorScheme = appearance;
  }

  function refresh() {
    paintColors();
    const theme = current();

    const choices = [...CHOICES, ...Object.entries(settings.custom).map(([id, t]) => [id, t.name])];
    list.replaceChildren(
      ...choices.map(([id, name]) => {
        const b = document.createElement("button");
        b.textContent = name;
        b.dataset.theme = id;
        b.classList.toggle("on", id === settings.theme);
        b.setAttribute("aria-pressed", id === settings.theme);
        return b;
      })
    );

    for (const input of pickers.querySelectorAll("input")) input.value = theme.colors[input.name];
    find("editing").textContent = `Editing: ${theme.name} (${theme.appearance})`;

    const isCustom = Boolean(settings.custom[theme.id]);
    nameInput.value = isCustom ? theme.name : "";
    button("delete").classList.toggle("hidden", !isCustom);
    button("reset").classList.toggle("hidden", isCustom || !settings.edits[theme.id]);

    const followsMac = settings.theme === "system" || settings.theme === "original";
    io.setWindowTheme(followsMac ? null : theme.appearance);
  }

  /** Add a theme to the list and switch to it. A repeated name replaces or is numbered. */
  function addTheme(theme, { replace }) {
    const taken = (name) =>
      CHOICES.some(([, n]) => n.toLowerCase() === name.toLowerCase()) ||
      (!replace && Object.values(settings.custom).some((t) => t.name === name));
    let name = theme.name;
    for (let n = 2; taken(name); n++) name = `${theme.name} ${n}`;

    const existing = Object.keys(settings.custom).find((id) => settings.custom[id].name === name);
    const used = Object.keys(settings.custom).map((id) => Number(id.split("-")[1]));
    const id = existing || `custom-${Math.max(0, ...used) + 1}`;
    settings.custom[id] = { name, appearance: theme.appearance, colors: theme.colors };
    settings.theme = id;
    return name;
  }

  function saveTheme() {
    const name = nameInput.value.trim().slice(0, 40);
    if (!name) {
      status.textContent = "Type a name for the theme first.";
      nameInput.focus();
      return;
    }
    const { id, appearance, colors } = current();
    const saved = addTheme({ name, appearance, colors }, { replace: true });
    delete settings.edits[id]; // the changes now live in the saved theme
    persist();
    refresh();
    status.textContent = `Saved "${saved}".`;
  }

  const actions = {
    save: saveTheme,
    reset() {
      delete settings.edits[current().id];
      persist();
      refresh();
    },
    delete() {
      delete settings.custom[current().id];
      settings.theme = "system";
      persist();
      refresh();
    },
    async import() {
      try {
        const text = await io.importFile();
        if (text == null) return;
        const name = addTheme(fromThemeFile(text), { replace: false });
        persist();
        refresh();
        status.textContent = `Imported "${name}".`;
      } catch (err) {
        await io.showError("Could not import theme", err.message || String(err));
      }
    },
    async export() {
      try {
        const theme = current();
        await io.exportFile(theme.name, toThemeFile(theme));
      } catch (err) {
        await io.showError("Could not export theme", err.message || String(err));
      }
    },
  };

  // Build the color pickers once.
  for (const [title, entries] of PICKERS) {
    const heading = document.createElement("h4");
    heading.textContent = title;
    pickers.append(heading);
    for (const [key, label] of entries) {
      const row = document.createElement("label");
      const input = document.createElement("input");
      input.type = "color";
      input.name = key;
      row.append(label, input);
      pickers.append(row);
    }
  }

  // Colors apply live while dragging in the macOS color panel.
  pickers.addEventListener("input", (e) => {
    const { id } = current();
    const { name: key, value } = e.target;
    if (settings.custom[id]) settings.custom[id].colors[key] = value;
    else (settings.edits[id] ||= {})[key] = value;
    paintColors();
    button("reset").classList.toggle("hidden", Boolean(settings.custom[id]));
    clearTimeout(timer);
    timer = setTimeout(persist, 300);
  });
  pickers.addEventListener("change", persist);

  panel.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    status.textContent = "";
    if (b.dataset.theme) {
      settings.theme = b.dataset.theme;
      persist();
      refresh();
    } else if (actions[b.dataset.action]) {
      actions[b.dataset.action]();
    }
  });
  nameInput.addEventListener("keydown", (e) => e.key === "Enter" && saveTheme());
  systemDark.addEventListener("change", refresh);

  try {
    settings = parseSettings(await io.load());
  } catch (err) {
    console.error("Could not load settings", err);
  }
  refresh();
}
