# Skyblock

A small voxel sandbox that runs in a desktop browser. One self-contained `index.html`:
plain WebGL2, no libraries, no build step, no network requests.

## Run it

Open `index.html` in a browser that supports WebGL2 (current Chrome, Edge, Firefox or Safari),
or serve the folder:

```sh
python3 -m http.server 8080
# then open http://localhost:8080
```

## Play

| Input | Action |
| --- | --- |
| `W` `A` `S` `D` | Walk |
| Mouse | Look (click the page to lock the pointer) |
| `Space` | Jump; swim up while in water |
| `Shift` | Sprint (while moving forward) |
| Left click | Break the block under the crosshair |
| Right click | Place the selected block |
| `1`–`5` / mouse wheel | Choose a block |
| `Esc` | Release the pointer |

Holding a mouse button keeps breaking or placing. Blocks can be placed on the world's
edge cliffs, but not inside yourself.

## What's in the box

- **Procedural world** — 128 × 128 × 64 blocks of hills, beaches, sea, stone peaks and
  scattered trees, generated from seeded value noise. Terrain height uses four octaves
  plus a ridged layer for the mountains.
- **Procedural textures** — a 4 × 4 texel atlas painted pixel by pixel on a canvas at
  load time (grass, dirt, stone, sand, bark, log rings, leaves, water). No image files.
- **Chunked meshing** — the world is split into 8 × 8 chunk columns. Only faces that touch
  air or water are emitted, and each face vertex gets baked ambient occlusion from its three
  neighbouring voxels plus a per-face brightness, which gives the terrain its soft edges.
- **Water** — meshed separately, drawn after the opaque pass with alpha blending, a depth
  mask that stays off, and a subtle animated texture wobble.
- **Sky** — a full-screen gradient with a sun disc and glow, plus drifting procedural clouds;
  terrain and water fade into the horizon colour with distance fog.
- **Player** — AABB collision resolved per axis, gravity, jumping, sprinting, swimming,
  and a 6-block voxel raycast for breaking and placing blocks.

## Files

- `index.html` — the whole game (markup, styling, shaders and JavaScript).
- `README.md` — this file.
