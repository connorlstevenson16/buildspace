// Little bits of fun drawn around the graph (all in screen space, all off with "reduce motion"):
// shooting stars, a passing rocket, satellites, a spacewalking astronaut, a solar flare when you click a sun 5 times,
// and now and then Claude Code and Codex drifting past, playfully bopping each other in zero gravity.
// Original drawings only: no real logos.

const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export function createExtras(ctx) {
  let shooting = [];
  let nextShoot = rand(3, 8);
  let rocket = null;
  let nextRocket = 20; // first one soon, so you get to see it
  let drifters = []; // satellites and astronauts crossing the sky, edge to edge, in any direction
  let nextSatellite = 6;
  let nextAstronaut = 14;
  let flare = null;
  let brawl = null;
  let mirrored = false; // while drawing a flipped fighter, so its face text isn't backwards
  const FIGHT_SIZE = 0.6; // Claude Code vs Codex scuffle, relative to the fighters' base size
  let nextBrawl = 45; // first one within a minute, then every few minutes

  // ---------- behind the graph: sky events ----------
  function drawSky(s, w, h) {
    if (s >= nextShoot) {
      const fromLeft = Math.random() < 0.5;
      const ang = rand(0.3, 0.6) * (fromLeft ? 1 : -1) + (fromLeft ? 0 : Math.PI);
      shooting.push({ x: rand(0.1, 0.9) * w, y: rand(0.02, 0.45) * h, ang, born: s, life: rand(0.7, 1.1), speed: rand(700, 1000) });
      nextShoot = s + rand(4, 10);
    }
    shooting = shooting.filter((m) => s - m.born < m.life);
    for (const m of shooting) {
      const age = s - m.born, f = age / m.life;
      const hx = m.x + Math.cos(m.ang) * m.speed * age, hy = m.y + Math.sin(m.ang) * m.speed * age;
      const len = 140 * Math.sin(Math.PI * Math.min(1, f * 1.2));
      const tx = hx - Math.cos(m.ang) * len, ty = hy - Math.sin(m.ang) * len;
      const g = ctx.createLinearGradient(tx, ty, hx, hy);
      g.addColorStop(0, 'rgba(255,255,255,0)');
      g.addColorStop(1, `rgba(235,240,255,${0.85 * (1 - f)})`);
      ctx.strokeStyle = g;
      ctx.lineWidth = 1.6;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(hx, hy);
      ctx.stroke();
      ctx.fillStyle = `rgba(255,255,255,${0.9 * (1 - f)})`;
      ctx.beginPath();
      ctx.arc(hx, hy, 1.6, 0, Math.PI * 2);
      ctx.fill();
    }

    // Satellites (up to three at once) and now and then an astronaut on a spacewalk.
    if (s >= nextSatellite) {
      if (drifters.filter((d) => d.kind === 'satellite').length < 3) {
        drifters.push({ kind: 'satellite', born: s, dur: rand(26, 44), ...crossing(w, h, 40), rot: rand(0, 6.3), turn: rand(-0.12, 0.12), size: rand(0.75, 1.15), look: Math.floor(rand(0, 3)) });
      }
      nextSatellite = s + rand(12, 26);
    }
    if (s >= nextAstronaut) {
      if (!drifters.some((d) => d.kind === 'astronaut')) {
        drifters.push({ kind: 'astronaut', born: s, dur: rand(30, 42), ...crossing(w, h, 40), rot: rand(-0.5, 0.5), turn: rand(-0.16, 0.16), size: rand(0.85, 1.05) });
      }
      nextAstronaut = s + rand(45, 80);
    }
    drifters = drifters.filter((d) => s - d.born < d.dur);
    for (const d of drifters) {
      const f = (s - d.born) / d.dur, age = s - d.born;
      ctx.save();
      ctx.translate(d.x0 + (d.x1 - d.x0) * f, d.y0 + (d.y1 - d.y0) * f + Math.sin(age * 0.5 + d.rot) * 6);
      ctx.rotate(d.rot + d.turn * age);
      ctx.scale(d.size, d.size);
      if (d.kind === 'satellite') drawSatellite(s, d.look);
      else drawAstronaut(age);
      ctx.restore();
    }

    if (!rocket && s >= nextRocket) {
      const ltr = Math.random() < 0.5;
      rocket = { born: s, dur: rand(8, 11), ltr, y: rand(0.2, 0.75) * h, puffs: [], lastPuff: 0 };
    }
    if (rocket) drawRocket(s, w);

    if (!brawl && !rocket && s >= nextBrawl) {
      const ltr = Math.random() < 0.5;
      brawl = { born: s, dur: rand(15, 19), ltr, y0: rand(0.25, 0.7) * h, y1: rand(0.25, 0.7) * h, bigHit: rand(0.4, 0.6) };
    }
    if (brawl) drawBrawl(s, w);
  }

  // A path from just outside one edge of the sky to just outside a different edge.
  function crossing(w, h, m) {
    const edge = (side) => [
      { x: -m, y: rand(0.1, 0.9) * h }, { x: w + m, y: rand(0.1, 0.9) * h },
      { x: rand(0.1, 0.9) * w, y: -m }, { x: rand(0.1, 0.9) * w, y: h + m },
    ][side];
    const from = Math.floor(rand(0, 4));
    const to = (from + 1 + Math.floor(rand(0, 3))) % 4;
    const a = edge(from), b = edge(to);
    return { x0: a.x, y0: a.y, x1: b.x, y1: b.y };
  }

  // A small made-up satellite: a body, two solar panels, a dish, and a blinking light.
  function drawSatellite(s, look) {
    const body = ['#cbd5e1', '#e7d3a1', '#d1d5db'][look];
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(-19, 0);
    ctx.lineTo(19, 0);
    ctx.stroke();
    for (const side of [-1, 1]) {
      ctx.fillStyle = '#2f5fb3';
      ctx.fillRect(side > 0 ? 7 : -19, -4.5, 12, 9);
      ctx.strokeStyle = 'rgba(190,215,255,0.55)';
      ctx.lineWidth = 0.6;
      ctx.beginPath();
      for (const k of [4, 8]) {
        const px = (side > 0 ? 7 : -19) + k;
        ctx.moveTo(px, -4.5);
        ctx.lineTo(px, 4.5);
      }
      ctx.moveTo(side > 0 ? 7 : -19, 0);
      ctx.lineTo(side > 0 ? 19 : -7, 0);
      ctx.stroke();
    }
    ctx.fillStyle = body;
    ctx.fillRect(-5, -5, 10, 10);
    ctx.fillStyle = 'rgba(0,0,0,0.18)';
    ctx.fillRect(-5, 1, 10, 4);
    // dish on a short stalk
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(0, -5);
    ctx.lineTo(0, -8);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, -12, 4.5, 0.15 * Math.PI, 0.85 * Math.PI);
    ctx.stroke();
    if (Math.sin(s * 5 + look) > 0.6) {
      ctx.fillStyle = 'rgba(255,90,90,0.95)';
      ctx.beginPath();
      ctx.arc(0, 6.5, 1.3, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // An astronaut on a spacewalk, drifting and slowly tumbling, giving a little wave.
  function drawAstronaut(age) {
    const swing = Math.sin(age * 1.3) * 0.35;
    const wave = Math.sin(age * 4) * 0.4 - 1.9;
    const limb = (x, y, ang, len, wid) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(ang);
      ctx.beginPath();
      ctx.roundRect(-wid / 2, 0, wid, len, wid / 2);
      ctx.fill();
      ctx.restore();
    };
    // backpack
    ctx.fillStyle = '#94a3b8';
    ctx.beginPath();
    ctx.roundRect(-8.5, -6, 17, 15, 3);
    ctx.fill();
    // legs and arms
    ctx.fillStyle = '#e5e9f0';
    limb(-3, 7, 0.25 + swing, 10, 5);
    limb(3, 7, -0.25 - swing * 0.7, 10, 5);
    limb(-6, -3, 0.9 - swing, 9, 4.5);
    limb(6, -3, wave, 9, 4.5);
    // body
    ctx.fillStyle = '#f1f5f9';
    ctx.beginPath();
    ctx.roundRect(-6.5, -5, 13, 14, 4);
    ctx.fill();
    ctx.fillStyle = '#ef4444';
    ctx.fillRect(-3, 0, 2.5, 2.5);
    ctx.fillStyle = '#60a5fa';
    ctx.fillRect(0.5, 0, 2.5, 2.5);
    // helmet + visor
    ctx.fillStyle = '#f8fafc';
    ctx.beginPath();
    ctx.arc(0, -11, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#1e293b';
    ctx.beginPath();
    ctx.ellipse(0.5, -11, 4.8, 4, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(147,197,253,0.75)';
    ctx.beginPath();
    ctx.ellipse(2, -12.5, 1.8, 1.1, -0.5, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawRocket(s, w) {
    const r = rocket;
    const f = (s - r.born) / r.dur;
    if (f >= 1.25) {
      rocket = null;
      nextRocket = s + rand(35, 70);
      return;
    }
    const dir = r.ltr ? 1 : -1;
    const x = r.ltr ? -60 + f * (w + 120) : w + 60 - f * (w + 120);
    const y = r.y + Math.sin(f * Math.PI * 2) * 18;
    const tilt = Math.cos(f * Math.PI * 2) * 0.12 * dir;
    if (f < 1 && s - r.lastPuff > 0.1) {
      r.puffs.push({ x: x - dir * 26, y: y + rand(-3, 3), born: s });
      r.lastPuff = s;
    }
    r.puffs = r.puffs.filter((p) => s - p.born < 1.6);
    for (const p of r.puffs) {
      const a = s - p.born;
      ctx.fillStyle = `rgba(200,205,220,${0.12 * (1 - a / 1.6)})`;
      ctx.beginPath();
      ctx.arc(p.x - dir * a * 10, p.y, 3 + a * 6, 0, Math.PI * 2);
      ctx.fill();
    }
    if (f >= 1) return;

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(tilt);
    ctx.scale(dir, 1);
    // flame
    const fl = 10 + Math.sin(s * 40) * 3 + Math.random() * 3;
    ctx.fillStyle = '#fb923c';
    ctx.beginPath();
    ctx.moveTo(-16, -5);
    ctx.lineTo(-16 - fl, 0);
    ctx.lineTo(-16, 5);
    ctx.fill();
    ctx.fillStyle = '#fde68a';
    ctx.beginPath();
    ctx.moveTo(-16, -2.5);
    ctx.lineTo(-16 - fl * 0.55, 0);
    ctx.lineTo(-16, 2.5);
    ctx.fill();
    // fins
    ctx.fillStyle = '#ef4444';
    ctx.beginPath();
    ctx.moveTo(-14, -6);
    ctx.lineTo(-20, -13);
    ctx.lineTo(-8, -6);
    ctx.moveTo(-14, 6);
    ctx.lineTo(-20, 13);
    ctx.lineTo(-8, 6);
    ctx.fill();
    // body
    ctx.fillStyle = '#f1f5f9';
    ctx.beginPath();
    ctx.ellipse(0, 0, 17, 7, 0, 0, Math.PI * 2);
    ctx.fill();
    // nose
    ctx.fillStyle = '#ef4444';
    ctx.beginPath();
    ctx.moveTo(12, -5.2);
    ctx.quadraticCurveTo(24, 0, 12, 5.2);
    ctx.fill();
    // window
    ctx.fillStyle = '#60a5fa';
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(3, 0, 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  // ---------- solar flare (5 quick clicks on a sun) ----------
  let clicks = [];
  function sunClicked(s) {
    clicks = clicks.filter((c) => s - c < 2).concat(s);
    if (clicks.length >= 5) {
      clicks = [];
      flare = { born: s, rays: Array.from({ length: 18 }, (_, i) => ({ a: (i / 18) * Math.PI * 2 + rand(-0.1, 0.1), len: rand(0.7, 1.3) })) };
    }
  }
  // Drawn in world space, centred on the sun.
  function drawFlare(s, x, y, r, color) {
    if (!flare) return;
    const f = (s - flare.born) / 1.6;
    if (f >= 1) {
      flare = null;
      return;
    }
    const e = 1 - Math.pow(1 - f, 3);
    const fade = 1 - f;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r * (2 + e * 5));
    g.addColorStop(0, `rgba(255,255,255,${0.7 * fade})`);
    g.addColorStop(0.3, hexA(color, 0.45 * fade));
    g.addColorStop(1, hexA(color, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r * (2 + e * 5), 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = `rgba(255,240,210,${0.8 * fade})`;
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    for (const ray of flare.rays) {
      const a0 = r * 1.1, a1 = r * (1.2 + e * 3.2 * ray.len);
      ctx.beginPath();
      ctx.moveTo(x + Math.cos(ray.a) * a0, y + Math.sin(ray.a) * a0);
      ctx.lineTo(x + Math.cos(ray.a) * a1, y + Math.sin(ray.a) * a1);
      ctx.stroke();
    }
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = `rgba(255,255,255,${0.6 * fade})`;
    ctx.beginPath();
    ctx.arc(x, y, r * (1.2 + e * 6), 0, Math.PI * 2);
    ctx.stroke();
  }

  // ---------- Claude Code vs Codex: a playful zero-gravity scuffle drifting across the sky ----------
  function drawBrawl(s, w) {
    const b = brawl;
    const f = (s - b.born) / b.dur;
    if (f >= 1) {
      brawl = null;
      nextBrawl = s + rand(75, 150);
      return;
    }
    const age = s - b.born;
    const dir = b.ltr ? 1 : -1;
    // the pair's centre drifts across the screen with a lazy wave
    const cx = b.ltr ? -120 + f * (w + 240) : w + 120 - f * (w + 240);
    const cy = b.y0 + (b.y1 - b.y0) * f + Math.sin(age * 0.9) * 22;

    // who's punching: alternate jabs every ~1.1 s, with a rest now and then
    const beat = age / 1.1;
    const n = Math.floor(beat), ph = beat - n;
    const attacker = n % 2 === 0 ? 'claude' : 'codex';
    const resting = n % 5 === 4 || f > 0.84;
    const punch = resting ? 0 : Math.sin(Math.min(1, ph / 0.5) * Math.PI);
    const landed = !resting && ph > 0.22 && ph < 0.55;

    // one big hit per fight sends the other spinning (and dizzy for a bit)
    const big = clamp((f - b.bigHit) / 0.08, 0, 1);
    const bigVictim = 'codex';
    const spin = big > 0 && big < 1 ? big * Math.PI * 2 : 0;
    const dizzy = f > b.bigHit && f < b.bigHit + 0.2;

    // glove bump + "gg" at the end
    const bump = f > 0.86 && f < 0.97 ? Math.sin(((f - 0.86) / 0.11) * Math.PI) : 0;

    // they circle each other a little, staying roughly side by side
    const orbit = Math.sin(age * 0.7) * 0.45;
    let gap = 40 - bump * 12;
    if (landed) gap += 6;
    if (big > 0 && big < 1) gap += Math.sin(big * Math.PI) * 40;
    const ox = Math.cos(orbit) * gap / 2, oy = Math.sin(orbit) * gap / 2;
    const left = { x: cx - ox, y: cy - oy }, right = { x: cx + ox, y: cy + oy };
    const claudePos = dir > 0 ? left : right, codexPos = dir > 0 ? right : left;
    const face = dir > 0 ? 1 : -1; // Claude faces Codex

    const hurtClaude = landed && attacker === 'codex';
    const hurtCodex = (landed && attacker === 'claude') || (big > 0 && big < 1);
    const wob = (o) => Math.sin(age * 1.6 + o) * 0.22;

    ctx.save();
    // whole scuffle drawn at FIGHT_SIZE around its centre (spacing, punches, stars shrink together)
    ctx.translate(cx, cy);
    ctx.scale(FIGHT_SIZE, FIGHT_SIZE);
    ctx.translate(-cx, -cy);
    ctx.globalAlpha *= clamp(Math.min(f, 1 - f) * 12, 0, 1);
    critter(claudePos, face, orbit + wob(0) + (hurtClaude ? -0.25 * face : 0), (attacker === 'claude' ? punch : 0) || bump, hurtClaude, false, drawClaude);
    critter(codexPos, -face, orbit + wob(2) + (hurtCodex ? 0.25 * face : 0) + (bigVictim === 'codex' ? spin : 0) * face,
      (attacker === 'codex' ? punch : 0) || bump, hurtCodex, dizzy, drawCodex);

    if (landed || (big > 0.1 && big < 0.6)) {
      const victim = attacker === 'claude' || big > 0 ? codexPos : claudePos;
      const hitter = victim === codexPos ? claudePos : codexPos;
      pow(hitter.x + (victim.x - hitter.x) * 0.6, hitter.y + (victim.y - hitter.y) * 0.6 - 22, s, (big > 0.1 && big < 0.6 ? 1.4 : 1) * 1.35); // text stays readable
    }
    if (bump > 0.5) {
      ctx.font = '800 19px "Segoe UI", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#fde68a';
      ctx.fillText('gg', cx, cy - 58);
    }
    ctx.restore();
  }

  // Draws one fighter centred at pos, facing +1 (right) or -1 (left), rotated, optionally dizzy.
  function critter(pos, facing, rot, punch, hurt, dizzy, draw) {
    ctx.save();
    ctx.translate(pos.x, pos.y);
    ctx.rotate(rot);
    const flipX = facing * (draw === drawCodex ? -1 : 1); // both are drawn facing their opponent
    ctx.scale(flipX * 0.95, 0.95);
    mirrored = flipX < 0;
    draw(0, 26, punch, hurt);
    mirrored = false;
    ctx.restore();
    if (dizzy) {
      const s = performance.now() / 1000;
      for (let i = 0; i < 3; i++) {
        const a = s * 4 + (i / 3) * Math.PI * 2;
        star(pos.x + Math.cos(a) * 16, pos.y - 34 + Math.sin(a) * 5);
      }
    }
  }

  function star(x, y) {
    ctx.fillStyle = '#fde047';
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2 - Math.PI / 2, r = i % 2 ? 1.6 : 4;
      ctx.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
    }
    ctx.closePath();
    ctx.fill();
  }

  // Claude Code's little orange pixel critter, with boxing gloves.
  function drawClaude(x, y, punch, hurt) {
    ctx.save();
    ctx.translate(x, y);
    if (hurt) ctx.rotate(-0.12);
    const body = '#d97757';
    ctx.fillStyle = body;
    ctx.fillRect(-18, -40, 36, 26); // body
    ctx.fillRect(-24, -32, 6, 8); // left nub
    for (const lx of [-15, -8, 4, 11]) ctx.fillRect(lx, -14, 4, 12); // legs
    ctx.fillStyle = '#1f2937';
    if (hurt) {
      ctx.fillRect(-9, -31, 5, 2);
      ctx.fillRect(4, -31, 5, 2);
    } else {
      ctx.fillRect(-9, -34, 4, 6);
      ctx.fillRect(5, -34, 4, 6);
    }
    // arm + glove reaching toward Codex
    ctx.fillStyle = body;
    ctx.fillRect(18, -32, 6 + punch * 16, 6);
    glove(28 + punch * 16, -29, '#ef4444');
    glove(-26, -24, '#ef4444');
    ctx.restore();
  }

  // A friendly made-up Codex robot (no real logo), with boxing gloves.
  function drawCodex(x, y, punch, hurt) {
    ctx.save();
    ctx.translate(x, y);
    if (hurt) ctx.rotate(0.12);
    ctx.fillStyle = '#e2e8f0';
    roundRect(-17, -44, 34, 30, 8);
    ctx.fill();
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, -44);
    ctx.lineTo(0, -52);
    ctx.stroke();
    ctx.fillStyle = '#818cf8';
    ctx.beginPath();
    ctx.arc(0, -54, 3, 0, Math.PI * 2);
    ctx.fill();
    // face screen with a little terminal-prompt grin
    ctx.fillStyle = '#1e293b';
    roundRect(-12, -39, 24, 17, 4);
    ctx.fill();
    ctx.fillStyle = '#a5b4fc';
    ctx.font = '700 10px Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.save();
    if (mirrored) ctx.scale(-1, 1);
    ctx.fillText(hurt ? 'x_x' : '>_', 0, -27);
    ctx.restore();
    ctx.fillStyle = '#cbd5e1';
    ctx.fillRect(-11, -14, 8, 12);
    ctx.fillRect(3, -14, 8, 12);
    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(-24 - punch * 16, -33, 7 + punch * 16, 6);
    glove(-28 - punch * 16, -30, '#3b82f6');
    glove(26, -25, '#3b82f6');
    ctx.restore();
  }

  function glove(x, y, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, 6.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.beginPath();
    ctx.arc(x - 2, y - 2, 2, 0, Math.PI * 2);
    ctx.fill();
  }

  function pow(x, y, s, size = 1) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(size, size);
    ctx.rotate(Math.sin(s * 30) * 0.1);
    ctx.fillStyle = '#fde047';
    ctx.beginPath();
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2, rr = i % 2 ? 9 : 17;
      ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
    }
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#b91c1c';
    ctx.font = '900 9px "Segoe UI", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('POW!', 0, 0.5);
    ctx.restore();
  }

  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
  }

  return { drawSky, drawFlare, sunClicked };
}

function hexA(hex, a) {
  const n = parseInt(hex.slice(1, 7), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
