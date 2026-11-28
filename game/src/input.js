// Skyfall Blocks — keyboard, mouse and pointer lock. It translates input into
// player camera changes, gravity flips, block edits and hotbar selection, and
// toggles the `playing` body class the CSS uses to hide the title card.

import { clamp } from './config.js';
import {
  breakBlock, camera, game, isFlipped, placeBlock, selectBlock, selected, setGravity,
} from './player.js';
import { showTitle } from './hud.js';
import { unlockAudio } from './sound.js';

export const keys = Object.create(null);
export const mouse = [false, false];

let canvas = null;
let locked = false;
let restartHook = () => {};

export const isLocked = () => locked;

export function initInput(canvasEl, { onRestart }) {
  canvas = canvasEl;
  restartHook = onRestart || restartHook;

  window.addEventListener('keydown', (e) => {
    unlockAudio();
    keys[e.code] = true;
    if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
    if (e.code >= 'Digit1' && e.code <= 'Digit6') {
      selectBlock(Number(e.code.slice(5)) - 1);
    }
    const playing = document.body.classList.contains('playing');
    if (e.code === 'KeyG' && !e.repeat && playing && !game.dead) {
      setGravity(!isFlipped());
    }
    if (e.code === 'KeyR' && !e.repeat && (playing || game.dead)) {
      restartHook();
    }
  });

  window.addEventListener('keyup', (e) => {
    keys[e.code] = false;
  });

  window.addEventListener('blur', () => {
    for (const k in keys) keys[k] = false;
    mouse[0] = mouse[1] = false;
  });

  window.addEventListener('pointerdown', unlockAudio, { passive: true });

  canvasEl.addEventListener('mousedown', (e) => {
    if (!locked) return;
    if (e.button === 0) { mouse[0] = true; breakBlock(); }
    if (e.button === 2) { mouse[1] = true; placeBlock(); }
  });

  window.addEventListener('mouseup', (e) => {
    if (e.button === 0) mouse[0] = false;
    if (e.button === 2) mouse[1] = false;
  });

  window.addEventListener('contextmenu', (e) => e.preventDefault());

  window.addEventListener('wheel', (e) => {
    if (!locked) return;
    e.preventDefault();
    selectBlock(selected + (e.deltaY > 0 ? 1 : -1));
  }, { passive: false });

  document.addEventListener('mousemove', (e) => {
    if (!locked) return;
    const sensitivity = 0.0022;
    // An upside-down head pans the other way.
    const flip = isFlipped() ? -1 : 1;
    camera.yaw -= e.movementX * sensitivity * flip;
    camera.pitch -= e.movementY * sensitivity * flip;
    const limit = Math.PI / 2 - 0.012;
    camera.pitch = clamp(camera.pitch, -limit, limit);
    if (camera.yaw > Math.PI) camera.yaw -= Math.PI * 2;
    if (camera.yaw < -Math.PI) camera.yaw += Math.PI * 2;
  });

  canvasEl.addEventListener('click', () => { if (!game.dead) requestLock(); });

  document.addEventListener('pointerlockchange', () => {
    locked = document.pointerLockElement === canvas;
    document.body.classList.toggle('playing', locked);
    if (!locked) {
      mouse[0] = mouse[1] = false;
      for (const k in keys) keys[k] = false;
      if (!game.dead) showTitle();
    }
  });
}

export function requestLock() {
  if (locked || !canvas) return;
  const result = canvas.requestPointerLock();
  if (result && typeof result.catch === 'function') result.catch(() => {});
}

export function resetInputState() {
  for (const k in keys) keys[k] = false;
  mouse[0] = mouse[1] = false;
}
