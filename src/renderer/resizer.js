// Drag handles for resizing a side panel (the sidebar, the Files tree). Drag to resize,
// double-click to reset, or focus the handle and use ←/→. The width is remembered.

export function clampWidth(px, min, max) {
  if (px == null || px === '') return null; // nothing saved yet (Number(null) would be 0)
  const n = Number(px);
  if (!Number.isFinite(n)) return null;
  return Math.round(Math.min(max, Math.max(min, n)));
}

// handle: the separator element. apply(px) sets the width (via el.style, CSP-safe).
// getLeft(): x position (in the window) of the panel's left edge, so width = pointer x - left.
export function makeResizable({ handle, min, max, initial, storageKey, apply, getLeft, label }) {
  const stored = clampWidth(localStorage.getItem(storageKey), min, max);
  let width = stored ?? initial;
  apply(width);

  handle.setAttribute('role', 'separator');
  handle.setAttribute('aria-orientation', 'vertical');
  handle.setAttribute('aria-label', label);
  handle.setAttribute('aria-valuemin', String(min));
  handle.setAttribute('aria-valuemax', String(max));
  handle.tabIndex = 0;
  handle.title = `Drag to resize · double-click to reset`;

  function set(px, save = true) {
    const w = clampWidth(px, min, max);
    if (w == null) return;
    width = w;
    apply(w);
    handle.setAttribute('aria-valuenow', String(w));
    if (save) localStorage.setItem(storageKey, String(w));
  }
  set(width, false);

  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    try {
      handle.setPointerCapture(e.pointerId); // keep getting moves even when the pointer leaves the thin handle
    } catch {
      /* no capture (e.g. the pointer is already gone): dragging still works over the handle */
    }
    handle.classList.add('dragging');
    document.body.classList.add('resizing');
    const left = getLeft();
    const move = (ev) => set(ev.clientX - left, false);
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      handle.classList.remove('dragging');
      document.body.classList.remove('resizing');
      set(width); // save once, at the end
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  });
  handle.addEventListener('dblclick', () => set(initial));
  handle.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 48 : 16;
    if (e.key === 'ArrowLeft') set(width - step);
    else if (e.key === 'ArrowRight') set(width + step);
    else return;
    e.preventDefault();
  });
}
