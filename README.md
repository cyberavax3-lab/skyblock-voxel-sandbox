# Skyfall Blocks

A voxel sandbox that runs in a desktop browser, built around one broken rule: **gravity flips**.
The world is a 128 × 128 × 64 island of hills, lakes and trees, with floating islands hanging above
it. Press `G` and you fall *up*, land on the underside of an island and mine and build there upside
down, with the cloud deck below your feet and the sky gone dusk-violet.

One self-contained `index.html`: plain WebGL2, no libraries, no build step, no network requests.

## Run it

Serve the game folder and open it in a browser with WebGL2 (current Chrome, Edge, Firefox or Safari):

```sh
python3 -m http.server 8080 --directory game
# then open http://localhost:8080
```

## Play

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

## The twist

Gravity is a switch, and the world is built for it:

- **Sky islands.** Seven floating islands are generated above the terrain, 46–56 blocks up, with
  wobbly undersides, hanging stone fins and grass on top. With gravity flipped you rise until you
  hit the bottom of one, stand on it, and can dig, place and explore upside down. Flip back with `G`
  and you drop out of the sky — fall damage is real, so bring health.
- **Reverse-gravity crystals.** Glowing crystals are embedded in island undersides. Mining one
  flips gravity as it shatters, and the crystal block is in the hotbar (`6`), so a column of them is
  a built-in gravity switch: place one, mine it, and the world turns over. The starting world has
  17 of them, counted in the HUD.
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

- `game/index.html` — the whole game: markup, styling, shaders and JavaScript.
- `screenshots/` — four renders of the game: the title screen, the terrain vista, the gravity flip
  from under the islands, and a build with the score HUD. The first by name is the cover.
- `main.ts` — the hand-in: copies `game/` and `screenshots/` to `/output` (or `MAKEFUN_OUTPUT_DIR`)
  and writes `dossier.json` with `buildDossier` from `vendor/makefun-game.ts`.
- `vendor/makefun-game.ts` — make.fun's dossier library, kept unchanged.

Screenshots were taken with `?shot=title|vista|flip|hud`, which stages a scene and sets
`window.__shotReady`; nothing in normal play depends on it.
