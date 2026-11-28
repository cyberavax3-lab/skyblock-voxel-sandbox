// Skyfall Blocks — the player: movement and collision with two-way gravity, the
// camera, mining and building, health and fall damage, and the crystal fields that
// flip gravity on their own clock. It never touches the DOM; it emits events that
// hud.js, sound.js and main.js listen to.

import {
  AIR, CRYSTAL, EYE, FALL_DAMAGE, GRAVITY, GRASS, HOTBAR, JUMP, LEAVES, LOG,
  MAX_HEALTH, P_HALF, P_HEIGHT, REACH, SAFE_FALL, SEA_LEVEL, SPRINT, WALK, WATER,
  WORLD_HEIGHT, WORLD_SIZE, clamp,
} from './config.js';
import {
  crystals, fields, fieldAt, getBlock, heights, islands, raycast, setBlock,
} from './world.js';

export const state = {
  pos: [WORLD_SIZE / 2, 0, WORLD_SIZE / 2],
  vel: [0, 0, 0],
  onGround: false,
  inWater: false,
  frozen: false,        // shot staging holds the player still
};

// Run state: the run's score, the health a fall can take, and whether the
// player has already lost this world.
export const game = { health: MAX_HEALTH, mined: 0, crystals: 0, dead: false, runs: 0 };

export const camera = { yaw: Math.PI * 0.25, pitch: -0.18 };
export const camPos = [0, 0, 0];
export const camDir = [0, 0, 0];
export const camRight = [0, 0, 0];
export const camUp = [0, 0, 0];

export let crystalTotal = 0;
export let selected = 0;

let gravityFlipped = false;
let gravityCooldown = 0;

export const isFlipped = () => gravityFlipped;

/* ---------------------------------------------------------------- *
 *  Events: 'change' (HUD state), 'flip', 'damage', 'death', 'mine', 'place'
 * ---------------------------------------------------------------- */

const listeners = Object.create(null);

export function on(event, fn) {
  (listeners[event] || (listeners[event] = [])).push(fn);
}

function emit(event, payload) {
  const list = listeners[event];
  if (list) for (const fn of list) fn(payload);
}

export function setCrystalTotal(total) {
  crystalTotal = total;
  emit('change');
}

export function selectBlock(index) {
  selected = ((index % HOTBAR.length) + HOTBAR.length) % HOTBAR.length;
  emit('change');
}

/** Fresh run counters, before main.js regenerates the world. */
export function resetRun() {
  game.dead = false;
  game.health = MAX_HEALTH;
  game.mined = 0;
  game.crystals = 0;
  game.runs++;
  gravityFlipped = false;
  gravityCooldown = 0;
  state.frozen = false;
  camPos[1] = 0;
  emit('change');
}

export function spawnPlayer() {
  // Prefer dry grass in a clearing, close to the middle of the map.
  let spot = null;
  for (let radius = 2; radius <= 44 && !spot; radius += 2) {
    for (let a = 0; a < 24; a++) {
      const angle = (a / 24) * Math.PI * 2;
      const x = Math.round(WORLD_SIZE / 2 + Math.cos(angle) * radius);
      const z = Math.round(WORLD_SIZE / 2 + Math.sin(angle) * radius);
      if (x < 3 || z < 3 || x >= WORLD_SIZE - 3 || z >= WORLD_SIZE - 3) continue;

      const h = heights[z * WORLD_SIZE + x];
      if (h <= SEA_LEVEL + 1 || h > 42) continue;
      if (getBlock(x, h, z) !== GRASS) continue;

      // Standing room: no trunk or canopy overhead, and no tree crowding the sides.
      let clear = true;
      for (let dx = -2; dx <= 2 && clear; dx++) {
        for (let dz = -2; dz <= 2 && clear; dz++) {
          for (let dy = 1; dy <= 6; dy++) {
            const b = getBlock(x + dx, h + dy, z + dz);
            if (b === LEAVES || b === LOG) { clear = false; break; }
          }
        }
      }
      if (clear) spot = [x + 0.5, h + 1.02, z + 0.5];
    }
  }
  if (!spot) spot = [WORLD_SIZE / 2 + 0.5, SEA_LEVEL + 8, WORLD_SIZE / 2 + 0.5];

  state.pos[0] = spot[0];
  state.pos[1] = spot[1];
  state.pos[2] = spot[2];
  state.vel[0] = state.vel[1] = state.vel[2] = 0;
  state.onGround = false;

  // Face whichever direction has the longest open sight line.
  const eyeY = spot[1] + EYE;
  let bestYaw = camera.yaw, bestDist = -1;
  for (let i = 0; i < 32; i++) {
    const yaw = (i / 32) * Math.PI * 2;
    const hitHere = raycast(
      spot[0], eyeY, spot[2],
      -Math.sin(yaw), -0.06, -Math.cos(yaw), 48);
    const dist = hitHere ? hitHere.dist : 48;
    if (dist > bestDist) { bestDist = dist; bestYaw = yaw; }
  }
  camera.yaw = bestYaw;
  camera.pitch = -0.06;
}

export function updateCameraVectors() {
  const cp = Math.cos(camera.pitch), sp = Math.sin(camera.pitch);
  const cy = Math.cos(camera.yaw), sy = Math.sin(camera.yaw);

  camDir[0] = -sy * cp;
  camDir[1] = sp;
  camDir[2] = -cy * cp;

  // right = normalize(cross(dir, worldUp)) with up = (0,1,0)
  let rx = -camDir[2], ry = 0, rz = camDir[0];
  const rl = Math.hypot(rx, rz) || 1;
  camRight[0] = rx / rl; camRight[1] = 0; camRight[2] = rz / rl;

  // up = cross(right, dir)
  camUp[0] = camRight[1] * camDir[2] - camRight[2] * camDir[1];
  camUp[1] = camRight[2] * camDir[0] - camRight[0] * camDir[2];
  camUp[2] = camRight[0] * camDir[1] - camRight[1] * camDir[0];

  // Flipped gravity rolls the view a half turn, so the sky is below and the
  // island above you reads as the ground.
  const roll = gravityFlipped ? -1 : 1;
  camRight[0] *= roll; camRight[1] *= roll; camRight[2] *= roll;
  camUp[0] *= roll; camUp[1] *= roll; camUp[2] *= roll;

  camPos[0] = state.pos[0];
  camPos[1] = state.pos[1] + EYE;
  camPos[2] = state.pos[2];
}

/* ---------------------------------------------------------------- *
 *  Collision and movement
 * ---------------------------------------------------------------- */

function blockCollides(px, py, pz) {
  const x0 = Math.floor(px - P_HALF), x1 = Math.floor(px + P_HALF - 1e-6);
  const y0 = Math.floor(py + 1e-6), y1 = Math.floor(py + P_HEIGHT - 1e-6);
  const z0 = Math.floor(pz - P_HALF), z1 = Math.floor(pz + P_HALF - 1e-6);
  for (let y = y0; y <= y1; y++) {
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        if (x < 0 || x >= WORLD_SIZE || z < 0 || z >= WORLD_SIZE) return true;
        if (y < 0) return true;
        const id = getBlock(x, y, z);
        if (id !== AIR && id !== WATER) return true;
      }
    }
  }
  return false;
}

function moveAxis(axis, delta) {
  if (delta === 0) return;
  const p = state.pos;
  p[axis] += delta;

  if (!blockCollides(p[0], p[1], p[2])) return;

  if (axis === 0) {
    if (delta > 0) p[0] = Math.floor(p[0] + P_HALF) - P_HALF - 1e-4;
    else p[0] = Math.floor(p[0] - P_HALF) + 1 + P_HALF + 1e-4;
    state.vel[0] = 0;
  } else if (axis === 1) {
    // Ground is whatever surface gravity pushes the player into: the floor
    // normally, a ceiling once it is flipped.
    if (delta > 0) {
      p[1] = Math.floor(p[1] + P_HEIGHT) - P_HEIGHT - 1e-4;
      if (gravityFlipped) state.onGround = true;
    } else {
      p[1] = Math.floor(p[1]) + 1 + 1e-4;
      if (!gravityFlipped) state.onGround = true;
    }
    state.vel[1] = 0;
  } else {
    if (delta > 0) p[2] = Math.floor(p[2] + P_HALF) - P_HALF - 1e-4;
    else p[2] = Math.floor(p[2] - P_HALF) + 1 + P_HALF + 1e-4;
    state.vel[2] = 0;
  }
}

function isWaterAt(x, y, z) {
  return getBlock(Math.floor(x), Math.floor(y), Math.floor(z)) === WATER;
}

const gravitySign = () => (gravityFlipped ? -1 : 1);

export function updatePlayer(dt, keys) {
  const p = state.pos, v = state.vel;
  const g = gravitySign();

  const feetWater = isWaterAt(p[0], p[1] + 0.4, p[2]);
  const headWater = isWaterAt(p[0], p[1] + EYE, p[2]);
  state.inWater = feetWater;

  // Movement direction from yaw.
  const ix = (keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0);
  const iz = (keys.KeyW ? 1 : 0) - (keys.KeyS ? 1 : 0);

  const fx = -Math.sin(camera.yaw), fz = -Math.cos(camera.yaw);
  const rx = Math.cos(camera.yaw), rz = -Math.sin(camera.yaw);

  let wx = fx * iz + rx * ix;
  let wz = fz * iz + rz * ix;
  const wl = Math.hypot(wx, wz);
  if (wl > 0) { wx /= wl; wz /= wl; }

  const sprinting = (keys.ShiftLeft || keys.ShiftRight) && iz > 0;
  let speed = sprinting ? SPRINT : WALK;
  if (feetWater) speed *= 0.62;

  const respond = state.onGround ? 16 : (feetWater ? 6 : 4.5);
  const blend = 1 - Math.exp(-respond * dt);

  v[0] += (wx * speed - v[0]) * blend;
  v[2] += (wz * speed - v[2]) * blend;

  // Vertical motion: gravity pulls down, or up once it is flipped.
  if (feetWater) {
    v[1] -= GRAVITY * 0.28 * g * dt;
    v[1] = g > 0 ? Math.max(v[1], -3.2) : Math.min(v[1], 3.2);
    if (keys.Space) v[1] = 4.2 * g;
  } else {
    v[1] -= GRAVITY * g * dt;
    v[1] = clamp(v[1], -60, 60);
    if (keys.Space && state.onGround) {
      // Jumping always pushes away from the surface you stand on.
      v[1] = JUMP * g;
      state.onGround = false;
    }
  }

  const impactSpeed = Math.abs(v[1]);
  const fallingWithGravity = v[1] * g < 0;

  // Integrate, resolving one axis at a time.
  state.onGround = false;
  moveAxis(0, v[0] * dt);
  moveAxis(1, v[1] * dt);
  if (state.onGround && fallingWithGravity) land(impactSpeed);
  moveAxis(2, v[2] * dt);

  // Keep the player inside the world; with gravity up the sky is the floor.
  p[0] = clamp(p[0], P_HALF + 0.001, WORLD_SIZE - P_HALF - 0.001);
  p[2] = clamp(p[2], P_HALF + 0.001, WORLD_SIZE - P_HALF - 0.001);
  if (g < 0) {
    const ceiling = WORLD_HEIGHT - P_HEIGHT - 0.02;
    if (p[1] > ceiling) {
      p[1] = ceiling;
      if (v[1] > 0) v[1] = 0;
      state.onGround = true;
    }
  }

  gravityCooldown = Math.max(0, gravityCooldown - dt);
  document.body.classList.toggle('underwater', headWater);

  updateFields(dt);
}

/* ---------------------------------------------------------------- *
 *  Reverse-gravity crystal fields
 * ---------------------------------------------------------------- */

function updateFields(dt) {
  for (const field of fields) {
    field.timer -= dt;
    field.pulse = Math.max(0, field.pulse - dt * 1.4);
    if (field.timer > 0) continue;

    field.timer += field.period;
    field.pulse = 1;
    emit('fieldPulse', field);

    // The pulse flips gravity for everyone inside the field's radius.
    if (fieldAt(state.pos[0], state.pos[1] + P_HEIGHT / 2, state.pos[2]) === field) {
      setGravity(!gravityFlipped);
    }
  }
}

/* ---------------------------------------------------------------- *
 *  Gravity, damage and death
 * ---------------------------------------------------------------- */

export function setGravity(flipped) {
  if (gravityFlipped === flipped) return;
  gravityFlipped = flipped;
  state.onGround = false;
  state.vel[1] *= 0.3;
  gravityCooldown = 0.4;
  document.body.classList.toggle('flipped', gravityFlipped);
  emit('flip');
  emit('change');
}

function land(impactSpeed) {
  if (game.dead || impactSpeed <= SAFE_FALL) return;

  const damage = Math.round((impactSpeed - SAFE_FALL) * FALL_DAMAGE);
  if (damage <= 0) return;
  game.health = Math.max(0, game.health - damage);
  emit('damage', damage);
  emit('change');
  if (game.health <= 0) die();
}

function die() {
  if (game.dead) return;
  game.dead = true;
  emit('death');
  emit('change');
}

/* ---------------------------------------------------------------- *
 *  Editing blocks
 * ---------------------------------------------------------------- */

function intersectsPlayer(bx, by, bz) {
  const p = state.pos;
  return (bx + 1 > p[0] - P_HALF && bx < p[0] + P_HALF &&
          by + 1 > p[1] && by < p[1] + P_HEIGHT &&
          bz + 1 > p[2] - P_HALF && bz < p[2] + P_HALF);
}

export function breakBlock() {
  if (game.dead) return;
  const target = raycast(camPos[0], camPos[1], camPos[2], camDir[0], camDir[1], camDir[2], REACH);
  if (!target) return;
  const id = getBlock(target.x, target.y, target.z);
  if (id === AIR || id === WATER) return;
  setBlock(target.x, target.y, target.z, AIR);

  game.mined++;
  emit('mine', id);

  if (id === CRYSTAL) {
    // A reverse-gravity crystal turns the world over as it shatters.
    game.crystals++;
    const found = crystals.findIndex((c) => c[0] === target.x && c[1] === target.y && c[2] === target.z);
    if (found >= 0) crystals.splice(found, 1);
    setGravity(!gravityFlipped);
  }
  emit('change');
}

export function placeBlock() {
  if (game.dead) return;
  const target = raycast(camPos[0], camPos[1], camPos[2], camDir[0], camDir[1], camDir[2], REACH);
  if (!target) return;

  const x = target.x + target.nx;
  const y = target.y + target.ny;
  const z = target.z + target.nz;

  if (x < 0 || x >= WORLD_SIZE || z < 0 || z >= WORLD_SIZE || y < 0 || y >= WORLD_HEIGHT) return;
  const existing = getBlock(x, y, z);
  if (existing !== AIR && existing !== WATER) return;
  if (intersectsPlayer(x, y, z)) return;

  setBlock(x, y, z, HOTBAR[selected]);
  emit('place', HOTBAR[selected]);
  emit('change');
}

/* ---------------------------------------------------------------- *
 *  Diagnostics/helpers for shot staging
 * ---------------------------------------------------------------- */

export function nearestIsland() {
  return islands.reduce((a, b) => (b.radius > a.radius ? b : a), islands[0]);
}

export function eyePos() {
  return [state.pos[0], state.pos[1] + EYE, state.pos[2]];
}
