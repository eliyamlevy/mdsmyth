// Drag tabs along the tab row to reorder them.
//
// This uses pointer events because Tauri's file drop handling keeps HTML
// drag-and-drop events from reaching the page. While a tab is dragged only
// transforms change; the elements move once, on drop.

const THRESHOLD = 5; // pixels before a press becomes a drag
const EDGE = 32; // distance from either end where the row starts to scroll
const SCROLL_SPEED = 0.5; // pixels per millisecond

/**
 * strip: the element whose children are the tabs, in order.
 * keepFocus: focus stays here when a tab is pressed, if it was here before.
 * onMove(from, to): the tab at index `from` now belongs at index `to`.
 */
export function createTabDrag({ strip, keepFocus, onMove }) {
  let drag = null;
  let suppressClick = false;

  function begin() {
    drag.items = [...strip.children].map((node) => ({
      node,
      left: node.offsetLeft,
      width: node.offsetWidth,
    }));
    drag.from = drag.to = drag.items.findIndex((i) => i.node === drag.tab);
    drag.started = true;
    suppressClick = true;
    strip.setPointerCapture(drag.pointerId);
    strip.classList.add("reordering");
    drag.tab.classList.add("dragging");
    drag.lastFrame = performance.now();
    drag.frame = requestAnimationFrame(autoScroll);
  }

  function update() {
    const { items, from } = drag;
    const own = items[from];
    const first = items[0];
    const last = items[items.length - 1];
    const wanted = drag.x - drag.startX + strip.scrollLeft - drag.startScroll;
    const dx = Math.min(
      Math.max(wanted, first.left - own.left),
      last.left + last.width - own.left - own.width
    );
    const left = own.left + dx;
    const right = left + own.width;

    // A neighbour gives way once the leading edge passes its middle.
    const middle = (item) => item.left + item.width / 2;
    drag.to = from;
    while (drag.to < items.length - 1 && right > middle(items[drag.to + 1])) drag.to++;
    while (drag.to > 0 && left < middle(items[drag.to - 1])) drag.to--;

    const room = own.width + (parseFloat(getComputedStyle(strip).columnGap) || 0);
    items.forEach(({ node }, i) => {
      let shift = 0;
      if (i === from) shift = dx;
      else if (i > from && i <= drag.to) shift = -room;
      else if (i < from && i >= drag.to) shift = room;
      node.style.transform = shift ? `translateX(${shift}px)` : "";
    });
  }

  function autoScroll(now) {
    if (!drag?.started) return;
    if (!drag.tab.isConnected) return end(false);
    const box = strip.getBoundingClientRect();
    const before = strip.scrollLeft;
    const step = Math.max(1, Math.round((now - drag.lastFrame) * SCROLL_SPEED));
    drag.lastFrame = now;
    if (drag.x < box.left + EDGE) strip.scrollLeft -= step;
    else if (drag.x > box.right - EDGE) strip.scrollLeft += step;
    if (strip.scrollLeft !== before) update();
    drag.frame = requestAnimationFrame(autoScroll);
  }

  function end(commit) {
    if (!drag) return;
    const { started, tab, items, from, to, pointerId, frame } = drag;
    drag = null;
    if (!started) return;
    cancelAnimationFrame(frame);
    if (strip.hasPointerCapture(pointerId)) strip.releasePointerCapture(pointerId);
    strip.classList.remove("reordering");
    tab.classList.remove("dragging");
    for (const { node } of items) node.style.transform = "";
    // The row may have been redrawn mid-drag, making these positions stale.
    if (!commit || !tab.isConnected || from === to) return;
    const target = items[to].node;
    if (to > from) target.after(tab);
    else target.before(tab);
    onMove(from, to);
  }

  strip.addEventListener("pointerdown", (e) => {
    end(false);
    suppressClick = false;
    const tab = e.target.closest(".tab");
    if (e.button !== 0 || !tab || e.target.closest(".tab-close")) return;
    drag = {
      tab,
      pointerId: e.pointerId,
      startX: e.clientX,
      x: e.clientX,
      startScroll: strip.scrollLeft,
    };
  });

  strip.addEventListener("mousedown", (e) => {
    if (keepFocus.contains(document.activeElement)) e.preventDefault();
  });

  // On the window, so a fast press-and-flick that leaves the row still counts.
  window.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    if (!drag.tab.isConnected || !(e.buttons & 1)) return end(false);
    drag.x = e.clientX;
    if (!drag.started) {
      if (Math.abs(drag.x - drag.startX) < THRESHOLD) return;
      begin();
    }
    update();
  });
  window.addEventListener("pointerup", (e) => e.pointerId === drag?.pointerId && end(true));
  window.addEventListener("pointercancel", (e) => e.pointerId === drag?.pointerId && end(false));
  window.addEventListener("blur", () => end(false));

  window.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Escape" || !drag?.started) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      end(false);
    },
    true
  );

  // Letting go after a drag is not a click on whatever is underneath.
  strip.addEventListener(
    "click",
    (e) => {
      if (!suppressClick) return;
      suppressClick = false;
      e.stopPropagation();
    },
    true
  );
}
