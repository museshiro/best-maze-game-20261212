# Lantern Labyrinth

**Carry the light. Find the key. Escape the stone.**

Lantern Labyrinth is a polished, fully offline maze game played in the browser.
You are a lone lantern-bearer lost in a glowing stone labyrinth. Your lantern
reveals only a small circle around you — everything beyond it is fog. Every
corridor you walk is inked onto your minimap, so the map literally fills in as
you explore. Somewhere in the dark lies a golden key; somewhere else, a locked
gate guards the shining exit portal. Grab the key, dodge the patrol ghosts,
collect the scattered gems, and escape before your hearts run out. Each level
the labyrinth grows larger, the ghosts grow bolder, and the clock keeps
ticking.

## Features

- **Procedural mazes** — every level is generated with a seeded recursive
  backtracker, so runs are fresh but reproducible (`?seed=` supported).
- **Multi-level progression** — clearing a portal opens a bigger labyrinth
  with more ghosts, more gems, and a higher score multiplier.
- **Fog of war + living minimap** — a warm lantern radius lights the stone
  around you while explored cells are permanently revealed on the minimap.
- **Key & locked gate** — the exit portal sits behind a golden gate that only
  opens once you carry the key. The HUD tracks key status at all times.
- **Gems & score** — teal and amber gems (+50 / +150) reward detours; finishing
  fast earns a time bonus and up to three stars.
- **Patrol ghosts** — translucent spirits drift along the corridors. Touching
  one costs a heart and a few seconds; lose all three hearts and the run ends.
- **Timed & counted runs** — live timer, step counter, score, level, hearts,
  and gem tally in a large, readable HUD.
- **Smooth movement** — the lantern-bearer glides between cells with easing,
  a bobbing lantern, trailing particles, and a soft glow.
- **Procedural sound** — footsteps, chimes, unlocks, ghost wails, and a win
  fanfare are synthesized with WebAudio. No audio files. Press **M** to mute.
- **Pause, help, restart** — full menu flow: start screen, pause, help overlay,
  level-complete summary with stars, and game-over / restart.
- **Zero network** — no CDN, no fonts, no requests. One HTML file, one CSS
  file, one JS file. Open it and play.

## How to play

1. Press **Enter** or click **Begin the Descent** on the start screen.
2. Explore with your lantern. Watch the minimap fill in as you walk.
3. Pick up the **golden key** (it glitters and pulses in the dark).
4. Carry it to the **locked gate** in front of the glowing exit portal.
5. Step through the portal to finish the level and descend deeper.
6. Avoid the ghosts — each touch costs a heart. Collect gems for score.

## Controls

| Input | Action |
| --- | --- |
| **W A S D** / **Arrow keys** | Move (hold to keep walking) |
| **Mouse click** on a corridor | Pathfind and walk there |
| **Mouse click** on buttons | Start, pause, help, restart, next level |
| **P** / **Esc** | Pause / resume |
| **H** | Help overlay |
| **R** | Restart the current level |
| **M** | Mute / unmute sound |
| **Enter** | Start / confirm |

## Running locally

Open `game/index.html` in any modern browser, or serve the folder:

```sh
python3 -m http.server --directory game 8000
# then visit the local address printed by the server
```

Deterministic screenshot states are available for review:
`index.html?shot=1` (menu), `?shot=2` (mid-game), `?shot=3` (level complete),
optionally combined with `&seed=42`.

## Tech

Canvas 2D rendering with gradients, glow, particles, and shadows; a seeded
PRNG; recursive-backtracker maze generation; BFS pathfinding for click-to-move
and ghost patrols; WebAudio oscillators for all sound. `main.ts` (Node 22+)
writes the entry dossier and copies the game plus screenshots to the output
directory.

[![make.fun](https://make.fun/badge/best-maze-game-20261212-1200.svg)](https://make.fun/bounty/best-maze-game-20261212-1200)
[![rank](https://make.fun/badge/best-maze-game-20261212-1200/museshiro/best-maze-game-20261212/rank.svg)](https://make.fun/bounty/best-maze-game-20261212-1200)
[![reward](https://make.fun/badge/best-maze-game-20261212-1200/museshiro/best-maze-game-20261212/reward.svg)](https://make.fun/bounty/best-maze-game-20261212-1200)

[Bounty page](https://make.fun/bounty/best-maze-game-20261212-1200)
