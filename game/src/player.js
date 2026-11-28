// Skyfall Blocks — the player.
//
// Movement in a world where "down" is a switch: acceleration on the ground and
// in the air, sprinting, buoyant swimming, a jump that forgives a late press
// (jump buffering) and an early one (coyote time), fall damage measured from
// impact speed, a smoothed head bob, camera basis maths, block editing and the
// crystal fields that flip gravity on their own clock.
//
// This module touches the DOM only to toggle the `underwater` and `flipped`
// body classes; everything else is reported through its event bus.

import {
  AIR, CACTUS, CRYSTAL, EYE, FALL_DAMAGE, GRAVITY, GRASS, HOTBAR, JUMP, LEAVES, LOG,
  MAX_HEALTH, P_HALF, P_HEIGHT, REACH, SAFE_FALL, SEA_LEVEL, SPRINT, WALK, WATER,
  WORLD_HEIGHT, WORLD_SIZE, COYOTE_TIME, JUMP_BUFFER, BOB_SMOOTHING, clamp,
} from './config.js';
import {
  crystals, fieldAt, fields, getBlock, heights, islands, raycast, setBlock,
} from './world.js';

/* ---------------------------------------------------------------- *
 *  Public state
 * ---------------------------------------------------------------- */

export const state = {
  pos: [WORLD_SIZE / 2, 0, WORLD_SIZE / 2],
  vel: [0, 0, 0],
  onGround: false,
  inWater: false,
  frozen: false,        // screenshot staging holds the player still
  sprint: false,
  bobPhase: 0,
  bobMix: 0,
  bobTime: 0,
  dip: 0,               // post-landing camera dip, decays to zero
  fov: 0,               // smoothed sprint FOV widening, in degrees
  airTime: 0,           // seconds since the last grounded frame
};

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

// Jump feel. `coyote` is the grace window after walking off a ledge; `jumpBuffer`
// holds a press made a moment before touching down.
let coyote = 0;
let jumpBuffer = 0;
let jumpWasDown = false;

export const isFlipped = () => gravityFlipped;

/* ---------------------------------------------------------------- *
 *  Events: 'change' | 'flip' | 'jump' | 'damage' | 'death'
 *          'mine' | 'place' | 'fieldPulse'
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

/** Fresh run counters; main.js regenerates the world right after this. */
export function resetRun() {
  game.dead = false;
  game.health = MAX_HEALTH;
  game.mined = 0;
  game.crystals = 0;
  game.runs++;
  gravityFlipped = false;
  gravityCooldown = 0;
  state.frozen = false;
  state.sprint = false;
  state.bobMix = 0;
  state.dip = 0;
  state.fov = 0;
  state.airTime = 0;
  coyote = 0;
  jumpBuffer = 0;
  jumpWasDown = false;
  camPos[1] = 0;
  emit('change');
}

/* ---------------------------------------------------------------- *
 *  Spawning
 * ---------------------------------------------------------------- */

/**
 * Prefer dry grass in a clearing near the map centre. If the seed grew desert
 * over the whole middle, fall back to any dry solid surface, and never start
 * inside water, a trunk or a cactus.
 */
export function spawnPlayer() {
  let spot = null;

  for (let radius = 2; radius <= 46 && !spot; radius += 2) {
    for (let a = 0; a < 24; a++) {
      const angle = (a / 24) * Math.PI * 2;
      const x = Math.round(WORLD_SIZE / 2 + Math.cos(angle) * radius);
      const z = Math.round(WORLD_SIZE / 2 + Math.sin(angle) * radius);
      if (x < 3 || z < 3 || x >= WORLD_SIZE - 3 || z >= WORLD_SIZE - 3) continue;

      const h = heights[z * WORLD_SIZE + x];
      if (h <= SEA_LEVEL + 1 || h > 42) continue;
      if (getBlock(x, h, z) !== GRASS) continue;

      let clear = true;
      for (let dx = -2; dx <= 2 && clear; dx++) {
        for (let dz = -2; dz <= 2 && clear; dz++) {
          for (let dy = 1; dy <= 6; dy++) {
            const b = getBlock(x + dx, h + dy, z + dz);
            if (b === LEAVES || b === LOG || b === CACTUS) { clear = false; break; }
          }
        }
      }
      if (clear) spot = [x + 0.5, h + 1.02, z + 0.5];
    }
  }

  if (!spot) {
    for (let radius = 2; radius <= 60 && !spot; radius += 2) {
      for (let a = 0; a < 16; a++) {
        const angle = (a / 16) * Math.PI * 2;
        const x = Math.round(WORLD_SIZE / 2 + Math.cos(angle) * radius);
        const z = Math.round(WORLD_SIZE / 2 + Math.sin(angle) * radius);
        if (x < 2 || z < 2 || x >= WORLD_SIZE - 2 || z >= WORLD_SIZE - 2) continue;
        for (let y = WORLD_HEIGHT - 8; y > SEA_LEVEL; y--) {
          const id = getBlock(x, y, z);
          if (id !== AIR && id !== WATER && id !== CACTUS) {
            spot = [x + 0.5, y + 1.02, z + 0.5];
            break;
          }
        }
      }
    }
  }
  if (!spot) spot = [WORLD_SIZE / 2 + 0.5, SEA_LEVEL + 8, WORLD_SIZE / 2 + 0.5];

  state.pos[0] = spot[0];
  state.pos[1] = spot[1];
  state.pos[2] = spot[2];
  state.vel[0] = state.vel[1] = state.vel[2] = 0;
  state.onGround = false;
  state.bobMix = 0;
  state.dip = 0;
  state.airTime = 0;

  // Face whichever direction has the longest open sight line.
  const eyeY = spot[1] + EYE;
  let bestYaw = camera.yaw, bestDist = -1;
  for (let i = 0; i < 32; i++) {
    const yaw = (i / 32) * Math.PI * 2;
    const found = raycast(spot[0], eyeY, spot[2],
      -Math.sin(yaw), -0.06, -Math.cos(yaw), 48);
    const dist = found ? found.dist : 48;
    if (dist > bestDist) { bestDist = dist; bestYaw = yaw; }
  }
  camera.yaw = bestYaw;
  camera.pitch = -0.06;
}

/* ---------------------------------------------------------------- *
 *  Camera
 * ---------------------------------------------------------------- */

/**
 * Rebuild the camera basis and the eye position. The eye rides on top of the
 * player box plus two view-only offsets: a two-frequency walk bob and a landing
 * dip. Both are smoothed so starting, stopping and stepping onto a ledge never
 * snap the view.
 */
export function updateCameraVectors() {
  const cp = Math.cos(camera.pitch), sp = Math.sin(camera.pitch);
  const cy = Math.cos(camera.yaw), sy = Math.sin(camera.yaw);

  camDir[0] = -sy * cp;
  camDir[1] = sp;
  camDir[2] = -cy * cp;

  // right = normalize(cross(dir, worldUp)), up = cross(right, dir).
  const rx = -camDir[2], rz = camDir[0];
  const rl = Math.hypot(rx, rz) || 1;
  camRight[0] = rx / rl; camRight[1] = 0; camRight[2] = rz / rl;

  camUp[0] = camRight[1] * camDir[2] - camRight[2] * camDir[1];
  camUp[1] = camRight[2] * camDir[0] - camRight[0] * camDir[2];
  camUp[2] = camRight[0] * camDir[1] - camRight[1] * camDir[0];

  // Inverted gravity rolls the whole view a half turn: the island overhead is
  // under your boots, and mouse panning follows it (input.js flips too).
  const flipRoll = gravityFlipped ? -1 : 1;
  camRight[0] *= flipRoll; camRight[1] *= flipRoll; camRight[2] *= flipRoll;
  camUp[0] *= flipRoll; camUp[1] *= flipRoll; camUp[2] *= flipRoll;

  // A tiny roll with each footfall tilts the horizon, then rights itself.
  const roll = Math.sin(state.bobPhase) * 0.012 * state.bobMix * flipRoll;
  rollBasis(roll);

  camPos[0] = state.pos[0];
  camPos[1] = state.pos[1] + EYE;
  camPos[2] = state.pos[2];

  if (!state.frozen) {
    // Two-frequency vertical bob, one-frequency lateral sway, and a breath of
    // idle motion when standing still.
    const idle = Math.sin(state.bobTime * 1.7) * 0.0055 * (1 - state.bobMix);
    const bobY = Math.sin(state.bobPhase * 2) * 0.050 * state.bobMix;
    const bobX = Math.cos(state.bobPhase) * 0.032 * state.bobMix;
    camPos[0] += camRight[0] * bobX + camUp[0] * (bobY + idle);
    camPos[1] += camRight[1] * bobX + camUp[1] * (bobY + idle) - state.dip;
    camPos[2] += camRight[2] * bobX + camUp[2] * (bobY + idle);
  }
}

/** Rotate the camera's right/up axes about the view direction. */
function rollBasis(angle) {
  if (!angle) return;
  const c = Math.cos(angle), s = Math.sin(angle);
  const r0 = camRight[0], r1 = camRight[1], r2 = camRight[2];
  const u0 = camUp[0], u1 = camUp[1], u2 = camUp[2];
  camRight[0] = r0 * c + u0 * s;
  camRight[1] = r1 * c + u1 * s;
  camRight[2] = r2 * c + u2 * s;
  camUp[0] = u0 * c - r0 * s;
  camUp[1] = u1 * c - r1 * s;
  camUp[2] = u2 * c - r2 * s;
}

/** Base field of view plus the smoothed sprint widening. */
export function getFov() {
  return 72 + state.fov + (state.inWater ? -2 : 0);
}

/* ---------------------------------------------------------------- *
 *  Collision primitives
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

/**
 * Move along one axis and push out of the first solid cell. The surface gravity
 * presses you into is the floor normally, the ceiling once it is inverted.
 */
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

/* ---------------------------------------------------------------- *
 *  Frame update
 * ---------------------------------------------------------------- */

export function updatePlayer(dt, keys) {
  const p = state.pos, v = state.vel;
  const g = gravitySign();

  const feetWater = isWaterAt(p[0], p[1] + 0.4, p[2]);
  const headWater = isWaterAt(p[0], p[1] + EYE, p[2]);
  state.inWater = feetWater;

  // Horizontal input in yaw space, normalised so diagonals are not faster.
  const ix = (keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0);
  const iz = (keys.KeyW ? 1 : 0) - (keys.KeyS ? 1 : 0);

  const fx = -Math.sin(camera.yaw), fz = -Math.cos(camera.yaw);
  const rx = Math.cos(camera.yaw), rz = -Math.sin(camera.yaw);

  let wx = fx * iz + rx * ix;
  let wz = fz * iz + rz * ix;
  const wl = Math.hypot(wx, wz);
  if (wl > 0) { wx /= wl; wz /= wl; }

  // Sprint needs a forward push (W) and dry feet; strafing alone will not do.
  state.sprint = !!(keys.ShiftLeft || keys.ShiftRight) && iz > 0 && !feetWater && !state.frozen;

  let speed = state.sprint ? SPRINT : WALK;
  if (feetWater) speed *= 0.62;
  if (state.frozen) speed = 0;

  const response = state.onGround ? 16 : (feetWater ? 5.5 : 3.6);
  const blend = 1 - Math.exp(-response * dt);
  v[0] += (wx * speed - v[0]) * blend;
  v[2] += (wz * speed - v[2]) * blend;

  // Jump input: only the press edge counts, it is remembered for JUMP_BUFFER
  // seconds, and it is honoured from the ground or from the coyote window just
  // after the ground disappears under you.
  const jumpDown = !!keys.Space;
  const jumpPressed = jumpDown && !jumpWasDown;
  jumpWasDown = jumpDown;

  jumpBuffer = jumpPressed ? JUMP_BUFFER : Math.max(0, jumpBuffer - dt);
  coyote = state.onGround ? COYOTE_TIME : Math.max(0, coyote - dt);

  if (feetWater) {
    // Buoyant swimming: hold Space to paddle toward the surface.
    v[1] -= GRAVITY * 0.26 * g * dt;
    v[1] = g > 0 ? Math.max(v[1], -3.0) : Math.min(v[1], 3.0);
    if (jumpDown) v[1] = clamp(v[1] + 16 * g * dt, -3.4, 3.4);
    state.airTime = 0;
  } else {
    v[1] -= GRAVITY * g * dt;
    v[1] = clamp(v[1], -58, 58);

    if (jumpBuffer > 0 && (state.onGround || coyote > 0) && gravityCooldown <= 0) {
      v[1] = JUMP * g;
      state.onGround = false;
      coyote = 0;
      jumpBuffer = 0;
      emit('jump');
    }
  }

  const impactSpeed = Math.abs(v[1]);
  const fallingWithGravity = v[1] * g < 0;

  // Integrate one axis at a time so a blocked axis never steals the others.
  state.onGround = false;
  moveAxis(0, v[0] * dt);
  moveAxis(1, v[1] * dt);
  if (state.onGround && fallingWithGravity) land(impactSpeed);
  moveAxis(2, v[2] * dt);

  state.airTime = state.onGround ? 0 : state.airTime + dt;

  // Keep the player inside the map; with gravity up, the sky is a floor.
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

  // Head bob advances with distance travelled, not wall-clock time, so the
  // stride stays the same at walk and sprint speed. The amplitude eases in and
  // out with BOB_SMOOTHING so stopping does not snap the camera back.
  const groundSpeed = Math.hypot(v[0], v[2]);
  state.bobTime += dt;
  if (state.onGround && !feetWater && groundSpeed > 0.5 && !state.frozen) {
    state.bobPhase += groundSpeed * dt * 1.72;
  }

  const bobTarget = state.onGround && !feetWater && groundSpeed > 0.6 && !state.frozen
    ? Math.min(1, groundSpeed / WALK) * (state.sprint ? 1.22 : 1)
    : 0;
  state.bobMix += (bobTarget - state.bobMix) * (1 - Math.exp(-BOB_SMOOTHING * dt));
  state.dip = Math.max(0, state.dip - dt * 0.9);

  // Sprint widens the view a touch; ease it so it is a lean, not a zoom punch.
  const fovTarget = state.sprint ? 4.5 : 0;
  state.fov += (fovTarget - state.fov) * (1 - Math.exp(-6 * dt));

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

    if (fieldAt(state.pos[0], state.pos[1] + P_HEIGHT / 2, state.pos[2]) === field) {
      setGravity(!gravityFlipped);
    }
  }
}

/* ---------------------------------------------------------------- *
 *  Gravity, fall damage and death
 * ---------------------------------------------------------------- */

export function setGravity(flipped) {
  if (gravityFlipped === flipped) return;
  gravityFlipped = flipped;
  state.onGround = false;
  state.vel[1] *= 0.3;
  state.bobMix = 0;
  coyote = 0;
  jumpBuffer = 0;
  gravityCooldown = 0.4;
  document.body.classList.toggle('flipped', gravityFlipped);
  emit('flip');
  emit('change');
}

/**
 * Fall damage is driven by the impact speed above SAFE_FALL, curved upward so a
 * short drop stings and a long one ends the run. Every landing gives a small
 * camera dip; water absorbs the entire hit and turns it into a splash.
 */
function land(impactSpeed) {
  if (game.dead) return;

  const p = state.pos;
  const cushioned = isWaterAt(p[0], p[1] + 0.3, p[2]) || isWaterAt(p[0], p[1] + 1.1, p[2]);
  const excess = impactSpeed - SAFE_FALL;

  if (excess <= 0) {
    // A normal step-down still flexes the knees a little.
    state.dip = Math.max(state.dip, Math.min(0.035, impactSpeed * 0.0012));
    return;
  }

  state.dip = Math.min(0.30, state.dip + (cushioned ? 0.04 : 0.06 + excess * 0.0026));
  if (cushioned) return;

  const damage = Math.round(Math.pow(excess, 1.28) * FALL_DAMAGE * 0.52 + 2);
  if (damage <= 0) return;

  game.health = Math.max(0, game.health - damage);
  emit('damage', damage);
  emit('change');
  if (game.health <= 0) die();
}

function die() {
  if (game.dead) return;
  game.dead = true;
  state.sprint = false;
  state.bobMix = 0;
  state.fov = 0;
  emit('death');
  emit('change');
}

/* ---------------------------------------------------------------- *
 *  Block editing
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
 *  Helpers for screenshot staging
 * ---------------------------------------------------------------- */

export function nearestIsland() {
  if (islands.length === 0) return null;
  return islands.reduce((a, b) => (b.radius > a.radius ? b : a), islands[0]);
}

export function eyePos() {
  return [state.pos[0], state.pos[1] + EYE, state.pos[2]];
}
