// Skyfall Blocks — shared tuning: world size, block table, physics, noise helpers.
// Every other module imports from here; this one imports nothing.

export const CHUNK_X = 16, CHUNK_Z = 16;
export const WORLD_CHUNKS = 8;
export const WORLD_SIZE = CHUNK_X * WORLD_CHUNKS;      // 128 blocks wide
export const WORLD_HEIGHT = 64;
export const SEA_LEVEL = 20;

export const AIR = 0, GRASS = 1, DIRT = 2, STONE = 3, SAND = 4, LOG = 5, LEAVES = 6, WATER = 7, CRYSTAL = 8, CACTUS = 9;

export const BLOCKS = [];
BLOCKS[GRASS]  = { name: 'Grass',  tiles: [1, 1, 0, 2, 1, 1], icon: 1 };
BLOCKS[DIRT]   = { name: 'Dirt',   tiles: [2, 2, 2, 2, 2, 2], icon: 2 };
BLOCKS[STONE]  = { name: 'Stone',  tiles: [3, 3, 3, 3, 3, 3], icon: 3 };
BLOCKS[SAND]   = { name: 'Sand',   tiles: [4, 4, 4, 4, 4, 4], icon: 4 };
BLOCKS[LOG]    = { name: 'Wood',   tiles: [5, 5, 6, 6, 5, 5], icon: 5 };
BLOCKS[LEAVES] = { name: 'Leaves', tiles: [7, 7, 7, 7, 7, 7], icon: 7 };
BLOCKS[WATER]  = { name: 'Water',  tiles: [8, 8, 8, 8, 8, 8], icon: 8 };
BLOCKS[CRYSTAL] = { name: 'Crystal', tiles: [9, 9, 9, 9, 9, 9], icon: 9 };
BLOCKS[CACTUS] = { name: 'Cactus',  tiles: [10, 10, 10, 10, 10, 10], icon: 10 };

export const HOTBAR = [GRASS, DIRT, STONE, SAND, LOG, CRYSTAL];

// Face table: +X, -X, +Y, -Y, +Z, -Z.
// n = outward normal, u/v = in-plane axes with u x v == n, uv = corner coords.
export const FACES = [
  { n: [ 1, 0, 0], u: [0, 1, 0], v: [0, 0, 1], shade: 0.80, uv: [[0, 1], [0, 0], [1, 0], [1, 1]] },
  { n: [-1, 0, 0], u: [0, 0, 1], v: [0, 1, 0], shade: 0.68, uv: [[0, 1], [1, 1], [1, 0], [0, 0]] },
  { n: [ 0, 1, 0], u: [0, 0, 1], v: [1, 0, 0], shade: 1.00, uv: [[0, 0], [1, 0], [1, 1], [0, 1]] },
  { n: [ 0,-1, 0], u: [1, 0, 0], v: [0, 0, 1], shade: 0.48, uv: [[0, 0], [1, 0], [1, 1], [0, 1]] },
  { n: [ 0, 0, 1], u: [1, 0, 0], v: [0, 1, 0], shade: 0.90, uv: [[0, 1], [1, 1], [1, 0], [0, 0]] },
  { n: [ 0, 0,-1], u: [0, 1, 0], v: [1, 0, 0], shade: 0.74, uv: [[0, 1], [0, 0], [1, 0], [1, 1]] },
];

export const AO_LUT = [0.50, 0.72, 0.87, 1.0];

// The texture atlas is a 4 x 4 grid of 16-pixel tiles, painted at load time.
export const ATLAS_TILES = 4, ATLAS_PIXELS = 16;

// Player dimensions.
export const P_HALF = 0.30, P_HEIGHT = 1.75, EYE = 1.62;
export const GRAVITY = 30, JUMP = 9.2, WALK = 4.6, SPRINT = 6.9, REACH = 6.0;

// The twist: everything above SKY_ZONE belongs to the sky islands, where gravity
// can be turned around. Fall speed past SAFE_FALL costs health on landing.
export const SKY_ZONE = 30;
export const SAFE_FALL = 18, FALL_DAMAGE = 2.4, MAX_HEALTH = 100;

// Movement feel: a short grace window after stepping off a ledge still counts as
// a jump (coyote time), and a jump pressed just before landing is remembered.
export const COYOTE_TIME = 0.13;
export const JUMP_BUFFER = 0.12;
export const BOB_SMOOTHING = 9.0;
export const CRYSTAL_POINTS = 5;

// Reverse-gravity crystal fields: a ring of crystals under a sky island that
// pulses every FIELD_PERIOD seconds and flips gravity for whoever is inside it.
export const FIELD_PERIOD = 15;
export const FIELD_MIN_RADIUS = 18;
export const FIELD_FIRST_PULSE = 5;

export const SEED = 20261128;

/* ---------------------------------------------------------------- *
 *  Small helpers
 * ---------------------------------------------------------------- */

export const clamp = (v, a, b) => v < a ? a : (v > b ? b : v);

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hash2i(x, z, seed) {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(z | 0, 668265263) ^ Math.imul(seed | 0, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function valueNoise(x, z, seed) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz);
  const a = hash2i(ix, iz, seed), b = hash2i(ix + 1, iz, seed);
  const c = hash2i(ix, iz + 1, seed), d = hash2i(ix + 1, iz + 1, seed);
  return (a * (1 - ux) + b * ux) * (1 - uz) + (c * (1 - ux) + d * ux) * uz;
}

export function fbm(x, z, octaves, seed) {
  let sum = 0, amp = 0.5, freq = 1, norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += valueNoise(x * freq, z * freq, seed + i * 37) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return sum / norm;
}
