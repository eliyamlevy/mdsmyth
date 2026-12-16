// Theme colors and the JSON theme format. No DOM code here.

// Every color a theme defines; each becomes the CSS variable of the same name.
export const KEYS = ("bg panel ink text2 muted line soft dash chrome hover code-bg syntax " +
  "h1 h2 h3 bold italic code link quote marker table-head").split(" ");

// The ones offered as color pickers.
export const PICKERS = [
  ["Text", [
    ["h1", "Heading 1"], ["h2", "Heading 2"], ["h3", "Heading 3+"], ["ink", "Body text"],
    ["bold", "Bold"], ["italic", "Italic"], ["link", "Links"], ["quote", "Quotes"],
    ["code", "Code"], ["code-bg", "Code background"], ["marker", "List markers"],
    ["table-head", "Table headers"], ["syntax", "Markdown symbols"],
  ]],
  ["Window", [
    ["bg", "Background"], ["panel", "Page"], ["muted", "Secondary text"],
    ["line", "Borders"], ["soft", "Dividers"], ["chrome", "Inactive tabs"],
  ]],
];

const theme = (name, appearance, values) => ({
  name,
  appearance,
  colors: Object.fromEntries(values.split(" ").map((v, i) => [KEYS[i], v])),
});

export const BUILT_IN = {
  light: theme("Light", "light",
    "#e9edf2 #f8fafc #1b2430 #47566a #6b7a8f #34445a #cfd8e3 #8c9bb0 #e1e7ef #e8edf4 #ebf0f6 #a9b6c7 " +
    "#163e73 #1f5f99 #2b6f86 #111a27 #6a3fa0 #a8432a #2a5fb0 #4d6a58 #b06a14 #1f5f99"),
  dark: theme("Dark", "dark",
    "#131820 #1b222c #d5dce6 #b0bccd #8694a8 #7688a0 #323d4d #5b6b82 #161c25 #28313f #252e3b #53627a " +
    "#9cc7ff #7fd1e0 #8fd6b5 #ffffff #c9aef5 #f2a98c #8ab4f0 #93a9c4 #e8c27a #7fd1e0"),
  // The first look the app had: plain grays, following the Mac's light/dark.
  "original-light": theme("Original", "light",
    "#f4f4f2 #ffffff #1d1d1d #555555 #777777 #2a2a2a #d6d6d2 #9a9a96 #ececea #efefed #f0f0ee #b9b9b4 " +
    "#1d1d1d #1d1d1d #1d1d1d #1d1d1d #1d1d1d #1d1d1d #2f5fa8 #55554f #777777 #1d1d1d"),
  "original-dark": theme("Original", "dark",
    "#161616 #1e1e1e #e6e6e3 #aaaaaa #8d8d88 #8a8a86 #3a3a38 #666666 #191919 #2c2c2c #2a2a28 #5a5a57 " +
    "#e6e6e3 #e6e6e3 #e6e6e3 #e6e6e3 #e6e6e3 #e6e6e3 #8ab4f0 #b0b0aa #8d8d88 #e6e6e3"),
  jellybeans: theme("Jellybeans", "dark",
    "#101010 #151515 #e8e8d3 #c7c7b4 #888888 #5a5a5a #303030 #606060 #1c1c1c #2a2a2a #222222 #5c5c5c " +
    "#ffb964 #fad07a #99ad6a #ffffff #c6b6ee #cf6a4c #8fbfdc #888888 #8197bf #ffb964"),
  hacker: theme("Hacker", "dark",
    "#000000 #050805 #8fd99b #74bd81 #4e8a5a #2f7a42 #17331f #2f5a3a #000000 #0f2415 #0b160e #35603f " +
    "#5cf27d #3fd68a #9fdc5a #c8f7cf #6fc7a0 #a9e34b #4ee8b0 #5f9c6c #2fbf5c #5cf27d"),
  amber: theme("Amber", "dark",
    "#140e07 #1c140a #f0c987 #d4ad6c #a3834f #9a7436 #3d2d16 #6b5228 #171008 #2e2210 #261c0e #6e5730 " +
    "#ffb43d #ff9a3c #e8c35a #ffe6b8 #e0a96d #ffd166 #ffc46b #b8975f #e8912d #ffb43d"),
  sepia: theme("Sepia", "light",
    "#e9dfc9 #f6eedb #43362a #5f4f3e #85725c #6b5740 #d8cab0 #a8947a #e0d4bb #eadfc8 #ece2cb #b3a288 " +
    "#6e2f1a #8a4b20 #7a612a #2a2018 #6a4a63 #8c3b2a #2e5e73 #6f6650 #a0622d #8a4b20"),
  nord: theme("Nord", "dark",
    "#242933 #2e3440 #d8dee9 #c2cad8 #8f9bb0 #6d7a93 #434c5e #5b677d #272c36 #3b4252 #3b4252 #616e88 " +
    "#88c0d0 #81a1c1 #8fbcbb #eceff4 #b48ead #d08770 #88c0d0 #9aa7bd #ebcb8b #81a1c1"),
  synthwave: theme("Synthwave", "dark",
    "#150f24 #1e1633 #e4daf5 #c5b8e0 #9385b5 #7b62a8 #3a2b5c #624d8a #19122b #2c2147 #2a1f45 #6a5a92 " +
    "#ff7ac6 #6ee7f2 #b794ff #ffffff #ffb3de #ffd27a #6ee7f2 #a897cc #ff7ac6 #6ee7f2"),
};

/** Choices that always exist, in the order shown. */
export const CHOICES = [
  ["system", "System"], ["light", "Light"], ["dark", "Dark"],
  ["original", "Original"], ["jellybeans", "Jellybeans"], ["hacker", "Hacker"],
  ["amber", "Amber"], ["sepia", "Sepia"], ["nord", "Nord"], ["synthwave", "Synthwave"],
];

const HEX = /^#[0-9a-f]{6}$/i;

/** Keep only known keys with #rrggbb values. */
export function cleanColors(colors) {
  return Object.fromEntries(
    KEYS.filter((k) => HEX.test(colors?.[k])).map((k) => [k, colors[k].toLowerCase()])
  );
}

export function toThemeFile({ name, appearance, colors }) {
  return JSON.stringify({ format: "mdsmyth-theme", version: 1, name, appearance, colors }, null, 2) + "\n";
}

/** Parse an imported theme. Colors it leaves out come from Light or Dark. */
export function fromThemeFile(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("The file is not valid JSON.");
  }
  const colors = cleanColors(data?.colors);
  if (data?.format !== "mdsmyth-theme" || !Object.keys(colors).length) {
    throw new Error("The file is not an mdsmyth theme.");
  }
  const appearance = data.appearance === "light" ? "light" : "dark";
  return {
    name: String(data.name || "Imported theme").trim().slice(0, 40) || "Imported theme",
    appearance,
    colors: { ...BUILT_IN[appearance].colors, ...colors },
  };
}
