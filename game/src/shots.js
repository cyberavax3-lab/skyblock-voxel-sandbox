// Skyfall Blocks — screenshot staging. `?shot=1..4` poses the game and freezes it so
// a headless browser can photograph it: 1 title, 2 vista, 3 gravity flip, 4 build and
// score. Nothing in normal play calls this.

import { AIR, CRYSTAL, GRASS, LEAVES, LOG, SAND, STONE, WATER, WORLD_HEIGHT, WORLD_SIZE, clamp } from './config.js';
import { beginEdits, endEdits, fields, getBlock, heights, islands, setBlock } from './world.js';
import {
  camera, camPos, game, setGravity, state, updateCameraVectors,
} from './player.js';
import { rebuildAll } from './render.js';
import { setOverlayClickable, updateHud } from './hud.js';

export function shotId() {
  const raw = new URLSearchParams(location.search).get('shot');
  if (!raw) return null;
  const aliases = { title: '1', vista: '2', flip: '3', hud: '4', 'gravity-flip': '3', 'build-score': '4' };
  return aliases[raw] || raw;
}

function aimAt(x, y, z) {
  const eye = camPos[1];
  const dx = x - camPos[0], dz = z - camPos[2];
  const horizontal = Math.hypot(dx, dz) || 1;
  camera.yaw = Math.atan2(-dx, -dz);
  camera.pitch = Math.atan2(y - eye, horizontal);
}

function surfaceY(x, z) {
  for (let y = WORLD_HEIGHT - 1; y >= 0; y--) {
    const id = getBlock(x, y, z);
    if (id !== 0 && id !== WATER) return y;
  }
  return 0;
}

/** A flat-ish grass clearing near the middle, for the build shot. */
function findBuildSite() {
  const sx = Math.floor(state.pos[0]), sz = Math.floor(state.pos[2]);
  for (let radius = 3; radius <= 26; radius += 1) {
    for (let a = 0; a < 16; a++) {
      const angle = (a / 16) * Math.PI * 2;
      const cx = Math.round(sx + Math.cos(angle) * radius);
      const cz = Math.round(sz + Math.sin(angle) * radius);
      if (cx < 12 || cz < 12 || cx > WORLD_SIZE - 12 || cz > WORLD_SIZE - 12) continue;

      const center = heights[cz * WORLD_SIZE + cx];
      if (center <= 22 || center > 40) continue;
      let flat = true;
      for (let dx = -8; dx <= 8 && flat; dx += 2) {
        for (let dz = -8; dz <= 8 && flat; dz += 2) {
          const h = heights[(cz + dz) * WORLD_SIZE + (cx + dx)];
          if (Math.abs(h - center) > 1) flat = false;
        }
      }
      if (!flat) continue;
      const ground = surfaceY(cx, cz);
      if (getBlock(cx, ground, cz) !== GRASS) continue;

      // Keep the build readable: no trunk or canopy inside the frame.
      let crowded = false;
      for (let dx = -8; dx <= 8 && !crowded; dx += 2) {
        for (let dz = -8; dz <= 8 && !crowded; dz += 2) {
          for (let dy = 1; dy <= 9; dy++) {
            const id = getBlock(cx + dx, ground + dy, cz + dz);
            if (id === LOG || id === LEAVES) { crowded = true; break; }
          }
        }
      }
      if (crowded) continue;
      return { x: cx, z: cz, y: ground + 1 };
    }
  }
  const ground = surfaceY(sx, sz);
  return { x: sx, z: sz, y: ground + 1 };
}

/* ---------------------------------------------------------------- *
 *  The four poses
 * ---------------------------------------------------------------- */

function islandInSight() {
  // The spawn clearing already looks down its clearest line; pick the sky island
  // nearest that direction so it is not hidden behind a tree.
  const baseYaw = camera.yaw;
  let pick = islands[0], bestDiff = Infinity;
  for (const island of islands) {
    const yaw = Math.atan2(-(island.cx + 0.5 - state.pos[0]), -(island.cz + 0.5 - state.pos[2]));
    const diff = Math.abs(((yaw - baseYaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
    if (diff < bestDiff) { bestDiff = diff; pick = island; }
  }
  return pick;
}

function titlePose() {
  // Stay where the game spawned the player; just tilt up toward the sky islands
  // so the title card sits over a readable slice of the world.
  state.frozen = true;
  updateCameraVectors();
  const island = islandInSight();
  aimAt(island.cx + 0.5, island.bottom + 6, island.cz + 0.5);
  camera.pitch = clamp(camera.pitch, 0.12, 0.3);
}

function vistaPose() {
  document.body.classList.add('playing');
  setOverlayClickable(false);
  setGravity(false);

  // From the spawn clearing (an open sight line by design), frame the island in
  // view at an eye-level angle: terrain below, treeline across, islands above.
  state.frozen = true;
  updateCameraVectors();
  const island = islandInSight();
  aimAt(island.cx + 0.5, island.bottom, island.cz + 0.5);
  camera.pitch = clamp(camera.pitch, 0.1, 0.26);
}

function gravityFlipPose() {
  document.body.classList.add('playing');
  setOverlayClickable(false);

  const field = fields.reduce((a, b) => (b.radius > a.radius ? b : a), fields[0]);
  if (!field) return;

  // Hover below and outside the field ring, looking back up at the island's
  // underside: crystal ring in front, dusk sky and cloud deck below.
  const angle = Math.PI * 0.75;
  const spread = field.radius * 0.62;
  state.frozen = true;
  state.pos[0] = clamp(field.x + Math.cos(angle) * spread, 3, WORLD_SIZE - 4);
  state.pos[1] = field.y - 7.5;
  state.pos[2] = clamp(field.z + Math.sin(angle) * spread, 3, WORLD_SIZE - 4);

  setGravity(true);
  field.pulse = 1;
  field.timer = 1.6;
  game.mined = 74;
  game.crystals = 2;
  game.health = 82;

  updateCameraVectors();
  aimAt(field.x, field.y - 1.5, field.z);
  updateHud();
}

function buildPose() {
  document.body.classList.add('playing');
  setOverlayClickable(false);
  setGravity(false);

  const site = findBuildSite();
  const { x: bx, z: bz, y: gy } = site;

  // One batch of edits, then a single remesh of the world.
  const blocks = [];
  const put = (x, y, z, id) => blocks.push([x, y, z, id]);

  // Stone arch: two pillars and a sand bridge over the crosshair's path.
  for (let dy = 0; dy < 5; dy++) {
    for (let dz = -1; dz <= 1; dz++) {
      put(bx - 5, gy + dy, bz + dz, dy === 4 ? SAND : STONE);
      put(bx + 5, gy + dy, bz + dz, dy === 4 ? SAND : STONE);
    }
  }
  for (let dx = -5; dx <= 5; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      const crystal = Math.abs(dx) === 5 && dz === 0;
      put(bx + dx, gy + 5, bz + dz, crystal ? CRYSTAL : SAND);
    }
  }
  // A lantern crystal in the middle of the span, plus one on each pillar.
  put(bx, gy + 6, bz, CRYSTAL);
  put(bx - 5, gy + 6, bz, CRYSTAL);
  put(bx + 5, gy + 6, bz, CRYSTAL);

  // A stone path leading out from under the arch.
  for (let dx = -2; dx <= 2; dx++) {
    put(bx + dx, gy, bz + 3, STONE);
    put(bx + dx, gy, bz + 4, STONE);
  }
  // A sand stair climbing from the meadow up onto the bridge deck.
  for (let step = 0; step < 5; step++) {
    for (let dz = -1; dz <= 1; dz++) {
      put(bx - 8 + step, gy + step, bz + dz, SAND);
    }
  }
  // A dug pit beside the path, to show blocks removed as well as placed.
  for (let dx = -3; dx <= -1; dx++) {
    for (let dz = 1; dz <= 3; dz++) {
      put(bx + dx + 1, gy - 1, bz + dz + 4, AIR);
      put(bx + dx + 1, gy, bz + dz + 4, AIR);
    }
  }

  beginEdits();
  for (const [x, y, z, id] of blocks) {
    if (y > 2 && y < WORLD_HEIGHT - 2) setBlock(x, y, z, id);
  }
  endEdits();
  rebuildAll();

  game.mined = 286;
  game.crystals = 3;
  game.health = 64;

  state.frozen = true;
  state.pos[0] = bx + 6.5;
  state.pos[1] = gy + 7;
  state.pos[2] = bz + 10.5;
  updateCameraVectors();
  aimAt(bx, gy + 3.5, bz);
  updateHud();
}

export function applyShot() {
  const id = shotId();
  if (!id) return null;
  switch (id) {
    case '1': titlePose(); break;
    case '2': vistaPose(); break;
    case '3': gravityFlipPose(); break;
    case '4': buildPose(); break;
    default: return null;
  }
  state.frozen = true;
  updateCameraVectors();
  return id;
}
