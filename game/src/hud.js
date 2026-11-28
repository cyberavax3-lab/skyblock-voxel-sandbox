// Skyfall Blocks — the HUD layer: score/health/gravity/crystal-field readouts, the
// hotbar, the debug line, screen flashes and the title/death cards. It reads player
// and world state and listens to the player's events; it never runs the game.

import { BLOCKS, HOTBAR, MAX_HEALTH, REACH, clamp } from './config.js';
import { raycast, fieldAt, getBlock } from './world.js';
import {
  camDir, camPos, crystalTotal, game, isFlipped, on, selectBlock, selected, state,
} from './player.js';
import { atlasDataURL, getTriangleCount } from './render.js';

let hotbarEl, debugEl, overlayEl, titleScreenEl, deadScreenEl, playButton, restartButton;
let minedEl, crystalsEl, gravEl, hpBarEl, deadMinedEl, flashEl, fieldEl;

export function initHud({ onPlay, onRestart }) {
  hotbarEl = document.getElementById('hotbar');
  debugEl = document.getElementById('debug');
  overlayEl = document.getElementById('overlay');
  titleScreenEl = document.getElementById('titleScreen');
  deadScreenEl = document.getElementById('deadScreen');
  playButton = document.getElementById('play');
  restartButton = document.getElementById('restart');
  minedEl = document.getElementById('mined');
  crystalsEl = document.getElementById('crystals');
  gravEl = document.getElementById('grav');
  hpBarEl = document.getElementById('hpbar');
  deadMinedEl = document.getElementById('deadMined');
  flashEl = document.getElementById('flash');
  fieldEl = document.getElementById('field');

  buildHotbar();
  updateHud();

  on('change', updateHud);
  on('flip', () => flash('flip'));
  on('damage', () => flash('hurt'));
  on('death', showDeath);

  playButton.addEventListener('click', () => onPlay());
  restartButton.addEventListener('click', () => onRestart());
}

export function updateHud() {
  if (!minedEl) return;
  minedEl.textContent = String(game.mined);
  crystalsEl.textContent = `${game.crystals} / ${crystalTotal}`;
  gravEl.textContent = isFlipped() ? 'UP' : 'DOWN';
  gravEl.classList.toggle('up', isFlipped());

  const pct = clamp(game.health / MAX_HEALTH, 0, 1) * 100;
  hpBarEl.style.width = pct + '%';
  hpBarEl.className = pct > 55 ? '' : (pct > 25 ? 'warn' : 'hurt');

  // Reverse-gravity field status: which field the player stands in and how long
  // until its next pulse.
  if (fieldEl) {
    const field = fieldAt(state.pos[0], state.pos[1] + 0.9, state.pos[2]);
    fieldEl.textContent = field
      ? `PULSE ${Math.max(0, field.timer).toFixed(1)}s`
      : '—';
    fieldEl.classList.toggle('up', !!field);
  }

  const slots = hotbarEl ? [...hotbarEl.children] : [];
  slots.forEach((el, i) => el.classList.toggle('active', i === selected));
}

export function flash(kind) {
  if (!flashEl) return;
  flashEl.className = '';
  void flashEl.offsetWidth;   // restart the CSS animation
  flashEl.className = kind;
}

function buildHotbar() {
  const atlasUrl = atlasDataURL();
  hotbarEl.innerHTML = '';
  HOTBAR.forEach((id, index) => {
    const block = BLOCKS[id];
    const slot = document.createElement('div');
    slot.className = 'slot' + (index === selected ? ' active' : '');

    const icon = document.createElement('div');
    icon.className = 'icon';
    icon.style.setProperty('--atlas', `url(${atlasUrl})`);
    const col = block.icon % 4;
    const row = Math.floor(block.icon / 4);
    icon.style.backgroundPosition = `${(col / 3) * 100}% ${(row / 3) * 100}%`;

    const num = document.createElement('div');
    num.className = 'num';
    num.textContent = String(index + 1);

    const label = document.createElement('div');
    label.className = 'label';
    label.textContent = block.name;

    slot.append(icon, num, label);
    slot.addEventListener('click', () => selectSlot(index));
    hotbarEl.appendChild(slot);
  });
}

export function selectSlot(index) {
  selectBlock(index);
}

export function updateDebug(fps) {
  if (!debugEl) return;
  const looking = raycast(camPos[0], camPos[1], camPos[2], camDir[0], camDir[1], camDir[2], REACH);
  const targetName = looking ? (BLOCKS[getBlock(looking.x, looking.y, looking.z)] || {}).name : 'sky';
  const p = state.pos;
  debugEl.textContent =
    `${fps.toFixed(0).padStart(3, ' ')} fps   ${getTriangleCount().toLocaleString('en-US')} tris\n` +
    `x ${p[0].toFixed(1)}  y ${p[1].toFixed(1)}  z ${p[2].toFixed(1)}  ·  gravity ${isFlipped() ? 'up' : 'down'}\n` +
    `holding ${BLOCKS[HOTBAR[selected]].name}  ·  looking at ${targetName}`;
}

export function showTitle() {
  if (!titleScreenEl) return;
  titleScreenEl.hidden = false;
  deadScreenEl.hidden = true;
}

export function showDeath() {
  deadMinedEl.textContent = String(game.mined);
  titleScreenEl.hidden = true;
  deadScreenEl.hidden = false;
  document.body.classList.remove('playing');
  if (document.pointerLockElement) document.exitPointerLock();
}

export function setOverlayClickable(clickable) {
  if (overlayEl) overlayEl.style.pointerEvents = clickable ? 'auto' : 'none';
}
