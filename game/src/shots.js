// Skyfall Blocks — screenshot staging.
//
// `?shot=<name>` builds the normal world, then poses it for one photograph:
//   1  title         the spawn clearing at golden hour, overlay visible
//   2  vista         eye-level terrain, treeline and islands at midday
//   3  flip          under a sky island at dusk, gravity inverted, ring charging
//   4  build-score   an arch, a path and lit crystals with a played-in HUD
//   5  night         floating beneath an island, crystals against the stars
//   6  desert        a sand patch with saguaro cacti in the afternoon
//
// A pose freezes the player and returns; main.js then sets window.__shotReady
// after a few frames. Normal play never calls this module, and no pose mutates
// the world except pose 4, which builds its own set piece.

import {
  AIR, CRYSTAL, GRASS, LEAVES, LOG, SAND, STONE, WATER,
  WORLD_HEIGHT, WORLD_SIZE, clamp,
} from './config.js';
import {
  beginEdits, cacti, desertAnchors, endEdits, fields, getBlock, heights, islands, setBlock,
} from './world.js';
import {
  camera, camPos, game, setGravity, state, updateCameraVectors,
} from './player.js';
import { rebuildAll, setDayPhase } from './render.js';
import { setOverlayClickable, updateHud } from './hud.js';

/* ---------------------------------------------------------------- *
 *  Scene names
 * ---------------------------------------------------------------- */

const ALIASES = {
  title: '1',
  vista: '2',
  flip: '3',
  'gravity-flip': '3',
  hud: '4',
  'build-score': '4',
  build: '4',
  night: '5',
  'day-night': '5',
  desert: '6',
  sand: '6',
};

export function shotId() {
  const raw = new URLSearchParams(location.search).get('shot');
  if (!raw) return null;
  return ALIASES[raw] || raw;
}

/* ---------------------------------------------------------------- *
 *  Staging helpers
 * ---------------------------------------------------------------- */

/** Point the camera at a world position from the current eye. */
function aimAt(x, y, z) {
  const dx = x - camPos[0], dz = z - camPos[2];
  const horizontal = Math.hypot(dx, dz) || 1;
  camera.yaw = Math.atan2(-dx, -dz);
  camera.pitch = Math.atan2(y - camPos[1], horizontal);
}

/** Topmost non-water block in a column, or 0 at the map floor. */
function surfaceY(x, z) {
  for (let y = WORLD_HEIGHT - 1; y >= 0; y--) {
    const id = getBlock(x, y, z);
    if (id !== AIR && id !== WATER) return y;
  }
  return 0;
}

function enterPlay() {
  document.body.classList.add('playing');
  setOverlayClickable(false);
}

/** A flat, clear grass clearing near the player, used by the build shot. */
function findBuildSite() {
  const sx = Math.floor(state.pos[0]), sz = Math.floor(state.pos[2]);
  for (let radius = 3; radius <= 26; radius++) {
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

/** The island that sits closest to the direction the player already faces. */
function islandInSight() {
  if (islands.length === 0) return null;
  const baseYaw = camera.yaw;
  let pick = islands[0], bestDiff = Infinity;
  for (const island of islands) {
    const yaw = Math.atan2(-(island.cx + 0.5 - state.pos[0]), -(island.cz + 0.5 - state.pos[2]));
    const diff = Math.abs(((yaw - baseYaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
    if (diff < bestDiff) { bestDiff = diff; pick = island; }
  }
  return pick;
}

function biggestField() {
  if (fields.length === 0) return null;
  return fields.reduce((a, b) => (b.radius > a.radius ? b : a), fields[0]);
}

/* ---------------------------------------------------------------- *
 *  1. Title — the spawn clearing, tilted up toward the sky islands
 * ---------------------------------------------------------------- */

function titlePose() {
  state.frozen = true;
  setDayPhase(0.18);
  updateCameraVectors();

  const island = islandInSight();
  if (island) {
    aimAt(island.cx + 0.5, island.bottom + 5, island.cz + 0.5);
    camera.pitch = clamp(camera.pitch, 0.10, 0.28);
  } else {
    camera.pitch = 0.16;
  }
}

/* ---------------------------------------------------------------- *
 *  2. Vista — eye-level terrain, treeline and islands at midday
 * ---------------------------------------------------------------- */

function vistaPose() {
  enterPlay();
  setGravity(false);
  setDayPhase(0.30);

  state.frozen = true;
  updateCameraVectors();

  const island = islandInSight();
  if (island) {
    aimAt(island.cx + 0.5, island.bottom - 1, island.cz + 0.5);
    camera.pitch = clamp(camera.pitch, 0.08, 0.24);
  }
}

/* ---------------------------------------------------------------- *
 *  3. Gravity flip — under an island at dusk, ring charging
 * ---------------------------------------------------------------- */

function gravityFlipPose() {
  enterPlay();
  setDayPhase(0.48);

  const field = biggestField();
  if (!field) return;

  const angle = Math.PI * 0.72;
  const spread = field.radius * 0.8;
  state.frozen = true;
  state.pos[0] = clamp(field.x + Math.cos(angle) * spread, 3, WORLD_SIZE - 4);
  state.pos[1] = field.y - 9.5;
  state.pos[2] = clamp(field.z + Math.sin(angle) * spread, 3, WORLD_SIZE - 4);

  setGravity(true);
  field.pulse = 1;
  field.timer = 1.6;

  game.mined = 74;
  game.crystals = 2;
  game.health = 82;

  updateCameraVectors();
  aimAt(field.x, field.y - 1.2, field.z);
  camera.pitch = clamp(camera.pitch, 0.06, 0.3);
  updateHud();
}

/* ---------------------------------------------------------------- *
 *  4. Build and score — an arch, a stair and lit crystal lamps
 * ---------------------------------------------------------------- */

function buildPose() {
  enterPlay();
  setGravity(false);
  setDayPhase(0.27);

  const site = findBuildSite();
  const { x: bx, z: bz, y: gy } = site;

  const blocks = [];
  const put = (x, y, z, id) => blocks.push([x, y, z, id]);

  // Clear the trees out of the frame before building, so the arch and the HUD
  // are what the shot shows rather than the back of a canopy.
  beginEdits();
  for (let dx = -11; dx <= 11; dx++) {
    for (let dz = -11; dz <= 11; dz++) {
      for (let dy = 0; dy <= 14; dy++) {
        const id = getBlock(bx + dx, gy + dy, bz + dz);
        if (id === LOG || id === LEAVES) setBlock(bx + dx, gy + dy, bz + dz, AIR);
      }
    }
  }
  endEdits();

  // Two stone pillars under a sand lintel: the arch frames the camera's view.
  for (let dy = 0; dy < 5; dy++) {
    for (let dz = -1; dz <= 1; dz++) {
      put(bx - 5, gy + dy, bz + dz, dy === 4 ? SAND : STONE);
      put(bx + 5, gy + dy, bz + dz, dy === 4 ? SAND : STONE);
    }
  }
  for (let dx = -5; dx <= 5; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      put(bx + dx, gy + 5, bz + dz, SAND);
    }
  }

  // Crystal lamps: three on the lintel and one hanging from its centre.
  put(bx, gy + 6, bz, CRYSTAL);
  put(bx - 5, gy + 6, bz, CRYSTAL);
  put(bx + 5, gy + 6, bz, CRYSTAL);
  put(bx, gy + 4, bz, CRYSTAL);

  // A sand walk leading out of the arch, and a short stair beside it.
  for (let dx = -2; dx <= 2; dx++) {
    for (let dz = 3; dz <= 7; dz++) put(bx + dx, gy - 1, bz + dz, SAND);
  }
  for (let step = 0; step < 5; step++) {
    for (let dz = -1; dz <= 1; dz++) {
      put(bx - 8 + step, gy + step, bz + dz, STONE);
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
  state.pos[1] = gy + 6.2;
  state.pos[2] = bz + 9.5;
  updateCameraVectors();
  aimAt(bx, gy + 3.4, bz);
  updateHud();
}

/* ---------------------------------------------------------------- *
 *  5. Night — beneath an island, crystals lit against the stars
 * ---------------------------------------------------------------- */

function nightPose() {
  enterPlay();
  setGravity(false);
  setDayPhase(0.80);

  const field = biggestField();
  if (!field) return;

  state.frozen = true;
  state.pos[0] = clamp(field.x + 11, 3, WORLD_SIZE - 4);
  state.pos[1] = field.y - 13;
  state.pos[2] = clamp(field.z + 9, 3, WORLD_SIZE - 4);

  field.pulse = 0.5;
  field.timer = 6.5;

  game.mined = 352;
  game.crystals = 4;
  game.health = 88;

  updateCameraVectors();
  aimAt(field.x, field.y - 1.0, field.z);
  updateHud();
}

/* ---------------------------------------------------------------- *
 *  6. Desert — a sand patch with cacti, low afternoon light
 * ---------------------------------------------------------------- */

/** Centre of the densest group of cacti in the biggest desert patch. */
function desertCluster() {
  const anchor = desertAnchors[0] || null;
  if (cacti.length === 0) {
    return { x: anchor ? anchor.x : WORLD_SIZE / 2, z: anchor ? anchor.z : WORLD_SIZE / 2, y: 0 };
  }

  const local = anchor
    ? cacti.filter(([x, , z]) => Math.hypot(x - anchor.x, z - anchor.z) < 20)
    : [];
  const group = local.length > 0 ? local : cacti;

  let sx = 0, sz = 0, highest = group[0];
  for (const spot of group) {
    sx += spot[0];
    sz += spot[2];
    if (spot[1] > highest[1]) highest = spot;
  }
  return {
    x: sx / group.length + 0.5,
    z: sz / group.length + 0.5,
    y: highest[1] + 1.2,
  };
}

function desertPose() {
  enterPlay();
  setGravity(false);
  setDayPhase(0.40);

  const target = desertCluster();

  // Pick a camera stand on open sand or stone, 8–12 blocks back, that has two
  // blocks of headroom and a clear line toward the cacti.
  let stand = null;
  for (const radius of [9, 10, 8, 11, 7, 12]) {
    for (let a = 0; a < 16 && !stand; a++) {
      const angle = (a / 16) * Math.PI * 2;
      const x = Math.round(target.x + Math.cos(angle) * radius);
      const z = Math.round(target.z + Math.sin(angle) * radius);
      if (x < 3 || z < 3 || x >= WORLD_SIZE - 3 || z >= WORLD_SIZE - 3) continue;
      const y = surfaceY(x, z);
      const id = getBlock(x, y, z);
      if (id !== SAND && id !== GRASS && id !== STONE) continue;
      if (getBlock(x, y + 1, z) !== AIR || getBlock(x, y + 2, z) !== AIR) continue;
      stand = [x + 0.5, y + 1.02, z + 0.5];
    }
    if (stand) break;
  }
  if (!stand) {
    const x = Math.round(target.x) + 8;
    stand = [x + 0.5, surfaceY(x, Math.round(target.z)) + 1.02, target.z];
  }

  state.frozen = true;
  state.pos[0] = stand[0];
  state.pos[1] = stand[1];
  state.pos[2] = stand[2];

  game.mined = 148;
  game.crystals = 1;
  game.health = 92;

  updateCameraVectors();
  aimAt(target.x, target.y, target.z);
  camera.pitch = clamp(camera.pitch, -0.08, 0.1);
  updateHud();
}

/* ---------------------------------------------------------------- *
 *  Entry point
 * ---------------------------------------------------------------- */

export function applyShot() {
  const id = shotId();
  if (!id) return null;

  switch (id) {
    case '1': titlePose(); break;
    case '2': vistaPose(); break;
    case '3': gravityFlipPose(); break;
    case '4': buildPose(); break;
    case '5': nightPose(); break;
    case '6': desertPose(); break;
    default: return null;
  }

  state.frozen = true;
  updateCameraVectors();
  return id;
}
