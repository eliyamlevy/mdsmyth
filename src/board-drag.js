// Dragging cards between columns. Pointer events, because Tauri's file drop
// handling keeps HTML drag-and-drop events from reaching the page.

const THRESHOLD = 5; // pixels before a press becomes a drag
const EDGE = 40; // distance from either side where the columns start to scroll

/** onDrop(path, columnKey) runs when a card is let go over a column. */
export function createCardDrag({ root, onDrop, onEnd }) {
  let drag = null;
  let suppressClick = false;

  const columnAt = (x, y) =>
    [...root.querySelectorAll("[data-column]")].find((c) => {
      const box = c.getBoundingClientRect();
      return x >= box.left && x <= box.right && y >= box.top - 40 && y <= Math.max(box.bottom, innerHeight);
    });

  function begin() {
    const box = drag.card.getBoundingClientRect();
    drag.dx = drag.startX - box.left;
    drag.dy = drag.startY - box.top;
    drag.ghost = drag.card.cloneNode(true);
    drag.ghost.classList.add("ghost");
    drag.ghost.style.width = `${box.width}px`;
    document.body.append(drag.ghost);
    drag.card.classList.add("lifted");
    document.body.classList.add("dragging-card");
    drag.started = suppressClick = true;
    drag.frame = requestAnimationFrame(scroll);
  }

  function update() {
    drag.ghost.style.transform = `translate(${drag.x - drag.dx}px, ${drag.y - drag.dy}px)`;
    const over = columnAt(drag.x, drag.y);
    if (over === drag.over) return;
    drag.over?.classList.remove("over");
    over?.classList.add("over");
    drag.over = over;
  }

  function scroll() {
    if (!drag?.started) return;
    const row = root.querySelector(".columns");
    const box = row?.getBoundingClientRect();
    if (box && drag.x < box.left + EDGE) row.scrollLeft -= 8;
    else if (box && drag.x > box.right - EDGE) row.scrollLeft += 8;
    update();
    drag.frame = requestAnimationFrame(scroll);
  }

  function end(commit) {
    if (!drag) return;
    const { started, ghost, card, over, frame } = drag;
    drag = null;
    for (const [type, fn] of Object.entries(listeners)) window.removeEventListener(type, fn, true);
    if (!started) return;
    cancelAnimationFrame(frame);
    ghost.remove();
    card.classList.remove("lifted");
    over?.classList.remove("over");
    document.body.classList.remove("dragging-card");
    if (commit && over) onDrop(card.dataset.path, over.dataset.column);
    onEnd();
    // The click, if there is one, comes right after this.
    setTimeout(() => (suppressClick = false));
  }

  const listeners = {
    pointermove: (e) => {
      if (e.pointerId !== drag.id) return;
      if (!(e.buttons & 1)) return end(false);
      drag.x = e.clientX;
      drag.y = e.clientY;
      if (!drag.started) {
        if (Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < THRESHOLD) return;
        begin();
      }
      update();
    },
    pointerup: (e) => e.pointerId === drag.id && end(true),
    pointercancel: () => end(false),
    blur: (e) => e.target === window && end(false),
    keydown: (e) => {
      if (e.key !== "Escape" || !drag.started) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      end(false);
    },
  };

  root.addEventListener("pointerdown", (e) => {
    end(false);
    suppressClick = false;
    const card = e.target.closest(".card");
    if (e.button !== 0 || !card) return;
    drag = { id: e.pointerId, card, startX: e.clientX, startY: e.clientY, x: e.clientX, y: e.clientY };
    for (const [type, fn] of Object.entries(listeners)) window.addEventListener(type, fn, true);
  });

  // Letting go after a drag is not a click on the card.
  root.addEventListener(
    "click",
    (e) => {
      if (!suppressClick) return;
      suppressClick = false;
      e.stopPropagation();
      e.preventDefault();
    },
    true
  );

  return { active: () => Boolean(drag?.started) };
}
