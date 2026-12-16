// A Markdown cheat sheet that lives off the left edge while editing. It peeks
// in when Edit mode appears, and the arrow tab folds it in and out.

const KEY = "mdsmyth.reference-open";
const calm = window.matchMedia("(prefers-reduced-motion: reduce)");

// [what you type, what you get]. The right side is fixed markup written here.
const SECTIONS = [
  ["Text", [
    ["# Title", '<b class="r-h1">Title</b>'],
    ["## Section", '<b class="r-h2">Section</b>'],
    ["### Smaller", '<b class="r-h3">Smaller</b>'],
    ["**bold**", '<b class="r-b">bold</b>'],
    ["*italic*", '<i class="r-i">italic</i>'],
    ["~~struck~~", "<s>struck</s>"],
    ["`code`", "<code>code</code>"],
  ]],
  ["Lists", [
    ["- item", '<em class="r-m">•</em> item'],
    ["1. first", '<em class="r-m">1.</em> first'],
    ["- [ ] to do", '<em class="r-m">☐</em> to do'],
    ["- [x] done", '<em class="r-m">☑</em> done'],
  ]],
  ["Links & images", [
    ["[text](https://…)", '<span class="r-a">web link</span>'],
    ["[text](page.md)", '<span class="r-a">another file</span>'],
    ["[text](#section)", '<span class="r-a">jump to heading</span>'],
    ["![alt](pic.png)", "▧ picture"],
  ]],
  ["Blocks", [
    ["> quoted", '<span class="r-q">quoted</span>'],
    ["```js\ncode\n```", "<code>code block</code>"],
    ["| a | b |\n|---|---|\n| 1 | 2 |", "<table><tr><th>a</th><th>b</th></tr><tr><td>1</td><td>2</td></tr></table>"],
    ["---", '<span class="r-hr"></span>'],
  ]],
];

/**
 * @param {object} o
 * @param {HTMLElement} o.stage      positioned parent for the sheet
 * @param {HTMLElement} o.editorWrap the sheet shows while this is visible
 * @param {() => void} o.tick        haptic feedback
 */
export function createReference({ stage, editorWrap, tick }) {
  const sheet = document.createElement("aside");
  sheet.className = "ref hidden";
  sheet.setAttribute("aria-label", "Markdown reference");
  sheet.innerHTML = `
    <div class="ref-paper"><h3>Markdown</h3></div>
    <button class="ref-handle"></button>`;
  const paper = sheet.querySelector(".ref-paper");
  const handle = sheet.querySelector(".ref-handle");

  for (const [title, rows] of SECTIONS) {
    const heading = document.createElement("h4");
    heading.textContent = title;
    paper.append(heading);
    for (const [syntax, result] of rows) {
      const row = document.createElement("div");
      row.className = "ref-row";
      const source = document.createElement("pre");
      source.textContent = syntax;
      const shown = document.createElement("div");
      shown.innerHTML = result;
      row.append(source, shown);
      paper.append(row);
    }
  }
  stage.append(sheet);

  let open = localStorage.getItem(KEY) === "yes";
  let showing = false;
  let animation = null;

  function apply() {
    sheet.classList.toggle("open", open);
    paper.inert = !open; // folded content can't be tabbed into
    handle.textContent = open ? "‹" : "›";
    handle.setAttribute("aria-expanded", open);
    handle.title = handle.ariaLabel = open ? "Fold reference away" : "Markdown reference";
  }

  /** Swipe out from the edge, bump to the right, then settle open or snap shut. */
  function enter() {
    if (calm.matches) return;
    const at = (percent, offset, extra = {}) => ({ transform: `translateX(${percent}%)`, offset, ...extra });
    const frames = open
      ? [at(-100, 0, { opacity: 0 }), at(3, 0.6, { opacity: 1 }), at(-1.5, 0.8), at(0, 1)]
      : [
          at(-100, 0, { opacity: 0, easing: "cubic-bezier(.2,.8,.3,1)" }),
          at(0, 0.36, { opacity: 1 }), // the whole sheet swipes out...
          at(5, 0.52, { easing: "ease-in-out" }), // ...a bump right...
          at(0, 0.64, { easing: "cubic-bezier(.6,0,.9,.4)" }),
          at(-102.5, 0.9), // ...and snaps shut
          at(-100, 1),
        ];
    animation?.cancel();
    // The paper is normally invisible while folded; show it for the whole entrance.
    sheet.classList.add("entering");
    const current = sheet.animate(frames, { duration: open ? 480 : 1200, delay: 60, fill: "backwards" });
    animation = current;
    const done = () => {
      if (animation === current) sheet.classList.remove("entering");
    };
    current.finished.then(done, done);
  }

  handle.addEventListener("mousedown", (e) => e.preventDefault()); // keep the caret
  handle.addEventListener("click", () => {
    animation?.cancel();
    open = !open;
    localStorage.setItem(KEY, open ? "yes" : "no");
    apply();
    tick();
  });

  // Appear and disappear with the editor.
  function sync() {
    const visible = !editorWrap.classList.contains("hidden");
    if (visible === showing) return;
    showing = visible;
    sheet.classList.toggle("hidden", !visible);
    if (visible) enter();
  }
  new MutationObserver(sync).observe(editorWrap, { attributes: true, attributeFilter: ["class"] });

  apply();
  sync();
}
