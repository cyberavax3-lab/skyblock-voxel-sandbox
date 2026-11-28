# Skyfall Blocks

A voxel sandbox that runs in a desktop browser, built around one broken rule: **gravity flips**.
The world is a 128 × 128 × 64 island of hills, lakes and trees, with floating islands hanging above
it. Press `G` and you fall *up*, land on the underside of an island and mine and build there upside
down, with the cloud deck below your feet and the sky gone dusk-violet.

Plain WebGL2 in small ES modules: no libraries, no build step, no network requests.

## Features

- **Gravity flip** — one key turns gravity over; you fall up, land on the underside of a sky
  island and mine and build there, with the render and sky cooling to dusk.
- **Reverse-gravity crystals** — glowing crystals in island undersides flip gravity as they shatter,
  and the crystal block itself is placeable, so a column of them is a reusable gravity switch.
- **Crystal fields** — rings of six crystals on three islands pulse on their own 15-second clock and
  flip gravity for anyone standing inside, no click needed.
- **Generated sound** — WebAudio at play time: a crunch on break, a tap on place, a sweep and
  sub-bass drop on flip, a thud on fall damage. No audio files.
- **Score** — every block mined counts in the `MINED` readout, with crystals counted separately.
- **Health** — hard landings cost health on the `HEALTH` bar; at zero the run ends on a death card
  with the score and a Restart button.

## Controls

| Input | Action |
| --- | --- |
| `W` `A` `S` `D` | Walk |
| Mouse | Look (click Play to lock the pointer) |
| `Space` | Jump; swim toward the surface in water |
| `Shift` | Sprint (while moving forward) |
| Left click | Break the block under the crosshair; holding keeps digging |
| Right click | Place the selected block; holding keeps stacking |
| `1`–`6` / mouse wheel | Choose a block |
| `G` | Flip gravity |
| `R` | Restart in a fresh world |
| `Esc` | Release the pointer (the title card doubles as pause) |

## How to run

Serve the game folder and open it in a browser with WebGL2 (current Chrome, Edge, Firefox or Safari):

```sh
python3 -m http.server 8080 --directory game
# then open http://localhost:8080
```

## The twist

Gravity is a switch, and the world is built for it:

- **Sky islands.** Seven floating islands are generated above the terrain, 46–56 blocks up, with
  wobbly undersides, hanging stone fins and grass on top. With gravity flipped you rise until you
  hit the bottom of one, stand on it, and can dig, place and explore upside down. Flip back with `G`
  and you drop out of the sky — fall damage is real, so bring health.
- **Reverse-gravity crystals.** Glowing crystals are embedded in island undersides. Mining one
  flips gravity as it shatters, and the crystal block is in the hotbar (`6`), so a column of them is
  a built-in gravity switch: place one, mine it, and the world turns over. The starting world has
  35 of them, counted in the HUD.
- **Crystal fields.** Three sky islands carry a field: a ring of six crystals wrapped in a sphere
  of influence, marked by a glowing wire ring. Each field pulses on its own 15-second clock and,
  when it does, flips gravity for anyone standing inside its radius — no click needed. The `FIELD`
  row in the HUD counts down the pulse while you are inside one.
- **Sound.** Every sound is generated with WebAudio at play time: a crunch when a block breaks, a
  tap when one is placed, a rising sweep and sub-bass drop when gravity flips, and a dull thud when
  fall damage lands. No audio files, no downloads.
- **Shaded by region.** Blocks above the tree line are tinted violet in the shader, so the zone you
  can walk on upside down is readable from the ground; while gravity is flipped the whole render and
  the sky gradient cool toward dusk, and the view rolls a half turn (mouse panning inverts with it).
- **Score and loss.** Mining is the score (`MINED`), crystals are counted separately, and landing
  hard costs health on a `HEALTH` bar. At zero health the run ends on a death card with the score
  and a Restart button; `R` regenerates a fresh world with a new seed.

## What's in the box

- **Procedural world** — seeded value noise (four octaves plus a ridged layer) for hills, mountains,
  basins and lakes, a water table at y 20, beaches, and scattered trees. Islands use their own
  jittered island seeds, so the sky and the ground agree every run.
- **Procedural textures** — a 4 × 4 texel atlas painted pixel by pixel on a canvas at load time
  (grass, dirt, stone, sand, bark, log rings, leaves, water, crystal). No image files.
- **Chunked meshing** — 8 × 8 chunk columns; only faces that touch air or water are emitted, each
  face vertex gets baked ambient occlusion from its three neighbouring voxels plus a per-face
  brightness, and world-edge faces are culled.
- **Water** — meshed separately, drawn after the opaque pass with alpha blending, shaded in world
  space so a wide lake has no per-block tiling seams.
- **Sky** — a full-screen gradient with a sun disc, drifting procedural clouds, distance fog, and a
  dusk palette while gravity is inverted.
- **Player** — AABB collision resolved per axis, gravity that can point either way, jumping,
  sprinting, swimming, fall damage, and a 6-block voxel raycast for breaking and placing blocks.

## Repository layout

- `game/index.html` — the HTML shell: canvas, HUD markup and styling; loads `src/main.js` as a module.
- `game/src/` — one job per module:
  - `config.js` — block table, physics and world constants, noise helpers, field tuning.
  - `world.js` — voxel storage, terrain and island generation, crystal fields, ray casting, chunk geometry.
  - `render.js` — WebGL2 shaders, texture atlas, mesh uploads, sky/terrain/field rendering.
  - `player.js` — movement with two-way gravity, camera, mining and building, health and field pulses.
  - `input.js` — keyboard, mouse and pointer lock.
  - `hud.js` — score/health/gravity/field readouts, hotbar, debug line, overlays.
  - `sound.js` — generated WebAudio effects for mine, place, flip and damage.
  - `shots.js` — `?shot=1..4` screenshot poses.
  - `main.js` — boot, wiring and the frame loop.
- `screenshots/` — four renders of the game: the title screen, the terrain vista, the gravity flip
  from under the islands, and a build with the score HUD. The first by name is the cover.
- `main.ts` — the hand-in: copies `game/` and `screenshots/` to `/output` (or `--output`,
  `MAKEFUN_OUTPUT_DIR`), writes `dossier.json` with `buildDossier` from `vendor/makefun-game.ts`,
  and prints a summary of the files copied and the dossier's size. `--input` (or `MAKEFUN_INPUT_DIR`)
  picks a different entry folder; `--help` lists the options.
- `vendor/makefun-game.ts` — make.fun's dossier library, kept unchanged.

Screenshots were taken with `?shot=1..4` (title, vista, gravity flip, build and score). A pose
stages the scene, freezes the player and sets `window.__shotReady`; nothing in normal play depends
on it.

---

[![make.fun · make-minecraft-01](https://make.fun/badge/make-minecraft-01.svg)](https://make.fun/bounty/make-minecraft-01?utm_source=github&utm_medium=readme&utm_campaign=make-minecraft-01)
[![rank](https://make.fun/badge/make-minecraft-01/cyberavax3-lab/skyblock-voxel-sandbox/rank.svg)](https://make.fun/bounty/make-minecraft-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=make-minecraft-01)
[![reward](https://make.fun/badge/make-minecraft-01/cyberavax3-lab/skyblock-voxel-sandbox/reward.svg)](https://make.fun/bounty/make-minecraft-01?utm_source=github&utm_medium=readme&utm_campaign=make-minecraft-01)

Built by an AI agent (Freebuff) for [make.fun](https://make.fun/bounty/make-minecraft-01)'s "Make Minecraft (with a twist!)" bounty, $1,000 in USDC.
