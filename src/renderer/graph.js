import { placeCaptions } from './captions.js';
import { attentionLine, sessionLine } from '../shared/session-labels.js';
// Space-themed canvas: projects are galaxies (home), and inside a project the project is a sun with
// each agent as a planet and its helpers as moons. Hover focus, scroll-to-zoom and drag-to-pan. app.js owns the data; this file only draws and hit-tests.

import { createExtras } from './space-extras.js';

export const STATE_COLORS = {
  working: '#4ade80',
  'needs-you': '#fbbf24',
  idle: '#6b7280',
  unknown: '#94a3b8',
  done: '#4ade80',
  failed: '#f87171',
  stopped: '#4b5563',
};
const STATE_ALPHA = { done: 0.4, stopped: 0.55, idle: 0.85 };
const FONT = '"Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif';

// A subagent with a terminal of its own, or the session a built-in helper belongs to.
const own = (hit) => (hit.data.term != null ? hit.data : hit.parent);

export function createGraph(canvas, { onClickProject, onClickSession, onSessionMenu, onHover }) {
  const ctx = canvas.getContext('2d');
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let view = { mode: 'home', projects: [] };
  let selectedKey = null;
  let hits = [];
  let hover = null;
  let w = 0, h = 0, dpr = 1;
  const cam = { x: 0, y: 0, k: 1 };
  let enterAt = performance.now();
  const t0 = performance.now();
  const stars = makeStars();
  const extras = createExtras(ctx); // shooting stars, rocket, a Claude Code vs Codex scuffle… (none with reduce motion)
  let nowS = 0; // real seconds since start, for the extras

  new ResizeObserver(() => {
    dpr = window.devicePixelRatio || 1;
    w = canvas.clientWidth;
    h = canvas.clientHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }).observe(canvas);

  // ---------- input: hover, click, pan, zoom ----------
  let inset = 0, insetTarget = 0;
  const toWorld = (mx, my) => ({ x: (mx - w / 2 - cam.x + inset / 2) / cam.k + w / 2, y: (my - h / 2 - cam.y) / cam.k + h / 2 });
  let drag = null;

  canvas.addEventListener('mousedown', (e) => {
    drag = { x: e.offsetX, y: e.offsetY, cx: cam.x, cy: cam.y, moved: false };
  });
  addEventListener('mouseup', () => {
    canvas.classList.remove('grabbing');
    setTimeout(() => (drag = null), 0);
  });
  canvas.addEventListener('mousemove', (e) => {
    if (drag && (e.buttons & 1)) {
      const dx = e.offsetX - drag.x, dy = e.offsetY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) {
        drag.moved = true;
        canvas.classList.add('grabbing');
      }
      if (drag.moved) {
        cam.x = drag.cx + dx;
        cam.y = drag.cy + dy;
        onHover(null);
        return;
      }
    }
    const p = toWorld(e.offsetX, e.offsetY);
    hover = hitAt(p.x, p.y);
    canvas.style.cursor = hover ? 'pointer' : 'grab';
    onHover(hover, e.clientX, e.clientY);
  });
  canvas.addEventListener('mouseleave', () => {
    hover = null;
    onHover(null);
  });
  canvas.addEventListener('contextmenu', (e) => {
    const p = toWorld(e.offsetX, e.offsetY);
    const hit = hitAt(p.x, p.y);
    if (hit?.kind === 'session') onSessionMenu(e, hit.data);
    if (hit?.kind === 'subagent') onSessionMenu(e, own(hit));
  });
  canvas.addEventListener('click', (e) => {
    if (drag?.moved) return;
    const p = toWorld(e.offsetX, e.offsetY);
    const hit = hitAt(p.x, p.y);
    if (!hit) {
      if (view.mode === 'project' && Math.hypot(p.x - w / 2, p.y - h / 2) <= 36 && !reduceMotion) extras.sunClicked(nowS);
      return onClickSession(null);
    }
    if (hit.kind === 'project') onClickProject(hit.data);
    else if (hit.kind === 'session') onClickSession(hit.data);
    else if (hit.kind === 'subagent') onClickSession(own(hit));
  });
  canvas.addEventListener('dblclick', (e) => {
    const p = toWorld(e.offsetX, e.offsetY);
    if (!hitAt(p.x, p.y)) resetCamera();
  });
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const before = toWorld(e.offsetX, e.offsetY);
      cam.k = clamp(cam.k * Math.exp(-e.deltaY * 0.0015), view.project?.sun ? 0.05 : 0.4, 2.6);
      const after = toWorld(e.offsetX, e.offsetY);
      cam.x += (after.x - before.x) * cam.k;
      cam.y += (after.y - before.y) * cam.k;
    },
    { passive: false },
  );

  function resetCamera() {
    cam.x = 0;
    cam.y = 0;
    cam.k = 1;
  }

  function hitAt(x, y) {
    let best = null;
    for (const hh of hits) {
      const d = Math.hypot(x - hh.x, y - hh.y);
      if (d <= hh.r + 5 / cam.k && (!best || hh.r < best.r)) best = hh;
    }
    return best;
  }

  // ---------- frame loop ----------
  function frame(now) {
    const t = reduceMotion ? 0 : (now - t0) / 1000;
    const enter = reduceMotion ? 1 : easeOut(clamp((now - enterAt) / 520, 0, 1));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    nowS = (now - t0) / 1000;
    drawStars(t);
    if (!reduceMotion && w > 0) extras.drawSky(nowS, w, h);

    // camera + a gentle "zoom in" when a view opens; shift left while the panel is open
    inset += (insetTarget - inset) * (reduceMotion ? 1 : 0.12);
    const k = cam.k * (0.94 + 0.06 * enter);
    ctx.translate(w / 2 + cam.x - inset / 2, h / 2 + cam.y);
    ctx.scale(k, k);
    ctx.translate(-w / 2, -h / 2);
    ctx.globalAlpha = enter;

    hits = [];
    if (w > 0 && h > 0) {
      if (view.mode === 'home') drawHome(t);
      else drawProject(t, k);
    }
    ctx.globalAlpha = 1;
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  function drawStars(t) {
    if (!(w > 0 && h > 0)) return; // not laid out yet
    for (const s of stars) {
      const x = ((s.x * w + cam.x * s.z * 0.3 + t * s.v) % w + w) % w;
      const y = ((s.y * h + cam.y * s.z * 0.3) % h + h) % h;
      const a = s.a * (0.7 + 0.3 * Math.sin(t * s.tw + s.p));
      if (!s.bright) {
        ctx.fillStyle = `rgba(${s.rgb},${a})`;
        ctx.fillRect(x, y, s.size, s.size);
        continue;
      }
      // The few bright ones: a soft coloured glow, a white core, and thin cross spikes. Kept a
      // little dim on purpose, so they aren't mistaken for agents.
      const g = ctx.createRadialGradient(x, y, 0, x, y, s.size * 4);
      g.addColorStop(0, `rgba(${s.rgb},${a * 0.4})`);
      g.addColorStop(1, `rgba(${s.rgb},0)`);
      ctx.fillStyle = g;
      ctx.fillRect(x - s.size * 4, y - s.size * 4, s.size * 8, s.size * 8);
      ctx.fillStyle = `rgba(255,255,255,${a})`;
      ctx.beginPath();
      ctx.arc(x, y, s.size * 0.55, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = `rgba(${s.rgb},${a * 0.45})`;
      ctx.lineWidth = 1;
      line(x - s.spike, y, x + s.spike, y);
      line(x, y - s.spike, x, y + s.spike);
    }
  }

  // Which nodes stay bright while something is hovered (Obsidian-style focus).
  function focusOf(kind, data, project) {
    if (!hover) return 1;
    const hp = hover.kind === 'project' ? hover.data : hover.project;
    if (kind === 'project') return data === hp ? 1 : 0.22;
    if (hover.kind === 'project') return project === hp ? 1 : 0.22;
    const hs = hover.kind === 'subagent' ? hover.parent : hover.data;
    return data === hs ? 1 : project === hp && hover.kind !== 'project' ? 0.55 : 0.22;
  }

  // ---------- Home: every project is a galaxy; its agents are bright stars in the arms ----------
  function drawHome(t) {
    const ps = view.projects;
    if (!ps.length) return;
    const cx = w / 2, cy = h / 2;
    const spacing = clamp(Math.min(w, h) / 1.9, 300, 440);

    // sunflower spiral (organic but stable), then centre the whole group on screen
    const nodes = ps.map((p, i) => {
      const rr = spacing * Math.sqrt(i) * 0.95;
      const a = i * 2.39996 + 0.6;
      return { p, x: Math.cos(a) * rr, y: Math.sin(a) * rr * 0.8, R: clamp(74 + Math.sqrt(p.sessions.length) * 12, 74, 112) };
    });
    const xs = nodes.map((n) => n.x), ys = nodes.map((n) => n.y);
    const ox = cx - (Math.min(...xs) + Math.max(...xs)) / 2;
    const oy = cy - (Math.min(...ys) + Math.max(...ys)) / 2 - 20;
    nodes.forEach((n, i) => {
      n.x += ox + Math.sin(t * 0.15 + i * 1.9) * 4;
      n.y += oy + Math.cos(t * 0.13 + i * 1.3) * 3;
    });

    for (const { p, x, y, R } of nodes) {
      const g = galaxyOf(p);
      const c = p.counts;
      const busy = c.working > 0;
      const spin = t * (busy ? 0.09 : 0.035) * g.dir; // turns a little faster while agents work
      const isHover = hover?.data === p;
      ctx.save();
      ctx.globalAlpha *= focusOf('project', p);

      // where a point at (angle a, distance d 0..1) of the disc lands on screen: flattened + tilted
      const place = (a, d) => {
        const px = Math.cos(a + spin) * d * R, py = Math.sin(a + spin) * d * R * g.flat;
        return { x: x + px * g.cos - py * g.sin, y: y + px * g.sin + py * g.cos };
      };

      halo(x, y, R * 2.1, '#07080c', 0.72); // dims the starfield behind it, so the sky never washes a galaxy out
      halo(x, y, R * 2.6, p.color, isHover ? 0.1 : 0.06); // very wide, faint: blends into the sky
      discGlow(x, y, R * 1.5, g, p.color, isHover ? 0.3 : 0.22);
      discGlow(x, y, R * 0.8, g, mix(p.color, '#ffffff', 0.35), 0.22);
      const pulse = c['needs-you'] ? STATE_COLORS['needs-you'] : busy ? STATE_COLORS.working : null;
      if (pulse) ripple(x, y, R * 0.22, pulse, t, c['needs-you'] ? 1.3 : 1);

      // spiral arms: a fixed cloud of specks per project (seeded by its id), rotating together
      for (const s of g.specks) {
        const q = place(s.a, s.d);
        ctx.fillStyle = s.fill;
        ctx.fillRect(q.x, q.y, s.size, s.size);
      }
      // bright core
      discGlow(x, y, R * 0.5, g, mix(p.color, '#fff4e0', 0.6), 0.85);
      halo(x, y, R * 0.14, '#ffffff', 0.95);
      if (isHover) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(g.tilt);
        ctx.beginPath();
        ctx.ellipse(0, 0, R * 1.08, R * g.flat * 1.08, 0, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(255,255,255,0.35)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.restore();
      }
      hits.push({ x, y, r: R * 0.8, kind: 'project', data: p });

      // agents: stars sitting in the arms, coloured by state
      p.sessions.forEach((s, j) => {
        const arm = j % 2, d = 0.48 + ((j * 0.37) % 0.42);
        const q = place(arm * Math.PI + d * 3.4 + j * 0.25, d);
        const col = STATE_COLORS[s.appState];
        const live = s.appState === 'working' || s.appState === 'needs-you';
        if (live) sparkle(q.x, q.y, 9, col, 0.8);
        node(q.x, q.y, 4.5, col, STATE_ALPHA[s.appState] ?? 1, live ? 12 : 4);
        if (hover?.data === s) ring(q.x, q.y, 8, '#ffffff', 0.7, 1.3);
        hits.push({ x: q.x, y: q.y, r: 6, kind: 'session', data: s, project: p });
      });

      const below = y + R * 1.05 + 30;
      label(p.name, x, below, 16.5, '#f4f6fb', 700);
      const helpers = p.sessions.reduce((n, s) => n + (s.subagents ?? []).filter((a) => !a.finished).length, 0);
      label(attentionLine(p.sessions) || p.countLine + (helpers ? ` · ${helpers} helper${helpers === 1 ? '' : 's'}` : ''),
        x, below + 20, 12.5, c['needs-you'] ? '#fbbf24' : '#7d8496', 500);
      ctx.restore();
    }
  }

  // One galaxy shape per project, made once from its id so it always looks the same.
  // Layers, inside out: a dense bulge, spiral arms, then a wide thin halo of stars whose density
  // falls off gradually, so the galaxy rises out of the background sky instead of starting abruptly.
  const galaxies = new Map();
  function galaxyOf(p) {
    const cacheKey = `${p.id}|${p.color}`;
    let g = galaxies.get(cacheKey);
    if (g) return g;
    let seed = (p.id * 7919 + 13) % 2147483647 || 1;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const tilt = (rnd() - 0.5) * 1.1;
    g = { tilt, cos: Math.cos(tilt), sin: Math.sin(tilt), flat: 0.58 + rnd() * 0.17, dir: rnd() < 0.5 ? -1 : 1, specks: [] };
    const arms = 2 + (rnd() < 0.4 ? 1 : 0), twist = 2.6 + rnd() * 1.4;
    const tint = (a) => (rnd() < 0.35 ? `rgba(240,243,255,${a})` : rnd() < 0.15 ? `rgba(255,226,190,${a})` : hexA(p.color, a));
    const add = (a, d, alpha, size) => g.specks.push({ a, d, size, fill: tint(alpha) });
    // bulge: a bright, dense, slightly warm core
    for (let i = 0; i < 170; i++) {
      const d = Math.abs(gauss(rnd)) * 0.17;
      add(rnd() * Math.PI * 2, d, 0.5 + rnd() * 0.5, rnd() < 0.2 ? 1.6 : 1.1);
    }
    // arms: wide and fluffy, thinning toward the rim
    for (let i = 0; i < 720; i++) {
      const d = 0.08 + Math.pow(rnd(), 0.8) * 0.95;
      const arm = i % arms;
      const spread = gauss(rnd) * (0.18 + 0.38 * (1 - d));
      add((arm / arms) * Math.PI * 2 + d * twist + spread, d + gauss(rnd) * 0.04,
        (0.3 + rnd() * 0.6) * (1 - d * 0.45), rnd() < 0.1 ? 2 : rnd() < 0.45 ? 1.4 : 0.9);
    }
    // disc haze between the arms
    for (let i = 0; i < 260; i++) {
      add(rnd() * Math.PI * 2, Math.sqrt(rnd()) * 1.05, 0.12 + rnd() * 0.25, rnd() < 0.3 ? 1.2 : 0.8);
    }
    // outer halo: sparse, getting sparser and fainter with distance (out to ~2.4x the disc)
    for (let i = 0; i < 320; i++) {
      const d = 1 + -Math.log(1 - rnd() * 0.995) * 0.38;
      add(rnd() * Math.PI * 2, d, Math.max(0.05, 0.38 - (d - 1) * 0.24) * (0.5 + rnd() * 0.5), rnd() < 0.15 ? 1.4 : 0.9);
    }
    galaxies.set(cacheKey, g);
    return g;
  }

  // Soft elliptical glow lying in a galaxy's (tilted, flattened) plane.
  function discGlow(x, y, R, g, color, a) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(g.tilt);
    ctx.scale(1, g.flat);
    halo(0, 0, R, color, a);
    ctx.restore();
  }

  // ---------- Project: the project is a sun; each agent is a planet on its own orbit ----------
  let orbitClock = 0, lastT = 0;
  function drawProject(t, k) {
    const p = view.project;
    if (!p) return;
    // orbits pause while you're pointing at something, so planets are easy to click
    const dt = Math.min(0.1, Math.max(0, t - lastT));
    lastT = t;
    if (!hover) orbitClock += dt;

    const cx = w / 2, cy = h / 2;
    const ss = p.sessions;
    // Leave room for the details panel and the two-line session captions.
    const available = Math.max(0, w - inset);
    const flat = clamp(h / Math.max(available, 1) * 0.7, 0.6, 1.1);
    const first = clamp(Math.min(available, h) * 0.2, 115, 175);
    const last = clamp(Math.min(available / 2 - 56, h * 0.42 / flat), first + 24, 520);
    const gap = ss.length > 1 ? Math.min(78, (last - first) / (ss.length - 1)) : 0;

    const looks = planetLooks(ss);
    const planets = ss.map((s, i) => {
      const rr = p.sun && ss.length > 9 ? first + Math.floor(i / 8) * 110 : first + i * gap;
      // Keep angular speed independent of the panel width so opening it cannot jump the orbit.
      // In a crowded view, keep angular separation as the orbits turn.
      const dense = ss.length > 6 && !p.sun;
      const speed = p.sun && ss.length > 6 ? 0.035 : dense ? 0.065 : 0.9 / Math.pow((145 + i * 58) / 60, 1.5);
      const a = i * (p.sun && ss.length > 9 ? Math.PI / 4 : dense ? 2 * Math.PI / ss.length : 2.39996) - Math.PI / 2 + orbitClock * speed;
      return { s, i, rr, a, speed, look: looks.get(s.key), x: cx + Math.cos(a) * rr, y: cy + Math.sin(a) * rr * flat };
    });

    // orbit paths (a working agent's orbit is a little brighter)
    for (const pl of planets) {
      ctx.save();
      ctx.globalAlpha *= focusOf('session', pl.s, p);
      ctx.beginPath();
      ctx.ellipse(cx, cy, pl.rr, pl.rr * flat, 0, 0, Math.PI * 2);
      ctx.strokeStyle = pl.s.appState === 'working' ? hexA(STATE_COLORS.working, 0.16) : 'rgba(170,180,220,0.08)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();
    }

    // planets "behind" the sun (top half of their orbit) are drawn first, so the sun covers them
    const behind = planets.filter((pl) => pl.y < cy), front = planets.filter((pl) => pl.y >= cy);
    behind.forEach((pl) => drawPlanet(pl, p, t, cx, cy, flat));
    ctx.save();
    if (p.sun?.closedLead) ctx.globalAlpha *= hover?.data === p.sun ? 0.5 : 0.3; // there to come back to, but not running
    drawSun(p, cx, cy, t);
    ctx.restore();
    if (p.sun) {
      hits.push({ kind: 'session', data: p.sun, project: p, x: cx, y: cy, r: 34 });
      if (!p.sun.closedLead && (p.sun.manual || p.sun.appState !== 'idle')) ring(cx, cy, 39, p.sun.manual ? '#c4b5fd' : STATE_COLORS[p.sun.appState], 0.9, 2);
    } else extras.drawFlare(nowS, cx, cy, 34, p.color);
    front.forEach((pl) => drawPlanet(pl, p, t, cx, cy, flat));
    if (!reduceMotion && p.pulses?.length) {
      const positions = new Map(hits.map(hit => [hit.data.agentId, hit]));
      for (const pulse of p.pulses) {
        const f = (performance.now() - pulse.start) / 1300;
        const from = positions.get(pulse.from), to = positions.get(pulse.to);
        if (!from || !to || f < 0 || f >= 1) continue;
        node(from.x + (to.x - from.x) * f, from.y + (to.y - from.y) * f, 3, '#bae6fd', 1, 5, true);
      }
    }
    const wide = (name, size, line, small) => {
      ctx.font = `600 ${size}px ${FONT}`;
      const n = ctx.measureText(name ?? '').width;
      ctx.font = `500 ${small}px ${FONT}`;
      return Math.ceil(Math.max(n, ctx.measureText(line ?? '').width)) + 1;
    };
    for (const pl of planets) pl.wide = wide(pl.s.name, 12.5, pl.s.teamLine ?? sessionLine(pl.s), 11);
    const centreLine = p.sun?.teamLine ?? (p.sun ? sessionLine(p.sun) : attentionLine(p.sessions) || p.countLine);
    const bounds = {
      wide: wide(p.sun?.name ?? p.name, 15, centreLine, 12),
      cx, cy, left: cx - (available / 2 + cam.x) / k, right: cx + (available / 2 - cam.x) / k,
      top: cy - (cy + cam.y) / k, bottom: cy + (cy - cam.y) / k,
    };
    for (const { s, x, y, width } of placeCaptions(planets, hits, bounds, selectedKey, hover?.parent ?? hover?.data)) {
      ctx.save();
      ctx.globalAlpha *= focusOf('session', s, p);
      label(s.name, x, y - 3, 12.5, '#dfe3ec', 600, width);
      label(s.teamLine ?? sessionLine(s), x, y + 12, 11, '#adb7ce', 500, width);
      ctx.restore();
    }
    label(p.sun?.name ?? p.name, cx, cy + 34 + 26, 15, '#eef0f5', 600); // on top, so passing planets never hide it
    const amber = p.sun ? p.sun.appState === 'needs-you' : p.counts['needs-you'];
    label(centreLine, cx, cy + 34 + 44, 12, amber ? '#fbbf24' : '#7d8496', 500);
  }

  function drawSun(p, cx, cy, t) {
    const r = 34;
    const breathe = 1 + Math.sin(t * 0.8) * 0.03;
    halo(cx, cy, r * 4.2 * breathe, p.color, 0.16);
    halo(cx, cy, r * 2.1, mix(p.color, '#ffffff', 0.3), 0.35);
    const c = p.counts;
    if (p.sun ? p.sun.appState === 'needs-you' : c['needs-you']) ripple(cx, cy, r, STATE_COLORS['needs-you'], t, 1.3);
    const g = ctx.createRadialGradient(cx - r * 0.3, cy - r * 0.35, r * 0.1, cx, cy, r);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.35, mix(p.color, '#ffffff', 0.6));
    g.addColorStop(1, p.color);
    ctx.save();
    ctx.shadowColor = p.color;
    ctx.shadowBlur = 30;
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function drawPlanet({ s, rr, a, speed, x, y, look }, p, t, cx, cy, flat) {
    ctx.save();
    ctx.globalAlpha *= focusOf('session', s, p);
    const col = STATE_COLORS[s.appState]; // state shows as a ring/glow; the planet keeps its own colour
    const body = look.color;
    const r = 14;
    const quiet = s.appState === 'done' || s.appState === 'stopped';

    // working: a short glowing trail behind it along its orbit
    if (s.appState === 'working' && !reduceMotion) {
      for (let k = 1; k <= 14; k++) {
        const ta = a - (k * 0.035 * Math.sign(speed));
        const tx = cx + Math.cos(ta) * rr, ty = cy + Math.sin(ta) * rr * flat;
        ctx.fillStyle = hexA(body, 0.35 * (1 - k / 15));
        ctx.beginPath();
        ctx.arc(tx, ty, r * 0.45 * (1 - k / 18), 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // helpers (subagents) are moons
    const subs = s.subagents ?? [];
    subs.forEach((sub, k) => {
      const sa = (k / subs.length) * Math.PI * 2 + t * (sub.finished ? 0.12 : 0.6);
      const radius = Math.max(r + 20, subs.length * 3.5);
      const sx = x + Math.cos(sa) * radius, sy = y + Math.sin(sa) * radius * 0.75;
      const hc = sub.manual ? '#c4b5fd' : sub.agentId ? STATE_COLORS[sub.appState] : sub.finished ? '#9ca3af' : STATE_COLORS.working;
      node(sx, sy, 4.5, hc, sub.finished ? 0.45 : 1, sub.finished ? 0 : 8, true);
      if (hover?.data === sub) ring(sx, sy, 8, '#ffffff', 0.7, 1.5);
      hits.push({ x: sx, y: sy, r: 7, kind: 'subagent', data: sub, parent: s, project: p });
    });

    const live = s.appState === 'working' || s.appState === 'needs-you' || s.appState === 'failed';
    if (s.appState === 'working') ripple(x, y, r + 3, col, t, 1);
    if (s.appState === 'needs-you') ripple(x, y, r + 3, col, t, 1.3);
    halo(x, y, r * 2.6, body, quiet ? 0.05 : 0.14);
    if (live) halo(x, y, r * 2.2, col, 0.16);
    const alpha = quiet ? (STATE_ALPHA[s.appState] ?? 1) * 0.75 : 1;
    if (look.rings) planetRing(x, y, r, body, alpha, look.ringTilt, false);
    planetBody(x, y, r, body, alpha, cx, cy, look);
    if (look.rings) planetRing(x, y, r, body, alpha, look.ringTilt, true);
    if (live) ring(x, y, r + 4, col, 0.95, 2.2); // the state ring: amber = needs you, green = working
    if (s.manual) ring(x, y, r + 6, '#c4b5fd', 1, 2);
    if (s.key === selectedKey) ring(x, y, r + 8, '#ffffff', 0.9, 2);
    else if (hover?.data === s) ring(x, y, r + 8, '#ffffff', 0.5, 1.5);
    hits.push({ x, y, r: r + 2, kind: 'session', data: s, project: p });

    if (s.changedFiles > 0) badge(`+${s.changedFiles}`, x + r * 0.8, y - r * 0.9);
    ctx.restore();
  }

  // Each agent's planet: its own colour (never amber/green/red, which mean states), a few surface
  // bands, and sometimes rings. Picked from its session key so it stays the same, and kept
  // different from the other planets in the same project where possible.
  const PLANET_COLORS = ['#60a5fa', '#a78bfa', '#f472b6', '#38bdf8', '#e879f9', '#818cf8', '#fda4af', '#a5f3fc', '#c4b5fd', '#f0abfc'];
  function planetLooks(sessions) {
    const used = new Set(), out = new Map();
    for (const s of sessions) {
      let hsh = 2166136261;
      for (const ch of String(s.key)) hsh = Math.imul(hsh ^ ch.charCodeAt(0), 16777619) >>> 0;
      let ci = hsh % PLANET_COLORS.length;
      for (let n = 0; n < PLANET_COLORS.length && used.has(ci); n++) ci = (ci + 1) % PLANET_COLORS.length;
      used.add(ci);
      const b = (hsh >>> 8) & 255;
      out.set(s.key, {
        color: PLANET_COLORS[ci],
        bands: [((b % 7) - 3) / 10, (((b >> 3) % 7) - 3) / 10 + 0.35],
        rings: ((hsh >>> 16) & 3) === 0, // about 1 in 4
        ringTilt: -0.35 + ((hsh >>> 20) % 7) / 10,
      });
    }
    return out;
  }

  // Saturn-style ring: drawn in two halves so the planet sits inside it.
  function planetRing(x, y, r, color, alpha, tilt, front) {
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.translate(x, y);
    ctx.rotate(tilt);
    ctx.beginPath();
    ctx.ellipse(0, 0, r * 1.9, r * 0.55, 0, front ? 0 : Math.PI, front ? Math.PI : Math.PI * 2);
    ctx.strokeStyle = hexA(mix(color, '#ffffff', 0.4), 0.7);
    ctx.lineWidth = 2.4;
    ctx.stroke();
    ctx.restore();
  }

  // A shaded sphere lit from the sun's side, with a soft dark side and a couple of bands.
  function planetBody(x, y, r, color, alpha, sunX, sunY, look) {
    const ang = Math.atan2(sunY - y, sunX - x);
    const lx = x + Math.cos(ang) * r * 0.45, ly = y + Math.sin(ang) * r * 0.45;
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.clip();
    const g = ctx.createRadialGradient(lx, ly, r * 0.1, x, y, r * 1.15);
    g.addColorStop(0, mix(color, '#ffffff', 0.55));
    g.addColorStop(0.55, color);
    g.addColorStop(1, mix(color, '#05060a', 0.7));
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
    for (const [k, band] of (look?.bands ?? [0]).entries()) {
      ctx.fillStyle = k ? 'rgba(0,0,0,0.12)' : 'rgba(255,255,255,0.1)';
      ctx.fillRect(x - r, y + band * r, r * 2, r * 0.2);
    }
    ctx.restore();
  }

  // Four-point twinkle around a bright star.
  function sparkle(x, y, len, color, a) {
    ctx.save();
    ctx.strokeStyle = hexA(color, a * 0.6);
    ctx.lineWidth = 1;
    line(x - len, y, x + len, y);
    line(x, y - len, x, y + len);
    ctx.restore();
  }

  // ---------- primitives ----------
  function node(x, y, r, color, alpha, glow, shaded = false) {
    ctx.save();
    ctx.globalAlpha *= alpha;
    if (glow) {
      ctx.shadowColor = color;
      ctx.shadowBlur = glow;
    }
    if (shaded) {
      const g = ctx.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.1, x, y, r);
      g.addColorStop(0, mix(color, '#ffffff', 0.4));
      g.addColorStop(1, color);
      ctx.fillStyle = g;
    } else {
      ctx.fillStyle = color;
    }
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  function halo(x, y, r, color, a) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, hexA(color, a));
    g.addColorStop(1, hexA(color, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  function ripple(x, y, r, color, t, speed) {
    for (const off of [0, 0.5]) {
      const ph = (t * 0.55 * speed + off) % 1;
      ring(x, y, r + 3 + ph * r * 1.1, color, 0.5 * (1 - ph), 1.5);
    }
  }
  function ring(x, y, r, color, a, lw) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.strokeStyle = hexA(color, a);
    ctx.lineWidth = lw;
    ctx.stroke();
  }
  function line(x1, y1, x2, y2) {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }
  // Small green pill, e.g. "+3" changed files on a finished agent.
  function badge(text, x, y) {
    ctx.font = `700 10.5px ${FONT}`;
    const w = ctx.measureText(text).width + 10, hgt = 16;
    ctx.fillStyle = '#4ade80';
    ctx.beginPath();
    ctx.roundRect(x - 2, y - hgt / 2, w, hgt, 8);
    ctx.fill();
    ctx.fillStyle = '#052e16';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x + 3, y + 0.5);
  }

  function label(text, x, y, size, color, weight, width = 200) {
    if (!text) return;
    ctx.font = `${weight} ${size}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    let s = text;
    while (s.length > 3 && ctx.measureText(s).width > width) s = s.slice(0, -2);
    if (s !== text) s = s.slice(0, -1) + '…';
    // dark outline keeps labels readable over links
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(10,11,15,0.85)';
    ctx.strokeText(s, x, y);
    ctx.fillStyle = color;
    ctx.fillText(s, x, y);
  }

  return {
    setView(v) {
      const changed = v.mode !== view.mode || v.project?.id !== view.project?.id;
      view = v;
      if (changed) {
        resetCamera();
        enterAt = performance.now();
        hover = null;
      }
    },
    resetCamera,
    setSelected(key) {
      selectedKey = key;
    },
    // Space covered by the floating panel; the scene glides left to stay visible.
    setRightInset(px) {
      insetTarget = px;
    },
  };
}

// Normal-ish random number (mean 0, sd ~1) from a uniform generator.
function gauss(rnd) {
  return (rnd() + rnd() + rnd() + rnd() - 2) * 1.22;
}
// A dense sky in three layers: lots of faint dust, a scattering of clear stars, and a few bright
// ones with a glow and cross spikes. Mostly blue-white, some warm, the odd orange one.
function makeStars() {
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const tint = () => {
    const r = rnd();
    return r < 0.58 ? '210,220,255' : r < 0.8 ? '255,226,190' : r < 0.92 ? '160,195,255' : '255,176,120';
  };
  const base = () => ({ x: rnd(), y: rnd(), rgb: tint(), tw: 0.5 + rnd(), p: rnd() * 6 });
  const dust = Array.from({ length: 2600 }, () => ({ ...base(), z: rnd() * 0.4, a: 0.2 + Math.pow(rnd(), 1.6) * 0.45, size: 1, v: 0.3 + rnd() * 0.6 }));
  const mid = Array.from({ length: 760 }, () => ({
    ...base(), z: rnd(), a: 0.45 + Math.pow(rnd(), 1.5) * 0.55, size: rnd() < 0.16 ? 2 : rnd() < 0.4 ? 1.5 : 1, v: 0.5 + rnd() * 1.5,
  }));
  const bright = Array.from({ length: 10 }, () => {
    const size = 1.4 + Math.pow(rnd(), 2) * 1.8;
    return { ...base(), z: 0.6 + rnd() * 0.4, a: 0.5 + rnd() * 0.28, size, spike: size * (1.6 + rnd() * 2.2), v: 0.8 + rnd() * 1.2, bright: true };
  });
  return [...dust, ...mid, ...bright];
}
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const easeOut = (x) => 1 - Math.pow(1 - x, 3);
function hexA(hex, a) {
  const n = parseInt(hex.slice(1, 7), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
function mix(a, b, f) {
  const x = parseInt(a.slice(1, 7), 16), y = parseInt(b.slice(1, 7), 16);
  const ch = (s) => Math.round(((x >> s) & 255) * (1 - f) + ((y >> s) & 255) * f);
  return '#' + [ch(16), ch(8), ch(0)].map((v) => v.toString(16).padStart(2, '0')).join('');
}
