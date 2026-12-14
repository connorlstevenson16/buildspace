// World coordinates, before pan and zoom. Leave crowded planets unlabeled
// when neither side is free. Their full text remains in hover and the sidebar.
export function placeCaptions(planets, hits, bounds, selected, hovered) {
  const { cx, cy, left, right, top, bottom } = bounds;
  const width = Math.min(planets.length > 6 ? 138 : 200, right - left - 12);
  if (width < 80) return [];
  const priority = ({ s }) => s === hovered ? 4 : s.key === selected ? 3
    : s.appState === 'needs-you' ? 2 : s.appState === 'working' ? 1 : 0;
  const reserved = [
    { x: cx, y: cy, rx: 48, ry: 48 },
    { x: cx, y: cy + 67, rx: 106, ry: 24 },
    ...hits.map(({ x, y, r }) => ({ x, y, rx: r + 6, ry: r + 6 })),
  ];
  const out = [];
  const rx = width / 2 + 5, ry = 19;
  for (const pl of [...planets].sort((a, b) => priority(b) - priority(a))) {
    if (pl.x < left || pl.x > right || pl.y < top || pl.y > bottom) continue;
    const x = Math.max(left + rx, Math.min(right - rx, pl.x));
    const gap = pl.s.subagents?.length ? 54 : 43;
    for (const y of [pl.y + gap, pl.y - gap]) {
      if (y - ry < top || y + ry > bottom) continue;
      if (reserved.some(b => Math.abs(b.x - x) < rx + b.rx && Math.abs(b.y - y) < ry + b.ry)) continue;
      reserved.push({ x, y, rx, ry });
      out.push({ s: pl.s, x, y, width });
      break;
    }
  }
  return out;
}
