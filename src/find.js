// Find in page (⌘F), in the editor or the preview. Matches are painted with the
// CSS Custom Highlight API, so the document itself is never modified.

export function createFind({ stage, views }) {
  const bar = document.createElement("div");
  bar.className = "find hidden";
  bar.setAttribute("role", "search");
  bar.innerHTML = `
    <input type="text" placeholder="Find in page" aria-label="Find in page" spellcheck="false" />
    <span class="find-count"></span>
    <button data-step="-1" title="Previous (⇧⌘G)" aria-label="Previous match">‹</button>
    <button data-step="1" title="Next (⌘G)" aria-label="Next match">›</button>
    <button data-close title="Close (Esc)" aria-label="Close">×</button>`;
  stage.append(bar);
  const input = bar.querySelector("input");
  const count = bar.querySelector(".find-count");

  let ranges = [];
  let index = 0;

  const view = () => views.find((v) => !v.wrap.classList.contains("hidden"));
  const isOpen = () => !bar.classList.contains("hidden");

  function collect(root, query) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let text = "";
    for (let node; (node = walker.nextNode()); ) {
      nodes.push({ node, start: text.length });
      text += node.data;
    }
    // The last node starting at or before an offset (or before it, for an end).
    const locate = (offset, isEnd) => {
      let i = nodes.length - 1;
      while (i > 0 && (isEnd ? nodes[i].start >= offset : nodes[i].start > offset)) i--;
      return [nodes[i].node, offset - nodes[i].start];
    };
    const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
    return [...text.matchAll(pattern)].map((m) => {
      const range = document.createRange();
      range.setStart(...locate(m.index, false));
      range.setEnd(...locate(m.index + m[0].length, true));
      return range;
    });
  }

  function paint() {
    if (!window.CSS?.highlights) return;
    CSS.highlights.set("find", new Highlight(...ranges.filter((_, i) => i !== index)));
    CSS.highlights.set("find-current", new Highlight(...(ranges[index] ? [ranges[index]] : [])));
  }

  function reveal() {
    const v = view();
    if (!v || !ranges[index]) return;
    const match = ranges[index].getBoundingClientRect();
    const box = v.wrap.getBoundingClientRect();
    if (match.top < box.top + 60 || match.bottom > box.bottom - 30) {
      v.wrap.scrollTop += match.top - box.top - box.height / 2;
    }
  }

  function show() {
    count.textContent = !input.value ? "" : ranges.length ? `${index + 1} of ${ranges.length}` : "No results";
    paint();
  }

  /** Search again. A new query jumps to the first match on screen or below. */
  function search({ jump }) {
    const v = view();
    ranges = v && input.value ? collect(v.root, input.value) : [];
    if (jump && v) {
      const top = v.wrap.getBoundingClientRect().top;
      index = Math.max(0, ranges.findIndex((r) => r.getBoundingClientRect().top >= top));
    }
    index = Math.min(index, Math.max(0, ranges.length - 1));
    show();
    if (jump) reveal();
  }

  function step(by) {
    if (!isOpen()) return open();
    if (!ranges.length) return;
    index = (index + by + ranges.length) % ranges.length;
    show();
    reveal();
  }

  function open() {
    if (!view()) return;
    bar.classList.remove("hidden");
    input.focus();
    input.select();
    search({ jump: true });
  }

  function close() {
    bar.classList.add("hidden");
    ranges = [];
    paint();
    const v = view();
    if (v?.root.isContentEditable) v.root.focus({ preventScroll: true });
  }

  input.addEventListener("input", () => search({ jump: true }));
  bar.addEventListener("keydown", (e) => {
    if (e.key === "Escape") close();
    else if (e.key === "Enter" && e.target === input) {
      e.preventDefault();
      step(e.shiftKey ? -1 : 1);
    }
  });
  bar.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.step) step(Number(b.dataset.step));
    else close();
  });

  // Keep matches correct while typing, switching tabs or switching views.
  let frame = 0;
  const refresh = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      if (!isOpen()) return;
      if (view()) search({ jump: false });
      else close();
    });
  };
  for (const { wrap, root } of views) {
    new MutationObserver(refresh).observe(root, { childList: true });
    new MutationObserver(refresh).observe(wrap, { attributes: true, attributeFilter: ["class"] });
  }

  return { open, step };
}
