// Minimal table of contents: one pin per heading on the right edge.
// Longer pin = bigger heading. Pins lean toward the pointer, the current
// section stays pulled out, and clicking or dragging glides to a heading.

const WIDTHS = [24, 18, 13, 10, 8, 8]; // h1..h6, px
const PULL = 14; // furthest a pin travels toward the pointer, px
const REACH = 26; // how many px above/below the pointer are affected

const calm = window.matchMedia("(prefers-reduced-motion: reduce)");

/**
 * @param {object} o
 * @param {HTMLElement} o.stage  positioned parent for the rail
 * @param {Array<{wrap: HTMLElement, root: HTMLElement, selector: string}>} o.views
 * @param {() => void} o.tick    haptic feedback
 */
export function createToc({ stage, views, tick }) {
  const rail = document.createElement("nav");
  rail.className = "toc hidden";
  rail.setAttribute("aria-label", "Table of contents");
  const label = document.createElement("div");
  label.className = "toc-label hidden";
  stage.append(rail, label);

  let headings = [];
  let signature = "";
  let current = -1;
  let pinned = -1; // the clicked heading, until the user scrolls by hand
  let hovered = -1;
  let pointer = null;
  let dragging = false;
  let frame = 0;
  let glide = 0;

  const view = () => views.find((v) => !v.wrap.classList.contains("hidden"));

  const title = (h) => {
    const copy = h.cloneNode(true);
    copy.querySelectorAll(".mk").forEach((m) => m.remove()); // Markdown syntax
    return copy.textContent.trim();
  };

  const level = (h) => Number((h.className.match(/\bh([1-6])\b/) || h.tagName.match(/^H([1-6])$/) || [0, 6])[1]);

  const topOf = (h, wrap) =>
    h.getBoundingClientRect().top - wrap.getBoundingClientRect().top + wrap.scrollTop;

  function rebuild() {
    const v = view();
    headings = v ? [...v.root.querySelectorAll(v.selector)] : [];
    const items = headings.map((h) => ({ level: level(h), text: title(h) }));
    const next = JSON.stringify(items);
    if (next !== signature) {
      signature = next;
      pinned = -1;
      rail.replaceChildren(
        ...items.map(({ level, text }) => {
          const pin = document.createElement("button");
          pin.className = "toc-pin";
          pin.tabIndex = -1;
          pin.setAttribute("aria-label", text);
          const bar = document.createElement("span");
          bar.style.width = `${WIDTHS[level - 1]}px`;
          pin.append(bar);
          return pin;
        })
      );
      current = -1;
    }
    rail.classList.toggle("hidden", headings.length < 2);
    if (headings.length < 2) label.classList.add("hidden");
    locate();
  }

  /** Which section is at the top of the view? */
  function locate() {
    const v = view();
    if (!v || !headings.length) return;
    const { wrap } = v;
    let found = 0;
    headings.forEach((h, i) => {
      if (topOf(h, wrap) <= wrap.scrollTop + 90) found = i;
    });
    const atEnd = wrap.scrollTop > 0 && wrap.scrollTop + wrap.clientHeight >= wrap.scrollHeight - 2;
    if (atEnd) found = headings.length - 1;
    current = pinned >= 0 ? pinned : found;
    [...rail.children].forEach((p, i) => p.classList.toggle("current", i === current));
    lean();
  }

  /** Move pins toward the pointer, fading with vertical distance. */
  function lean() {
    [...rail.children].forEach((pin, i) => {
      let x = i === current ? -6 : 0;
      if (pointer) {
        const r = pin.getBoundingClientRect();
        const near = Math.exp(-(((pointer.y - (r.top + r.height / 2)) / REACH) ** 2));
        const toward = Math.max(-PULL, Math.min(2, pointer.x - (r.right - 8)));
        x += near * Math.min(toward, -8);
      }
      pin.firstChild.style.transform = `translateX(${x}px) scaleX(${i === hovered ? 1.25 : 1})`;
      pin.classList.toggle("hover", i === hovered);
    });
  }

  function hover(i) {
    if (i === hovered) return;
    hovered = i;
    if (i < 0) return label.classList.add("hidden");
    tick();
    const pin = rail.children[i];
    label.textContent = title(headings[i]) || "Untitled";
    label.classList.remove("hidden");
    const r = pin.getBoundingClientRect();
    label.style.top = `${r.top + r.height / 2 - stage.getBoundingClientRect().top}px`;
  }

  function pinAt(y) {
    let best = -1;
    let distance = Infinity;
    [...rail.children].forEach((p, i) => {
      const r = p.getBoundingClientRect();
      const d = Math.abs(y - (r.top + r.height / 2));
      if (d < distance) [best, distance] = [i, d];
    });
    return best;
  }

  function scrollToHeading(h) {
    const v = view();
    const i = headings.indexOf(h);
    if (!v || i < 0) return;
    const { wrap } = v;
    const from = wrap.scrollTop;
    const max = wrap.scrollHeight - wrap.clientHeight;
    const to = Math.max(0, Math.min(max, topOf(h, wrap) - 24));
    pinned = i;
    cancelAnimationFrame(glide);
    locate();
    if (calm.matches) return void (wrap.scrollTop = to);
    const duration = Math.min(650, 250 + Math.abs(to - from) * 0.15);
    const start = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
      wrap.scrollTop = from + (to - from) * eased;
      if (t < 1) glide = requestAnimationFrame(step);
    };
    glide = requestAnimationFrame(step);
  }

  function release() {
    cancelAnimationFrame(glide);
    if (pinned >= 0) {
      pinned = -1;
      locate();
    }
  }

  function leave() {
    pointer = null;
    hover(-1);
    lean();
  }

  rail.addEventListener("pointermove", (e) => {
    pointer = { x: e.clientX, y: e.clientY };
    const before = hovered;
    hover(pinAt(e.clientY));
    lean();
    if (dragging && hovered !== before) scrollToHeading(headings[hovered]);
  });
  rail.addEventListener("pointerdown", (e) => {
    e.preventDefault(); // keep the caret in the editor
    dragging = true;
    rail.setPointerCapture(e.pointerId);
    pointer = { x: e.clientX, y: e.clientY };
    hover(pinAt(e.clientY));
    scrollToHeading(headings[hovered]);
  });
  rail.addEventListener("lostpointercapture", () => (dragging = false));
  rail.addEventListener("pointerup", () => (dragging = false));
  rail.addEventListener("pointerleave", () => !dragging && leave());

  const schedule = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(rebuild);
  };
  for (const { wrap, root } of views) {
    new MutationObserver(schedule).observe(root, { childList: true });
    new MutationObserver(schedule).observe(wrap, { attributes: true, attributeFilter: ["class"] });
    wrap.addEventListener("scroll", locate, { passive: true });
    for (const type of ["wheel", "pointerdown", "keydown"]) {
      wrap.addEventListener(type, release, { passive: true });
    }
  }
  window.addEventListener("resize", locate);
  schedule();

  return { scrollToHeading: (h) => (rebuild(), scrollToHeading(h)) };
}
