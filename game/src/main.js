// Skyfall Blocks — the entry module: builds the world, wires the modules together
// and runs the frame loop. Boot order matters: GL first, then terrain, then meshes,
// then the player and the HUD, then the optional screenshot pose.

import { REACH, SEED } from './config.js';
import { crystals, fields, generateWorld, getBlock, islands, raycast } from './world.js';
import {
  draw, getChunkCount, getTriangleCount, initRenderer, rebuildAll, resize,
} from './render.js';
import {
  breakBlock, camDir, camPos, camera, crystalTotal, game, isFlipped, on, placeBlock, resetRun,
  selectBlock, selected, setCrystalTotal, setGravity, spawnPlayer, state,
  updateCameraVectors, updatePlayer,
} from './player.js';
import { initInput, isLocked, keys, mouse, requestLock } from './input.js';
import {
  flash, initHud, setOverlayClickable, showTitle, updateDebug, updateHud,
} from './hud.js';
import { applyShot, shotId } from './shots.js';
import { play as playSound } from './sound.js';

const canvas = document.getElementById('gl');

/* ---------------------------------------------------------------- *
 *  Restart: a fresh world with a new seed, keeping the run count.
 * ---------------------------------------------------------------- */

function restart() {
  resetRun();
  generateWorld(SEED + game.runs * 7919);
  setCrystalTotal(crystals.length);
  rebuildAll();
  spawnPlayer();
  updateCameraVectors();
  document.body.classList.remove('flipped', 'underwater');
  showTitle();
  updateHud();
  flash('flip');
  requestLock();
}

/* ---------------------------------------------------------------- *
 *  Frame loop
 * ---------------------------------------------------------------- */

let lastTime = performance.now();
let fpsAccum = 0, fpsFrames = 0, fps = 0, debugTimer = 0;
let breakTimer = 0, placeTimer = 0;
let shotFrames = 0;
const shot = shotId();

function frame(now) {
  const rawDt = (now - lastTime) / 1000;
  lastTime = now;
  const dt = Math.min(rawDt, 0.05);

  resize();

  if (!game.dead && !state.frozen) updatePlayer(dt, keys);
  updateCameraVectors();

  // Hold-to-repeat for digging and building.
  breakTimer -= dt;
  placeTimer -= dt;
  if (mouse[0] && breakTimer <= 0 && !state.frozen) { breakBlock(); breakTimer = 0.22; }
  if (mouse[1] && placeTimer <= 0 && !state.frozen) { placeBlock(); placeTimer = 0.22; }

  draw();

  if (shot) {
    shotFrames++;
    if (shotFrames >= 4) window.__shotReady = true;
  }

  // HUD counters.
  fpsAccum += rawDt;
  fpsFrames++;
  debugTimer += rawDt;
  if (fpsAccum >= 0.4) {
    fps = fpsFrames / fpsAccum;
    fpsAccum = 0;
    fpsFrames = 0;
  }
  if (debugTimer >= 0.2) {
    debugTimer = 0;
    updateDebug(fps);
  }

  requestAnimationFrame(frame);
}

/* ---------------------------------------------------------------- *
 *  Boot
 * ---------------------------------------------------------------- */

function boot() {
  if (!initRenderer()) return;

  generateWorld(SEED);
  rebuildAll();
  setCrystalTotal(crystals.length);
  spawnPlayer();
  updateCameraVectors();

  initHud({
    onPlay: () => { if (game.dead) restart(); else requestLock(); },
    onRestart: restart,
  });
  initInput(canvas, { onRestart: restart });

  on('mine', () => playSound('mine'));
  on('place', () => playSound('place'));
  on('flip', () => playSound('flip'));
  on('damage', () => playSound('damage'));
  on('death', () => playSound('damage'));

  if (shot) {
    applyShot();
    if (shot !== '1') setOverlayClickable(false);
  }

  updateHud();
  resize();
  requestAnimationFrame((t) => {
    lastTime = t;
    frame(t);
  });
}

/* ---------------------------------------------------------------- *
 *  Diagnostic hook (used by the smoke test and screenshot script).
 * ---------------------------------------------------------------- */

window.__skyblock = {
  blockAt: (x, y, z) => getBlock(x, y, z),
  breakBlock: () => breakBlock(),
  placeBlock: () => placeBlock(),
  selectSlot: (i) => selectBlock(i),
  setCam: (yaw, pitch) => { camera.yaw = yaw; camera.pitch = pitch; updateCameraVectors(); },
  teleport: (x, y, z) => {
    state.pos[0] = x; state.pos[1] = y; state.pos[2] = z;
    state.vel[0] = state.vel[1] = state.vel[2] = 0;
    updateCameraVectors();
  },
  flipGravity: (on) => setGravity(on === undefined ? !isFlipped() : !!on),
  islands: () => islands.map((i) => ({ ...i })),
  fields: () => fields,
  pick: () => {
    const h = raycast(camPos[0], camPos[1], camPos[2], camDir[0], camDir[1], camDir[2], REACH);
    return h ? { x: h.x, y: h.y, z: h.z, nx: h.nx, ny: h.ny, nz: h.nz, id: getBlock(h.x, h.y, h.z) } : null;
  },
  get stats() {
    return {
      triangles: getTriangleCount(),
      chunks: getChunkCount(),
      playerPos: state.pos.slice(),
      onGround: state.onGround,
      inWater: state.inWater,
      locked: isLocked(),
      fps,
      health: game.health,
      mined: game.mined,
      crystalsMined: game.crystals,
      crystalTotal,
      dead: game.dead,
      gravityFlipped: isFlipped(),
      yaw: camera.yaw,
      pitch: camera.pitch,
      selected,
    };
  },
};

boot();
