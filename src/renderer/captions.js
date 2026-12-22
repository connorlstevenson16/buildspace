// World coordinates, before pan and zoom. A name goes under its planet, else above, else beside it.
// Leave crowded planets unlabeled when none is free. Their full text remains in hover and the sidebar.
// `wide` is how wide a text really is (a planet's own, or bounds.wide for the one in the middle).
export function placeCaptions(planets, hits, bounds, selected, hovered) {
  const { cx, cy, left, right, top, bottom } = bounds;
  const width = Math.min(planets.length > 6 ? 138 : 200, right - left - 12);
  if (width < 80) return [];
  const priority = ({ s }) => s === hovered ? 4 : s.key === selected ? 3
    : s.appState === 'needs-you' ? 2 : s.appState === 'working' ? 1 : 0;
  const reserved = [
    { x: cx, y: cy, rx: 48, ry: 48 },
    { x: cx, y: cy + 67, rx: Math.min(106, (bounds.wide ?? 200) / 2 + 6), ry: 24 },
    ...hits.map(({ x, y, r }) => ({ x, y, rx: r + 6, ry: r + 6 })),
  ];
  const out = [];
  const ry = 19;
  for (const pl of [...planets].sort((a, b) => priority(b) - priority(a))) {
    if (pl.x < left || pl.x > right || pl.y < top || pl.y > bottom) continue;
    const own = Math.min(width, pl.wide ?? width), rx = own / 2 + 5;
    const x0 = Math.max(left + rx, Math.min(right - rx, pl.x));
    const moons = pl.s.subagents?.length, gap = moons ? 54 : 43;
    const beside = (rx + (moons ? 50 : 24)) * (pl.x < cx ? -1 : 1); // away from the middle first
    for (const [x, y] of [[x0, pl.y + gap], [x0, pl.y - gap], [pl.x + beside, pl.y], [x0, pl.y + gap + 14], [pl.x - beside, pl.y]]) {
      if (y - ry < top || y + ry > bottom || x - rx < left || x + rx > right) continue;
      if (reserved.some(b => Math.abs(b.x - x) < rx + b.rx && Math.abs(b.y - y) < ry + b.ry)) continue;
      reserved.push({ x, y, rx, ry });
      out.push({ s: pl.s, x, y, width: own });
      break;
    }
  }
  return out;
}
