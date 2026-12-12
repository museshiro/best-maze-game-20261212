"use strict";
/* =====================================================================
   LANTERN LABYRINTH — a glowing maze escape
   ---------------------------------------------------------------------
   Sections:
     1. Seeded PRNG + level configuration
     2. Maze generation (recursive backtracker)
     3. Game state + level setup (key, gate, gems, ghosts)
     4. Pathfinding (BFS) for click-to-move and ghost patrols
     5. Input (keyboard + mouse) and UI wiring
     6. Update loop (smooth movement, ghosts, timer, collisions)
     7. Rendering (stone maze, fog of war, lantern glow, particles)
     8. Minimap (explored cells ink in as you walk)
     9. Procedural WebAudio sound (no audio files)
    10. Screenshot staging (?shot=1|2|3) + boot
   Everything is offline: no network, no external assets.
   ===================================================================== */

/* ---------------- 1. Seeded PRNG + level configuration ---------------- */
const params = new URLSearchParams(location.search);
const SHOT = params.get("shot");                    // "1" | "2" | "3" | null
const BASE_SEED = (parseInt(params.get("seed") || "20261212", 10) >>> 0) || 20261212;

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lerp = (a, b, t) => a + (b - a) * t;
const fmtTime = (s) => {
  s = Math.max(0, Math.floor(s));
  return String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");
};

/* Level grows: bigger maze, more ghosts, more gems each descent. */
function levelConfig(level) {
  return {
    cols: 17 + (level - 1) * 2,
    rows: 13 + (level - 1) * 2,
    ghosts: Math.min(2 + level, 7),
    gems: 12 + level * 2,
    parSeconds: 75 + level * 35,
  };
}

/* ---------------- 2. Maze generation (recursive backtracker) ----------------
   Cells carry four walls [N,E,S,W]. The backtracker carves a perfect maze
   (exactly one path between any two cells), then we knock down a few extra
   walls to create loops so ghost-dodging has escape routes. */
const DIRS = [
  { dx: 0, dy: -1, wall: 0, opp: 2 },
  { dx: 1, dy: 0, wall: 1, opp: 3 },
  { dx: 0, dy: 1, wall: 2, opp: 0 },
  { dx: -1, dy: 0, wall: 3, opp: 1 },
];

function generateMaze(cols, rows, rng) {
  const cells = [];
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < cols; x++)
      cells.push({ x, y, walls: [true, true, true, true], visited: false });
  const at = (x, y) => (x < 0 || y < 0 || x >= cols || y >= rows) ? null : cells[y * cols + x];

  const stack = [at(0, rows - 1)];
  stack[0].visited = true;
  while (stack.length) {
    const cur = stack[stack.length - 1];
    const options = DIRS
      .map((d) => ({ d, next: at(cur.x + d.dx, cur.y + d.dy) }))
      .filter((o) => o.next && !o.next.visited);
    if (!options.length) { stack.pop(); continue; }
    const { d, next } = options[Math.floor(rng() * options.length)];
    cur.walls[d.wall] = false;
    next.walls[d.opp] = false;
    next.visited = true;
    stack.push(next);
  }
  /* Braid: remove ~7% of remaining internal walls to create loops. */
  for (const c of cells) {
    for (const d of [DIRS[1], DIRS[2]]) {
      const n = at(c.x + d.dx, c.y + d.dy);
      if (n && c.walls[d.wall] && rng() < 0.07) {
        c.walls[d.wall] = false;
        n.walls[d.opp] = false;
      }
    }
  }
  return { cols, rows, cells, at };
}

function neighbours(maze, cell) {
  const out = [];
  for (const d of DIRS) {
    if (cell.walls[d.wall]) continue;
    const n = maze.at(cell.x + d.dx, cell.y + d.dy);
    if (n) out.push(n);
  }
  return out;
}

/* ---------------- 4. Pathfinding (BFS) ---------------- */
function bfsPath(maze, from, to) {
  if (from === to) return [from];
  const prev = new Map([[from, null]]);
  const queue = [from];
  while (queue.length) {
    const cur = queue.shift();
    if (cur === to) break;
    for (const n of neighbours(maze, cur)) {
      if (!prev.has(n)) { prev.set(n, cur); queue.push(n); }
    }
  }
  if (!prev.has(to)) return null;
  const path = [];
  for (let c = to; c; c = prev.get(c)) path.unshift(c);
  return path;
}
function bfsDistances(maze, from) {
  const dist = new Map([[from, 0]]);
  const queue = [from];
  while (queue.length) {
    const cur = queue.shift();
    for (const n of neighbours(maze, cur)) {
      if (!dist.has(n)) { dist.set(n, dist.get(cur) + 1); queue.push(n); }
    }
  }
  return dist;
}

/* ---------------- 3. Game state + level setup ---------------- */
const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");
const mini = document.getElementById("minimap");
const mctx = mini.getContext("2d");
const $ = (id) => document.getElementById(id);

const G = {
  mode: "menu",            // menu | playing | paused | help | win | over
  helpReturn: "menu",
  level: 1,
  score: 0,
  maze: null,
  rng: null,
  player: null,            // {cx,cy cell, x,y float pos, tx,ty target cell, path[], face}
  ghosts: [],              // {x,y float, cx,cy, tx,ty, speed, hue, wobble}
  gems: new Map(),         // "x,y" -> {x,y,amber,taken,phase}
  keyCell: null, exitCell: null, startCell: null,
  hasKey: false, gateOpen: false,
  hearts: 3, steps: 0, time: 0, gemsGot: 0, gemsTotal: 0,
  explored: new Set(),     // "x,y" cells inked onto the minimap
  particles: [],
  keys: new Set(),
  invuln: 0, shake: 0, toastTimer: 0,
  muted: false, startedAt: 0,
};
const cellKey = (x, y) => x + "," + y;

function setupLevel(level, keepScore) {
  const cfg = levelConfig(level);
  G.level = level;
  if (!keepScore) G.score = 0;
  G.rng = mulberry32((BASE_SEED ^ (level * 0x9e3779b9)) >>> 0);
  G.maze = generateMaze(cfg.cols, cfg.rows, G.rng);
  const m = G.maze;
  G.startCell = m.at(0, m.rows - 1);          // bottom-left entrance
  G.exitCell = m.at(m.cols - 1, 0);           // top-right portal
  const distFromStart = bfsDistances(m, G.startCell);
  const distFromExit = bfsDistances(m, G.exitCell);

  /* Key: far from both start and exit, so the run must truly explore. */
  let best = null, bestScore = -1;
  for (const c of m.cells) {
    if (c === G.startCell || c === G.exitCell) continue;
    const s = Math.min(distFromStart.get(c) || 0, distFromExit.get(c) || 0)
      + G.rng() * 6;
    if (s > bestScore) { bestScore = s; best = c; }
  }
  G.keyCell = best;
  G.hasKey = false;
  G.gateOpen = false;

  /* Gems scattered on reachable cells away from the start. */
  G.gems = new Map();
  const shuffled = m.cells
    .filter((c) => c !== G.startCell && c !== G.exitCell && c !== G.keyCell
      && (distFromStart.get(c) || 0) > 3)
    .sort(() => G.rng() - 0.5);
  for (let i = 0; i < Math.min(cfg.gems, shuffled.length); i++) {
    const c = shuffled[i];
    G.gems.set(cellKey(c.x, c.y), {
      x: c.x, y: c.y, amber: G.rng() < 0.25, taken: false, phase: G.rng() * 6.28,
    });
  }
  G.gemsGot = 0;
  G.gemsTotal = G.gems.size;

  /* Ghosts spawn in the far half of the maze. */
  G.ghosts = [];
  const ghostSpots = m.cells
    .filter((c) => (distFromStart.get(c) || 0) > (cfg.cols + cfg.rows) * 0.55)
    .sort(() => G.rng() - 0.5);
  for (let i = 0; i < Math.min(cfg.ghosts, ghostSpots.length); i++) {
    const c = ghostSpots[i * 3 % ghostSpots.length];
    G.ghosts.push({
      cx: c.x, cy: c.y, x: c.x, y: c.y, tx: c.x, ty: c.y,
      speed: 1.55 + level * 0.14 + G.rng() * 0.35,
      wobble: G.rng() * 6.28, path: [],
    });
  }

  G.player = {
    cx: G.startCell.x, cy: G.startCell.y,
    x: G.startCell.x, y: G.startCell.y,
    tx: G.startCell.x, ty: G.startCell.y,
    path: [], face: 1, moving: false,
  };
  G.hearts = 3;
  G.steps = 0;
  G.time = 0;
  G.invuln = 0;
  G.shake = 0;
  G.particles = [];
  G.explored = new Set();
  revealAround(G.player.cx, G.player.cy, 2);
  updateHUD();
}

/* Fog of war: cells near the lantern become permanently charted. */
function revealAround(cx, cy, radius) {
  for (let y = cy - radius; y <= cy + radius; y++)
    for (let x = cx - radius; x <= cx + radius; x++) {
      if (!G.maze.at(x, y)) continue;
      if (Math.hypot(x - cx, y - cy) <= radius + 0.4) G.explored.add(cellKey(x, y));
    }
}

/* ---------------- 9. Procedural WebAudio sound ---------------- */
let audioCtx = null;
function ensureAudio() {
  if (audioCtx || SHOT) return;
  try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { /* silent */ }
}
function tone(freq, dur, type, vol, slideTo, delay) {
  if (!audioCtx || G.muted) return;
  const t0 = audioCtx.currentTime + (delay || 0);
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.type = type || "sine";
  osc.frequency.setValueAtTime(freq, t0);
  if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
  gain.gain.setValueAtTime(vol || 0.08, t0);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(gain).connect(audioCtx.destination);
  osc.start(t0); osc.stop(t0 + dur + 0.02);
}
const sfx = {
  step:  () => tone(190 + Math.random() * 60, 0.05, "triangle", 0.018),
  gem:   () => { tone(880, 0.12, "sine", 0.07); tone(1318, 0.16, "sine", 0.06, null, 0.06); },
  key:   () => [659, 880, 1174].forEach((f, i) => tone(f, 0.18, "triangle", 0.08, null, i * 0.09)),
  gate:  () => { tone(140, 0.5, "sawtooth", 0.05, 70); tone(523, 0.3, "triangle", 0.07, null, 0.25); },
  locked:() => tone(160, 0.16, "square", 0.045, 110),
  hurt:  () => tone(620, 0.35, "sawtooth", 0.07, 180),
  ghost: () => tone(980, 0.4, "sine", 0.03, 1400),
  win:   () => [523, 659, 784, 1046, 1318].forEach((f, i) => tone(f, 0.32, "triangle", 0.09, null, i * 0.13)),
  lose:  () => [392, 330, 262, 196].forEach((f, i) => tone(f, 0.4, "triangle", 0.08, null, i * 0.2)),
  click: () => tone(700, 0.06, "triangle", 0.05),
};

/* ---------------- 6. Update loop ---------------- */
const PLAYER_SPEED = 5.4; // cells per second — brisk but readable

function tryStepPlayer(dx, dy) {
  const p = G.player;
  if (p.moving) return;
  const cell = G.maze.at(p.cx, p.cy);
  const dir = DIRS.find((d) => d.dx === dx && d.dy === dy);
  if (!dir || cell.walls[dir.wall]) return;
  const nx = p.cx + dx, ny = p.cy + dy;
  /* The locked gate: portal cell refuses entry without the key. */
  if (nx === G.exitCell.x && ny === G.exitCell.y && !G.hasKey) {
    sfx.locked();
    toast("🔒 Locked! The gate needs the golden key.");
    G.shake = Math.max(G.shake, 0.18);
    return;
  }
  p.tx = nx; p.ty = ny; p.moving = true;
  if (dx !== 0) p.face = dx;
}

function arrivePlayer() {
  const p = G.player;
  p.cx = p.tx; p.cy = p.ty; p.x = p.cx; p.y = p.cy; p.moving = false;
  G.steps++;
  sfx.step();
  revealAround(p.cx, p.cy, 2);
  spawnParticles(p.x, p.y, 2, "rgba(242,184,75,", 0.35);

  const gem = G.gems.get(cellKey(p.cx, p.cy));
  if (gem && !gem.taken) {
    gem.taken = true;
    G.gemsGot++;
    const pts = gem.amber ? 150 : 50;
    G.score += pts;
    sfx.gem();
    toast((gem.amber ? "◆ Amber gem " : "◆ Gem ") + "+" + pts);
    spawnParticles(p.x, p.y, 16, gem.amber ? "rgba(255,190,80," : "rgba(63,224,197,", 1);
  }
  if (!G.hasKey && p.cx === G.keyCell.x && p.cy === G.keyCell.y) {
    G.hasKey = true;
    G.score += 200;
    sfx.key();
    toast("🗝 Golden key found! +200 — now open the gate.");
    spawnParticles(p.x, p.y, 26, "rgba(255,217,138,", 1.2);
  }
  if (p.cx === G.exitCell.x && p.cy === G.exitCell.y && G.hasKey) {
    if (!G.gateOpen) { G.gateOpen = true; sfx.gate(); }
    completeLevel();
  }
  updateHUD();
}

function completeLevel() {
  const cfg = levelConfig(G.level);
  const timeBonus = Math.max(0, Math.round((cfg.parSeconds * 1.6 - G.time) * 4));
  const heartBonus = G.hearts * 100;
  G.score += 500 + timeBonus + heartBonus;
  let stars = 1;
  if (G.time <= cfg.parSeconds * 1.15) stars++;
  if (G.hearts === 3 && G.time <= cfg.parSeconds * 1.5) stars++;
  stars = clamp(stars, 1, 3);
  G.mode = "win";
  sfx.win();
  spawnParticles(G.exitCell.x, G.exitCell.y, 60, "rgba(63,224,197,", 1.8);
  $("win-title").textContent = "Level " + G.level + " Complete!";
  $("win-stars").innerHTML = "★".repeat(stars)
    + '<span class="dim-star">' + "★".repeat(3 - stars) + "</span>";
  $("win-time").textContent = fmtTime(G.time);
  $("win-steps").textContent = G.steps;
  $("win-gems").textContent = G.gemsGot + "/" + G.gemsTotal;
  $("win-bonus").textContent = "+" + (timeBonus + heartBonus);
  $("win-score").textContent = G.score.toLocaleString("en-US");
  $("btn-next").textContent = "Descend to Level " + (G.level + 1) + " ▶";
  showOverlay("win");
  updateHUD();
}

function gameOver() {
  G.mode = "over";
  sfx.lose();
  $("over-summary").textContent =
    "The ghosts claimed your last heart on Level " + G.level +
    " after " + fmtTime(G.time) + " and " + G.steps + " steps. Score: " +
    G.score.toLocaleString("en-US") + ".";
  showOverlay("over");
}

function spawnParticles(cx, cy, n, colorPrefix, spread) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2;
    const v = (0.4 + Math.random() * 1.1) * spread;
    G.particles.push({
      x: cx, y: cy, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 0.5,
      life: 0.7 + Math.random() * 0.7, maxLife: 1.4, color: colorPrefix,
      size: 0.05 + Math.random() * 0.09,
    });
  }
}

let toastTimeout = null;
function toast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toastTimeout);
  if (!SHOT) toastTimeout = setTimeout(() => el.classList.add("hidden"), 2400);
}

function update(dt, now) {
  /* Particles always drift, even behind overlays. */
  for (const pt of G.particles) {
    pt.x += pt.vx * dt; pt.y += pt.vy * dt;
    pt.vy -= 0.6 * dt; pt.life -= dt;
  }
  G.particles = G.particles.filter((pt) => pt.life > 0);
  if (G.shake > 0) G.shake = Math.max(0, G.shake - dt);

  if (G.mode !== "playing" || SHOT) return; // shot staging stays frozen
  G.time += dt;
  if (G.invuln > 0) G.invuln -= dt;

  /* --- Player: held keys first, then click-path queue --- */
  const p = G.player;
  if (!p.moving) {
    let dx = 0, dy = 0;
    if (G.keys.has("left")) dx = -1;
    else if (G.keys.has("right")) dx = 1;
    else if (G.keys.has("up")) dy = -1;
    else if (G.keys.has("down")) dy = 1;
    if (dx || dy) { p.path = []; tryStepPlayer(dx, dy); }
    else if (p.path.length) {
      const next = p.path.shift();
      tryStepPlayer(next.x - p.cx, next.y - p.cy);
      if (!p.moving) p.path = []; // blocked (e.g. locked gate) — stop
    }
  }
  if (p.moving) {
    const step = PLAYER_SPEED * dt;
    const dx = p.tx - p.x, dy = p.ty - p.y;
    const dist = Math.hypot(dx, dy);
    if (dist <= step) arrivePlayer();
    else { p.x += (dx / dist) * step; p.y += (dy / dist) * step; }
  }

  /* --- Ghosts: patrol to random cells, drift toward player if close --- */
  for (const gh of G.ghosts) {
    gh.wobble += dt * 3;
    if (gh.cx === gh.tx && gh.cy === gh.ty) {
      const here = G.maze.at(gh.cx, gh.cy);
      const nearPlayer = Math.hypot(gh.x - p.x, gh.y - p.y) < 4.5;
      let target = null;
      if (nearPlayer && Math.random() < 0.55) {
        target = G.maze.at(p.cx, p.cy);           // haunt the lantern
      } else {
        const opts = neighbours(G.maze, here);
        target = opts[Math.floor(Math.random() * opts.length)];
        /* occasionally pick a far patrol destination for long drifts */
        if (Math.random() < 0.3) {
          const far = G.maze.cells[Math.floor(Math.random() * G.maze.cells.length)];
          const path = bfsPath(G.maze, here, far);
          if (path && path.length > 2) gh.path = path.slice(1);
        }
      }
      if (gh.path.length) { const n = gh.path.shift(); gh.tx = n.x; gh.ty = n.y; }
      else if (target) {
        const path = bfsPath(G.maze, here, target);
        if (path && path.length > 1) { gh.tx = path[1].x; gh.ty = path[1].y; }
      }
    }
    const dx = gh.tx - gh.x, dy = gh.ty - gh.y;
    const dist = Math.hypot(dx, dy);
    const step = gh.speed * dt;
    if (dist <= step) { gh.x = gh.tx; gh.y = gh.ty; gh.cx = gh.tx; gh.cy = gh.ty; }
    else { gh.x += (dx / dist) * step; gh.y += (dy / dist) * step; }

    /* --- Ghost touch: lose a heart + five seconds --- */
    if (G.invuln <= 0 && Math.hypot(gh.x - p.x, gh.y - p.y) < 0.52) {
      G.hearts--;
      G.time += 5;
      G.invuln = 2.2;
      G.shake = 0.45;
      sfx.hurt();
      spawnParticles(p.x, p.y, 22, "rgba(255,125,156,", 1.3);
      toast(G.hearts > 0
        ? "👻 A ghost touched you! −1 heart, +5s"
        : "👻 The last heart is gone…");
      updateHUD();
      if (G.hearts <= 0) { gameOver(); return; }
    }
  }
  if (Math.floor(now / 500) !== Math.floor((now - dt * 1000) / 500)) updateHUD();
}

/* ---------------- 5. Input + UI wiring ---------------- */
const KEYMAP = {
  ArrowLeft: "left", KeyA: "left", ArrowRight: "right", KeyD: "right",
  ArrowUp: "up", KeyW: "up", ArrowDown: "down", KeyS: "down",
};
window.addEventListener("keydown", (e) => {
  ensureAudio();
  if (KEYMAP[e.code]) {
    G.keys.add(KEYMAP[e.code]);
    if (G.mode === "playing") e.preventDefault();
    return;
  }
  if (e.code === "KeyP" || e.code === "Escape") togglePause();
  else if (e.code === "KeyH") toggleHelp();
  else if (e.code === "KeyR") restartLevel();
  else if (e.code === "KeyM") toggleMute();
  else if (e.code === "Enter") confirmPrimary();
});
window.addEventListener("keyup", (e) => { if (KEYMAP[e.code]) G.keys.delete(KEYMAP[e.code]); });

function confirmPrimary() {
  if (G.mode === "menu") startGame();
  else if (G.mode === "win") nextLevel();
  else if (G.mode === "over") restartLevel();
  else if (G.mode === "paused") togglePause();
  else if (G.mode === "help") toggleHelp();
}
function showOverlay(which) {
  for (const name of ["menu", "pause", "help", "win", "over"])
    $("overlay-" + name).classList.toggle("hidden", name !== which);
}
function startGame() {
  ensureAudio(); sfx.click();
  setupLevel(1, false);
  G.mode = "playing";
  showOverlay(null);
  toast("Find the golden key 🗝 — follow the minimap!");
  updateHUD();
}
function nextLevel() {
  ensureAudio(); sfx.click();
  setupLevel(G.level + 1, true);
  G.mode = "playing";
  showOverlay(null);
  toast("Level " + G.level + " — the labyrinth grows…");
  updateHUD();
}
function restartLevel() {
  if (G.mode === "menu") return;
  ensureAudio(); sfx.click();
  const keep = G.mode === "win" ? G.score : Math.max(0, G.score);
  setupLevel(G.level, true);
  G.score = G.mode === "over" ? 0 : keep;
  if (G.mode === "over") setupLevel(1, false);
  G.mode = "playing";
  showOverlay(null);
  updateHUD();
}
function togglePause() {
  if (G.mode === "playing") { G.mode = "paused"; showOverlay("pause"); }
  else if (G.mode === "paused") { G.mode = "playing"; showOverlay(null); }
}
function toggleHelp() {
  if (G.mode === "help") { G.mode = G.helpReturn; showOverlay(G.mode === "menu" ? "menu" : G.mode === "paused" ? "pause" : null); }
  else if (["menu", "playing", "paused"].includes(G.mode)) {
    G.helpReturn = G.mode; G.mode = "help"; showOverlay("help");
  }
}
function toggleMute() {
  G.muted = !G.muted;
  $("btn-menu-sound").textContent = "Sound: " + (G.muted ? "off" : "on") + " (M)";
  $("btn-sound").textContent = G.muted ? "✕ Muted" : "♪ Sound";
  if (!G.muted) { ensureAudio(); sfx.click(); }
}

/* Click a corridor: BFS pathfind and walk there. */
canvas.addEventListener("pointerdown", (e) => {
  ensureAudio();
  if (G.mode !== "playing") return;
  const rect = canvas.getBoundingClientRect();
  const px = (e.clientX - rect.left) * (canvas.width / rect.width);
  const py = (e.clientY - rect.top) * (canvas.height / rect.height);
  const geo = geometry();
  const cx = Math.floor((px - geo.ox) / geo.tile);
  const cy = Math.floor((py - geo.oy) / geo.tile);
  const target = G.maze.at(cx, cy);
  if (!target) return;
  const from = G.maze.at(G.player.tx, G.player.ty);
  const path = bfsPath(G.maze, from, target);
  if (path && path.length > 1) {
    G.player.path = path.slice(1);
    spawnParticles(cx, cy, 8, "rgba(63,224,197,", 0.7);
  }
});

$("btn-start").addEventListener("click", startGame);
$("btn-next").addEventListener("click", nextLevel);
$("btn-retry").addEventListener("click", restartLevel);
$("btn-win-replay").addEventListener("click", restartLevel);
$("btn-resume").addEventListener("click", togglePause);
$("btn-pause").addEventListener("click", () => { ensureAudio(); togglePause(); });
$("btn-pause-restart").addEventListener("click", restartLevel);
$("btn-restart").addEventListener("click", restartLevel);
$("btn-help").addEventListener("click", toggleHelp);
$("btn-menu-help").addEventListener("click", toggleHelp);
$("btn-pause-help").addEventListener("click", toggleHelp);
$("btn-help-close").addEventListener("click", toggleHelp);
$("btn-sound").addEventListener("click", toggleMute);
$("btn-menu-sound").addEventListener("click", toggleMute);
$("btn-over-menu").addEventListener("click", () => {
  setupLevel(1, false); G.mode = "menu"; showOverlay("menu"); updateHUD();
});

/* ---------------- HUD ---------------- */
function updateHUD() {
  $("hud-level").textContent = G.level;
  $("hud-time").textContent = fmtTime(G.time);
  $("hud-steps").textContent = G.steps;
  $("hud-score").textContent = G.score.toLocaleString("en-US");
  $("hud-gems").textContent = G.gemsGot + "/" + G.gemsTotal;
  $("hud-hearts").textContent = "♥".repeat(Math.max(0, G.hearts)) + "♡".repeat(Math.max(0, 3 - G.hearts));
  const keyEl = $("hud-key");
  keyEl.textContent = G.hasKey ? "🗝 carried" : "— missing —";
  keyEl.parentElement.classList.toggle("has-key", G.hasKey);
  const total = G.maze ? G.maze.cols * G.maze.rows : 1;
  const pct = Math.round((G.explored.size / total) * 100);
  $("map-pct").textContent = pct + "% charted";
  $("map-bar-fill").style.width = pct + "%";
  $("foot-seed").textContent = BASE_SEED + " · L" + G.level;
  const setObj = (id, state) => {
    const el = $(id);
    el.className = state;
    el.querySelector(".obj-box").textContent =
      state === "done" ? "✓" : id === "obj-key" ? "1" : id === "obj-gate" ? "2" : "3";
  };
  setObj("obj-key", G.hasKey ? "done" : "active");
  setObj("obj-gate", G.gateOpen ? "done" : G.hasKey ? "active" : "");
  setObj("obj-exit", G.mode === "win" ? "done" : G.gateOpen ? "active" : "");
  $("foot-status").textContent = G.mode === "win"
    ? "Portal crossed — deeper levels await."
    : G.hasKey ? "Key carried — open the golden gate at the portal."
    : "Find the key, then the portal.";
}

/* ---------------- 7. Rendering ---------------- */
function geometry() {
  const pad = 30;
  const tile = Math.min((canvas.width - pad * 2) / G.maze.cols,
                        (canvas.height - pad * 2) / G.maze.rows);
  return {
    tile,
    ox: (canvas.width - tile * G.maze.cols) / 2,
    oy: (canvas.height - tile * G.maze.rows) / 2,
  };
}
const cellCenter = (geo, x, y) => ({
  px: geo.ox + (x + 0.5) * geo.tile,
  py: geo.oy + (y + 0.5) * geo.tile,
});
/* Deterministic per-cell hash for stone texture variation. */
const hash2 = (x, y) => {
  let h = (x * 374761393 + y * 668265263) ^ BASE_SEED;
  h = (h ^ (h >> 13)) * 1274126177;
  return ((h ^ (h >> 16)) >>> 0) / 4294967295;
};

function draw(now) {
  const t = now / 1000;
  const geo = geometry();
  const { tile, ox, oy } = geo;
  const m = G.maze;
  ctx.save();
  if (G.shake > 0) {
    const s = G.shake * 14;
    ctx.translate((Math.random() - 0.5) * s, (Math.random() - 0.5) * s);
  }

  /* Backdrop: deep stone gradient + soft colour pools. */
  const bg = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
  bg.addColorStop(0, "#0d2b36"); bg.addColorStop(0.55, "#081a21"); bg.addColorStop(1, "#0a1f28");
  ctx.fillStyle = bg;
  ctx.fillRect(-20, -20, canvas.width + 40, canvas.height + 40);
  let pool = ctx.createRadialGradient(ox + tile * 3, oy + tile * 2, 10, ox + tile * 3, oy + tile * 2, tile * 7);
  pool.addColorStop(0, "rgba(63,224,197,0.10)"); pool.addColorStop(1, "rgba(63,224,197,0)");
  ctx.fillStyle = pool; ctx.fillRect(0, 0, canvas.width, canvas.height);

  /* Floor tiles: charted stone is warm and bright, uncharted stays cold. */
  for (const c of m.cells) {
    const x = ox + c.x * tile, y = oy + c.y * tile;
    const seen = G.explored.has(cellKey(c.x, c.y));
    const v = hash2(c.x, c.y);
    ctx.fillStyle = seen
      ? `rgb(${52 + v * 16},${112 + v * 18},${118 + v * 16})`
      : `rgb(${20 + v * 8},${48 + v * 10},${60 + v * 10})`;
    ctx.fillRect(x, y, tile + 1, tile + 1);
    if (seen) { /* worn flagstone cracks + speckles */
      ctx.fillStyle = "rgba(255,240,200,0.06)";
      ctx.fillRect(x + tile * (0.15 + v * 0.5), y + tile * 0.2, tile * 0.3, 2);
      ctx.fillStyle = "rgba(0,0,0,0.18)";
      ctx.beginPath();
      ctx.arc(x + tile * (0.25 + v * 0.5), y + tile * (0.6 + v * 0.25), tile * 0.045, 0, 6.29);
      ctx.fill();
    }
  }

  /* Start flag. */
  const sc = cellCenter(geo, G.startCell.x, G.startCell.y);
  ctx.strokeStyle = "#c9a45c"; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(sc.px - tile * 0.22, sc.py + tile * 0.3);
  ctx.lineTo(sc.px - tile * 0.22, sc.py - tile * 0.34); ctx.stroke();
  ctx.fillStyle = "#f2b84b";
  ctx.beginPath();
  ctx.moveTo(sc.px - tile * 0.22, sc.py - tile * 0.34);
  ctx.lineTo(sc.px + tile * 0.14, sc.py - tile * 0.24);
  ctx.lineTo(sc.px - tile * 0.22, sc.py - tile * 0.13);
  ctx.closePath(); ctx.fill();

  drawGems(geo, t);
  if (!G.hasKey) drawKey(geo, t);
  drawPortal(geo, t);

  /* Walls: three passes — shadow, stone body, top highlight. */
  const segments = [];
  for (const c of m.cells) {
    const x = ox + c.x * tile, y = oy + c.y * tile;
    if (c.walls[0]) segments.push([x, y, x + tile, y]);
    if (c.walls[3]) segments.push([x, y, x, y + tile]);
    if (c.x === m.cols - 1 && c.walls[1]) segments.push([x + tile, y, x + tile, y + tile]);
    if (c.y === m.rows - 1 && c.walls[2]) segments.push([x, y + tile, x + tile, y + tile]);
  }
  const wallPass = (width, style, dy) => {
    ctx.strokeStyle = style; ctx.lineWidth = width; ctx.lineCap = "round";
    ctx.beginPath();
    for (const [x1, y1, x2, y2] of segments) { ctx.moveTo(x1, y1 + dy); ctx.lineTo(x2, y2 + dy); }
    ctx.stroke();
  };
  wallPass(tile * 0.30, "rgba(2,10,14,0.85)", tile * 0.045);
  const stone = ctx.createLinearGradient(0, oy, 0, oy + tile * m.rows);
  stone.addColorStop(0, "#2e6b7a"); stone.addColorStop(0.5, "#1d4e5e"); stone.addColorStop(1, "#143c4a");
  wallPass(tile * 0.24, stone, 0);
  wallPass(tile * 0.07, "rgba(168,230,220,0.35)", -tile * 0.055);

  for (const gh of G.ghosts) drawGhost(geo, gh, t);
  drawPlayer(geo, t);

  /* Fog of war: darkness beyond the lantern, maze still faintly visible. */
  const pc = cellCenter(geo, G.player.x, G.player.y);
  const fogAlpha = G.mode === "menu" ? 0.30 : 0.56;
  const fog = ctx.createRadialGradient(pc.px, pc.py, tile * 1.3, pc.px, pc.py, tile * 5.2);
  fog.addColorStop(0, "rgba(3,10,14,0)");
  fog.addColorStop(0.55, `rgba(3,10,14,${fogAlpha * 0.45})`);
  fog.addColorStop(1, `rgba(3,10,14,${fogAlpha})`);
  ctx.fillStyle = fog;
  ctx.fillRect(-20, -20, canvas.width + 40, canvas.height + 40);

  /* Lantern glow (additive) + exit beacon pierce the fog. */
  ctx.globalCompositeOperation = "lighter";
  const flicker = 1 + Math.sin(t * 9) * 0.03 + Math.sin(t * 23) * 0.02;
  const glow = ctx.createRadialGradient(pc.px, pc.py, 4, pc.px, pc.py, tile * 3.1 * flicker);
  glow.addColorStop(0, "rgba(255,214,130,0.42)");
  glow.addColorStop(0.4, "rgba(242,184,75,0.16)");
  glow.addColorStop(1, "rgba(242,184,75,0)");
  ctx.fillStyle = glow;
  ctx.beginPath(); ctx.arc(pc.px, pc.py, tile * 3.1 * flicker, 0, 6.29); ctx.fill();

  const ec = cellCenter(geo, G.exitCell.x, G.exitCell.y);
  const beam = ctx.createLinearGradient(ec.px, ec.py - tile * 3.4, ec.px, ec.py);
  beam.addColorStop(0, "rgba(63,224,197,0)");
  beam.addColorStop(1, "rgba(63,224,197,0.30)");
  ctx.fillStyle = beam;
  ctx.beginPath();
  ctx.moveTo(ec.px - tile * 0.16, ec.py);
  ctx.lineTo(ec.px - tile * 0.42, ec.py - tile * 3.4);
  ctx.lineTo(ec.px + tile * 0.42, ec.py - tile * 3.4);
  ctx.lineTo(ec.px + tile * 0.16, ec.py);
  ctx.closePath(); ctx.fill();
  /* Key glint through the fog. */
  if (!G.hasKey) {
    const kc = cellCenter(geo, G.keyCell.x, G.keyCell.y);
    const pulse = 0.5 + 0.5 * Math.sin(t * 3.2);
    const kg = ctx.createRadialGradient(kc.px, kc.py, 2, kc.px, kc.py, tile * (0.7 + pulse * 0.5));
    kg.addColorStop(0, `rgba(255,217,138,${0.35 + pulse * 0.3})`);
    kg.addColorStop(1, "rgba(255,217,138,0)");
    ctx.fillStyle = kg;
    ctx.beginPath(); ctx.arc(kc.px, kc.py, tile * 1.2, 0, 6.29); ctx.fill();
  }
  ctx.globalCompositeOperation = "source-over";

  /* Charted corridors keep a teal wash above the fog, like inked map. */
  ctx.fillStyle = "rgba(63,224,197,0.08)";
  for (const c of m.cells)
    if (G.explored.has(cellKey(c.x, c.y)))
      ctx.fillRect(ox + c.x * tile, oy + c.y * tile, tile, tile);

  /* Portal + key redrawn above the fog: goals always read clearly. */
  drawPortal(geo, t);
  if (!G.hasKey) drawKey(geo, t);
  drawPlayer(geo, t);

  /* Labels + particles sit above the fog so goals always read clearly. */
  drawLabel(ec.px, ec.py + tile * 0.52, G.gateOpen ? "EXIT · OPEN" : "EXIT · LOCKED",
    G.gateOpen ? "#3fe0c5" : "#f2b84b");
  if (!G.hasKey) {
    const kc = cellCenter(geo, G.keyCell.x, G.keyCell.y);
    drawLabel(kc.px, kc.py + tile * 0.52, "KEY", "#ffd98a");
  }
  for (const pt of G.particles) {
    const c = cellCenter(geo, pt.x, pt.y);
    ctx.fillStyle = pt.color + clamp(pt.life / pt.maxLife, 0, 1) * 0.9 + ")";
    ctx.beginPath(); ctx.arc(c.px, c.py, Math.max(1.5, pt.size * tile), 0, 6.29); ctx.fill();
  }
  ctx.restore();
  drawMinimap(t);
}

function drawLabel(px, py, text, color) {
  ctx.font = "bold 12px Trebuchet MS, Verdana, sans-serif";
  const w = ctx.measureText(text).width + 14;
  ctx.fillStyle = "rgba(4,18,24,0.88)";
  ctx.strokeStyle = color; ctx.lineWidth = 1.4;
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(px - w / 2, py - 10, w, 20, 10);
  else ctx.rect(px - w / 2, py - 10, w, 20);
  ctx.fill(); ctx.stroke();
  ctx.fillStyle = color;
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillText(text, px, py + 0.5);
}

function drawGems(geo, t) {
  for (const gem of G.gems.values()) {
    if (gem.taken) continue;
    const { px, py } = cellCenter(geo, gem.x, gem.y);
    const bob = Math.sin(t * 2.6 + gem.phase) * geo.tile * 0.05;
    const r = geo.tile * (gem.amber ? 0.21 : 0.17);
    ctx.save();
    ctx.translate(px, py + bob);
    ctx.shadowColor = gem.amber ? "rgba(255,190,80,0.9)" : "rgba(63,224,197,0.9)";
    ctx.shadowBlur = 14;
    const grad = ctx.createLinearGradient(0, -r, 0, r);
    if (gem.amber) { grad.addColorStop(0, "#ffe9b0"); grad.addColorStop(0.55, "#f2b84b"); grad.addColorStop(1, "#a86a12"); }
    else { grad.addColorStop(0, "#c8fff4"); grad.addColorStop(0.55, "#3fe0c5"); grad.addColorStop(1, "#0f7a66"); }
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(0, -r); ctx.lineTo(r * 0.78, -r * 0.15); ctx.lineTo(0, r); ctx.lineTo(-r * 0.78, -r * 0.15);
    ctx.closePath(); ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = "rgba(255,255,255,0.75)"; ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.moveTo(-r * 0.78, -r * 0.15); ctx.lineTo(r * 0.78, -r * 0.15);
    ctx.moveTo(0, -r); ctx.lineTo(0, r); ctx.stroke();
    ctx.restore();
  }
}

function drawKey(geo, t) {
  const { px, py } = cellCenter(geo, G.keyCell.x, G.keyCell.y);
  const bob = Math.sin(t * 3) * geo.tile * 0.06;
  ctx.save();
  ctx.translate(px, py + bob);
  ctx.rotate(-0.6 + Math.sin(t * 1.8) * 0.14);
  ctx.shadowColor = "rgba(255,200,80,0.95)"; ctx.shadowBlur = 18;
  ctx.strokeStyle = "#f2b84b"; ctx.fillStyle = "#ffd98a"; ctx.lineWidth = geo.tile * 0.09;
  ctx.beginPath(); ctx.arc(-geo.tile * 0.17, 0, geo.tile * 0.16, 0, 6.29); ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-geo.tile * 0.03, 0); ctx.lineTo(geo.tile * 0.34, 0);
  ctx.moveTo(geo.tile * 0.22, 0); ctx.lineTo(geo.tile * 0.22, geo.tile * 0.15);
  ctx.moveTo(geo.tile * 0.34, 0); ctx.lineTo(geo.tile * 0.34, geo.tile * 0.19);
  ctx.stroke();
  ctx.restore();
}

function drawPortal(geo, t) {
  const { px, py } = cellCenter(geo, G.exitCell.x, G.exitCell.y);
  const r = geo.tile * 0.40;
  ctx.save();
  ctx.translate(px, py);
  /* Stone arch */
  ctx.strokeStyle = "#2e6b7a"; ctx.lineWidth = geo.tile * 0.13; ctx.lineCap = "round";
  ctx.beginPath(); ctx.arc(0, geo.tile * 0.06, r * 1.14, Math.PI, 0); ctx.stroke();
  /* Swirling portal */
  const core = ctx.createRadialGradient(0, 0, 2, 0, 0, r);
  core.addColorStop(0, "#eafffa"); core.addColorStop(0.45, "#3fe0c5"); core.addColorStop(1, "rgba(12,90,76,0.15)");
  ctx.shadowColor = "rgba(63,224,197,0.95)"; ctx.shadowBlur = 26;
  ctx.fillStyle = core;
  ctx.beginPath(); ctx.arc(0, 0, r, 0, 6.29); ctx.fill();
  ctx.shadowBlur = 0;
  for (let i = 0; i < 3; i++) {
    ctx.strokeStyle = `rgba(234,255,250,${0.75 - i * 0.2})`;
    ctx.lineWidth = 3 - i * 0.6;
    ctx.beginPath();
    ctx.arc(0, 0, r * (0.78 - i * 0.22), t * (1.6 + i * 0.7) + i * 2.1, t * (1.6 + i * 0.7) + i * 2.1 + 3.6);
    ctx.stroke();
  }
  /* Golden gate bars while locked. */
  if (!G.gateOpen) {
    ctx.strokeStyle = "#f2b84b"; ctx.lineWidth = geo.tile * 0.075; ctx.lineCap = "round";
    ctx.shadowColor = "rgba(242,184,75,0.8)"; ctx.shadowBlur = 8;
    for (const fx of [-0.30, -0.10, 0.10, 0.30]) {
      ctx.beginPath();
      ctx.moveTo(geo.tile * fx, -geo.tile * 0.42);
      ctx.lineTo(geo.tile * fx, geo.tile * 0.42);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(-geo.tile * 0.42, 0); ctx.lineTo(geo.tile * 0.42, 0); ctx.stroke();
    /* Padlock */
    ctx.shadowBlur = 0;
    ctx.fillStyle = "#ffd98a";
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(-geo.tile * 0.13, -geo.tile * 0.05, geo.tile * 0.26, geo.tile * 0.24, 4);
    else ctx.rect(-geo.tile * 0.13, -geo.tile * 0.05, geo.tile * 0.26, geo.tile * 0.24);
    ctx.fill();
    ctx.strokeStyle = "#ffd98a"; ctx.lineWidth = geo.tile * 0.055;
    ctx.beginPath(); ctx.arc(0, -geo.tile * 0.05, geo.tile * 0.09, Math.PI, 0); ctx.stroke();
    ctx.fillStyle = "#6b430c";
    ctx.beginPath(); ctx.arc(0, geo.tile * 0.06, geo.tile * 0.035, 0, 6.29); ctx.fill();
  }
  ctx.restore();
}

function drawGhost(geo, gh, t) {
  const { px, py } = cellCenter(geo, gh.x, gh.y);
  const r = geo.tile * 0.30;
  const bob = Math.sin(gh.wobble) * geo.tile * 0.05;
  ctx.save();
  ctx.translate(px, py + bob);
  ctx.shadowColor = "rgba(160,220,255,0.85)"; ctx.shadowBlur = 18;
  const body = ctx.createLinearGradient(0, -r, 0, r * 1.25);
  body.addColorStop(0, "rgba(255,255,255,0.96)");
  body.addColorStop(0.6, "rgba(191,233,255,0.82)");
  body.addColorStop(1, "rgba(120,180,255,0.35)");
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.arc(0, -r * 0.18, r, Math.PI, 0);
  ctx.lineTo(r, r * 0.95);
  for (let i = 0; i < 4; i++) {           // wavy hem
    const x0 = r - (i * 2 * r) / 4, x1 = r - ((i + 1) * 2 * r) / 4;
    ctx.quadraticCurveTo((x0 + x1) / 2, r * (0.72 + 0.2 * Math.sin(t * 6 + i * 1.7 + gh.wobble)), x1, r * 0.95);
  }
  ctx.closePath(); ctx.fill();
  ctx.shadowBlur = 0;
  /* Eyes + wailing mouth, glancing toward the player. */
  const look = clamp((G.player.x - gh.x) * 0.12, -0.1, 0.1) * geo.tile;
  ctx.fillStyle = "#12303d";
  for (const fx of [-0.36, 0.36]) {
    ctx.beginPath();
    ctx.ellipse(geo.tile * fx * 0.62 + look, -r * 0.28, r * 0.13, r * 0.20, 0, 0, 6.29);
    ctx.fill();
  }
  ctx.beginPath();
  ctx.ellipse(look, r * 0.22, r * 0.16, r * (0.20 + 0.06 * Math.sin(t * 5 + gh.wobble)), 0, 0, 6.29);
  ctx.fill();
  ctx.fillStyle = "rgba(255,125,156,0.45)";
  for (const fx of [-0.58, 0.58]) {
    ctx.beginPath(); ctx.arc(r * fx, r * 0.08, r * 0.17, 0, 6.29); ctx.fill();
  }
  ctx.restore();
}

function drawPlayer(geo, t) {
  const p = G.player;
  const { px, py } = cellCenter(geo, p.x, p.y);
  const tile = geo.tile;
  const bob = p.moving ? Math.abs(Math.sin(t * 13)) * tile * 0.06 : Math.sin(t * 2.4) * tile * 0.02;
  ctx.save();
  ctx.translate(px, py - bob);
  ctx.scale(1.14, 1.14);
  if (G.invuln > 0 && Math.floor(t * 12) % 2 === 0) ctx.globalAlpha = 0.45;
  /* Ground shadow */
  ctx.fillStyle = "rgba(0,0,0,0.4)";
  ctx.beginPath(); ctx.ellipse(0, tile * 0.36 + bob, tile * 0.26, tile * 0.09, 0, 0, 6.29); ctx.fill();
  /* Cloak */
  const cloak = ctx.createLinearGradient(0, -tile * 0.4, 0, tile * 0.38);
  cloak.addColorStop(0, "#1d9e86"); cloak.addColorStop(1, "#0b4a3f");
  ctx.fillStyle = cloak;
  ctx.beginPath();
  ctx.moveTo(0, -tile * 0.42);
  ctx.quadraticCurveTo(tile * 0.34, -tile * 0.30, tile * 0.30, tile * 0.34);
  ctx.quadraticCurveTo(0, tile * 0.44, -tile * 0.30, tile * 0.34);
  ctx.quadraticCurveTo(-tile * 0.34, -tile * 0.30, 0, -tile * 0.42);
  ctx.fill();
  ctx.strokeStyle = "rgba(255,217,138,0.85)"; ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.moveTo(-tile * 0.30, tile * 0.34);
  ctx.quadraticCurveTo(0, tile * 0.44, tile * 0.30, tile * 0.34);
  ctx.stroke();
  /* Hood + face */
  ctx.fillStyle = "#0f6a58";
  ctx.beginPath(); ctx.arc(0, -tile * 0.26, tile * 0.21, 0, 6.29); ctx.fill();
  ctx.fillStyle = "#ffd9b0";
  ctx.beginPath(); ctx.arc(p.face * tile * 0.03, -tile * 0.23, tile * 0.145, 0, 6.29); ctx.fill();
  ctx.fillStyle = "#20303a";
  for (const fx of [-0.055, 0.085]) {
    ctx.beginPath(); ctx.arc(p.face * tile * 0.03 + tile * fx, -tile * 0.25, tile * 0.022, 0, 6.29); ctx.fill();
  }
  ctx.strokeStyle = "#b06a3a"; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(p.face * tile * 0.05, -tile * 0.18, tile * 0.05, 0.15, Math.PI - 0.6); ctx.stroke();
  /* Scarf */
  ctx.fillStyle = "#f2b84b";
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(-tile * 0.17, -tile * 0.10, tile * 0.34, tile * 0.10, tile * 0.05);
  else ctx.rect(-tile * 0.17, -tile * 0.10, tile * 0.34, tile * 0.10);
  ctx.fill();
  /* Lantern held out front, swinging gently. */
  const swing = Math.sin(t * (p.moving ? 9 : 2.2)) * tile * 0.05;
  const lx = p.face * tile * 0.38, ly = tile * 0.02 + swing;
  ctx.strokeStyle = "#ffd9b0"; ctx.lineWidth = tile * 0.075; ctx.lineCap = "round";
  ctx.beginPath(); ctx.moveTo(p.face * tile * 0.16, tile * 0.02); ctx.lineTo(lx, ly - tile * 0.10); ctx.stroke();
  ctx.shadowColor = "rgba(255,200,80,1)"; ctx.shadowBlur = 24;
  const lamp = ctx.createRadialGradient(lx, ly, 1, lx, ly, tile * 0.17);
  lamp.addColorStop(0, "#fff7dd"); lamp.addColorStop(0.55, "#ffd98a"); lamp.addColorStop(1, "#c97e16");
  ctx.fillStyle = lamp;
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(lx - tile * 0.11, ly - tile * 0.13, tile * 0.22, tile * 0.27, tile * 0.06);
  else ctx.rect(lx - tile * 0.11, ly - tile * 0.13, tile * 0.22, tile * 0.27);
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = "#6b430c"; ctx.lineWidth = 2.4;
  ctx.strokeRect(lx - tile * 0.11, ly - tile * 0.13, tile * 0.22, tile * 0.27);
  ctx.beginPath(); ctx.moveTo(lx - tile * 0.11, ly); ctx.lineTo(lx + tile * 0.11, ly); ctx.stroke();
  ctx.restore();
}

/* ---------------- 8. Minimap ---------------- */
function drawMinimap(t) {
  const m = G.maze;
  const pad = 8;
  const tile = Math.min((mini.width - pad * 2) / m.cols, (mini.height - pad * 2) / m.rows);
  const ox = (mini.width - tile * m.cols) / 2;
  const oy = (mini.height - tile * m.rows) / 2;
  mctx.fillStyle = "#051017";
  mctx.fillRect(0, 0, mini.width, mini.height);
  for (const c of m.cells) {
    const x = ox + c.x * tile, y = oy + c.y * tile;
    if (G.explored.has(cellKey(c.x, c.y))) {
      mctx.fillStyle = "#1d5a68";
      mctx.fillRect(x, y, tile, tile);
      mctx.strokeStyle = "rgba(168,230,220,0.75)";
      mctx.lineWidth = Math.max(1.2, tile * 0.16);
      mctx.beginPath();
      if (c.walls[0]) { mctx.moveTo(x, y); mctx.lineTo(x + tile, y); }
      if (c.walls[3]) { mctx.moveTo(x, y); mctx.lineTo(x, y + tile); }
      if (c.x === m.cols - 1 && c.walls[1]) { mctx.moveTo(x + tile, y); mctx.lineTo(x + tile, y + tile); }
      if (c.y === m.rows - 1 && c.walls[2]) { mctx.moveTo(x, y + tile); mctx.lineTo(x + tile, y + tile); }
      mctx.stroke();
    } else {
      mctx.fillStyle = "rgba(63,224,197,0.045)";
      mctx.fillRect(x + 0.5, y + 0.5, tile - 1, tile - 1);
    }
  }
  const dot = (cx, cy, r, color) => {
    mctx.fillStyle = color;
    mctx.beginPath();
    mctx.arc(ox + (cx + 0.5) * tile, oy + (cy + 0.5) * tile, r, 0, 6.29);
    mctx.fill();
  };
  for (const gem of G.gems.values())
    if (!gem.taken && G.explored.has(cellKey(gem.x, gem.y)))
      dot(gem.x, gem.y, tile * 0.16, gem.amber ? "#f2b84b" : "#3fe0c5");
  for (const gh of G.ghosts)
    if (G.explored.has(cellKey(Math.round(gh.x), Math.round(gh.y))))
      dot(gh.x, gh.y, tile * 0.24, "rgba(191,233,255,0.9)");
  if (!G.hasKey && G.explored.has(cellKey(G.keyCell.x, G.keyCell.y)))
    dot(G.keyCell.x, G.keyCell.y, tile * 0.30, "#ffd98a");
  /* Portal beacon always charts, pulsing. */
  const pulse = 1 + Math.sin(t * 4) * 0.25;
  dot(G.exitCell.x, G.exitCell.y, tile * 0.42 * pulse, "rgba(63,224,197,0.35)");
  dot(G.exitCell.x, G.exitCell.y, tile * 0.26, "#3fe0c5");
  /* Player: gold dot with halo. */
  dot(G.player.x, G.player.y, tile * 0.46, "rgba(242,184,75,0.35)");
  dot(G.player.x, G.player.y, tile * 0.27, "#ffd98a");
}

/* ---------------- 10. Screenshot staging + boot ----------------
   ?shot=1 menu over the maze · ?shot=2 mid-run (map ~half charted,
   key carried, ghosts + gems live) · ?shot=3 level-complete summary.
   Deterministic for a given ?seed= so review screenshots are stable. */
function stageShot(which) {
  const m = G.maze;
  const dist = bfsDistances(m, G.startCell);
  const byDist = [...m.cells].sort((a, b) =>
    (dist.get(a) + hash2(a.x, a.y) * 7) - (dist.get(b) + hash2(b.x, b.y) * 7));
  const chart = (fraction) => {
    G.explored = new Set(byDist.slice(0, Math.floor(m.cells.length * fraction))
      .map((c) => cellKey(c.x, c.y)));
  };
  const placePlayer = (cell) => {
    Object.assign(G.player, { cx: cell.x, cy: cell.y, x: cell.x, y: cell.y, tx: cell.x, ty: cell.y, path: [], moving: false });
    revealAround(cell.x, cell.y, 2);
  };
  const scatterGhostsNear = (cell) => {
    const spots = m.cells
      .filter((c) => G.explored.has(cellKey(c.x, c.y))
        && Math.hypot(c.x - cell.x, c.y - cell.y) > 2.2
        && Math.hypot(c.x - cell.x, c.y - cell.y) < 5.5)
      .sort((a, b) => hash2(a.x * 3, a.y) - hash2(b.x * 3, b.y));
    G.ghosts.forEach((gh, i) => {
      const c = spots[(i * 4) % Math.max(1, spots.length)] || gh;
      Object.assign(gh, { cx: c.x, cy: c.y, x: c.x, y: c.y, tx: c.x, ty: c.y, path: [] });
    });
  };

  if (which === "1") {
    chart(0.16);
    G.mode = "menu";
    showOverlay("menu");
  } else if (which === "2") {
    chart(0.52);
    /* Stand mid-maze, key already in hand, run well under way. */
    const mid = byDist[Math.floor(byDist.length * 0.46)];
    placePlayer(mid);
    G.hasKey = true;
    G.time = 83; G.steps = 87; G.score = 1250; G.hearts = 3;
    let taken = 0;
    for (const gem of G.gems.values()) {
      if (taken < 6 && G.explored.has(cellKey(gem.x, gem.y))) { gem.taken = true; taken++; }
    }
    G.gemsGot = taken;
    scatterGhostsNear(mid);
    G.mode = "playing";
    showOverlay(null);
    toast("🗝 Key carried — the gate awaits at the portal!");
  } else if (which === "3") {
    chart(0.88);
    G.hasKey = true;
    G.gateOpen = true;
    placePlayer(G.exitCell);
    G.time = 96; G.steps = 142; G.score = 1450; G.hearts = 3;
    let taken = 0;
    for (const gem of G.gems.values()) {
      if (taken < 11) { gem.taken = true; taken++; }
    }
    G.gemsGot = taken;
    scatterGhostsNear(G.exitCell);
    completeLevel();           // fills stars/stats + shows the win panel
    G.time = 96;               // keep HUD numbers matching the panel
  }
  updateHUD();
}

setupLevel(1, false);
G.mode = "menu";
showOverlay("menu");
if (SHOT) stageShot(SHOT);
updateHUD();

let lastNow = performance.now();
function frame(now) {
  const dt = clamp((now - lastNow) / 1000, 0, 0.05);
  lastNow = now;
  update(dt, now);
  draw(now);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

/* Exposed for local testing / debugging in the console. */
window.LanternLabyrinth = { G, setupLevel, bfsPath, levelConfig };
