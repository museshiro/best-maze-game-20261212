// =====================================================================
// Lantern Labyrinth — entry dossier writer (Node 22+, type-stripped)
// ---------------------------------------------------------------------
// Writes entry.txt into MAKEFUN_OUTPUT_DIR (or /output) and copies the
// playable game/ folder plus screenshots/ alongside it, so reviewers
// get the full package: dossier, game, and visual proof.
// =====================================================================
import { mkdirSync, writeFileSync, cpSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";

const dossier = `=====================================================================
LANTERN LABYRINTH — carry the light, find the key, escape the stone
=====================================================================

WHAT IT IS
----------
Lantern Labyrinth is a polished, fully offline browser maze game. You
are a lone lantern-bearer lost in a glowing stone labyrinth. Your
lantern reveals only a small circle around you; everything beyond it
is fog of war. Every corridor you walk is permanently inked onto your
minimap, so the Explorer's Map literally fills in as you explore —
watch the "percent charted" climb with every turn.

Somewhere in the dark lies a GOLDEN KEY. Somewhere else, a LOCKED
GATE with golden bars and a padlock guards the shining EXIT PORTAL,
whose teal beacon pierces the fog so freedom is always visible but
never free. Grab the key, carry it to the gate, and step through the
portal to descend to a larger, harder labyrinth.

WHY IT IS FUN
-------------
- The map is the reward: exploration is visible progress, cell by
  cell, on a living minimap with a charted-percentage bar.
- A real objective chain (find key -> open gate -> escape) with a
  three-step objective tracker, instead of a bare start-to-finish run.
- Patrol ghosts drift the corridors and haunt your lantern when you
  get close; a touch costs one of three hearts plus five seconds.
- Gems (teal +50, amber +150) make detours pay; finishing fast with
  hearts intact earns a time bonus and up to three stars.
- Every level is a fresh seeded procedural maze (recursive
  backtracker, lightly braided with loops for escape routes) that
  grows bigger with more ghosts and gems as you descend.

FEATURES
--------
- Procedural mazes with seed support (?seed=) and multi-level
  progression: bigger maze, more ghosts, more gems each level.
- Fog of war with a flickering lantern radius; explored cells stay
  charted on the minimap (player, portal beacon, key, gems and
  ghosts all chart once seen).
- Golden key + locked gate in front of the glowing exit portal;
  trying the gate without the key shakes the screen with a warning.
- Collectible gems, score, live timer, step counter, hearts, gem
  tally and key status in a large readable HUD.
- Smooth animated movement: the lantern-bearer glides between cells
  with a bobbing cloak, swinging lantern, trailing particles and an
  additive glow; ghosts wobble, wave their hems and glance at you.
- Full menu flow: start screen, pause (P/Esc), help overlay (H),
  level-complete summary with stars and statistics, game over and
  restart (R). Toasts narrate pickups, ghost hits and unlocks.
- Procedural WebAudio sound — footsteps, gem chimes, key arpeggio,
  gate rumble, ghost wail, win fanfare — synthesized in code with no
  audio files. M mutes.
- Canvas art direction: dark teal stone with gradient walls and
  highlights, warm lantern gold, teal portal light, particles,
  shadows and a cohesive palette throughout.
- Zero network: no CDN, no external fonts, no requests at all.
  Deterministic review states via ?shot=1 (menu), ?shot=2 (mid-run,
  map half charted, key carried) and ?shot=3 (level complete).

CONTROLS
--------
- WASD / Arrow keys ....... move (hold to keep walking)
- Mouse click ............. click a corridor to pathfind and walk
                            there; click any UI button
- P / Esc ................. pause / resume
- H ....................... help overlay
- R ....................... restart the current level
- M ....................... mute / unmute sound
- Enter ................... start / confirm / next level

HOW TO PLAY
-----------
1. Press Enter or click "Begin the Descent".
2. Explore with your lantern; watch the minimap fill in.
3. Pick up the golden key (its glint shines through the fog).
4. Carry it to the locked gate in front of the exit portal.
5. Step through the portal to finish the level and descend deeper.
6. Avoid the ghosts — each touch costs a heart and five seconds.
   Collect gems for score; finish fast for stars and a time bonus.

FILES
-----
- game/index.html   page structure: HUD, stage, overlays, sidebar
- game/style.css    dark teal + gold theme, panels, buttons, legend
- game/game.js      maze generation, BFS pathfinding, game loop,
                    canvas rendering, minimap, WebAudio, shot staging
- main.ts           this dossier writer (Node 22+)
- screenshots/      1-start, 2-play, 3-end captures of the real game
- vendor/           make.fun starter vendor file (unchanged)
- README.md         overview, features, controls, badges
- LICENSE           MIT

RUNNING
-------
Open game/index.html in any modern browser, or serve the game folder
with any static file server. No build step, no dependencies.
`;

function main(): void {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "entry.txt"), dossier, "utf8");

  // Copy the playable game and the screenshots next to the dossier.
  for (const name of ["game", "screenshots"]) {
    const src = join(here, name);
    if (existsSync(src)) {
      try {
        cpSync(src, join(outDir, name), { recursive: true });
      } catch (err) {
        console.error(`warning: could not copy ${name}/:`, err);
      }
    }
  }
  console.log(`Lantern Labyrinth dossier written to ${join(outDir, "entry.txt")}`);
}

try {
  main();
} catch (err) {
  // Last-resort fallback: write the dossier relative to the cwd.
  console.error("primary output failed, trying relative fallback:", err);
  try {
    mkdirSync("output", { recursive: true });
    writeFileSync(join("output", "entry.txt"), dossier, "utf8");
  } catch (fallbackErr) {
    console.error("fallback also failed:", fallbackErr);
  }
}
process.exit(0);
