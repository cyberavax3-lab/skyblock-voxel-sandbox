// Skyfall Blocks — the voxel world.
//
// This module owns every block in the map: the flat storage arrays, the seeded
// terrain (hills, lakes, forests and a second, sandy desert biome with cacti),
// the sky islands overhead, the reverse-gravity crystal clusters and fields,
// the chunk mesher and the voxel ray cast. It contains no WebGL: render.js
// uploads the buffers buildChunk hands back and registers a remesh hook.
//
// Coordinate convention: +Y is up, the map is WORLD_SIZE square and
// WORLD_HEIGHT tall, and a block at (x, y, z) fills the unit cube from
// (x, y, z) to (x + 1, y + 1, z + 1).

import {
  AIR, ATLAS_TILES, BLOCKS, CACTUS, CRYSTAL, DIRT, FACES, FIELD_FIRST_PULSE,
  FIELD_MIN_RADIUS, FIELD_PERIOD, GRASS, LEAVES, LOG, SAND, SEA_LEVEL, STONE,
  WATER, WORLD_CHUNKS, WORLD_HEIGHT, WORLD_SIZE, AO_LUT, CHUNK_X, CHUNK_Z,
  clamp, fbm, hash2i, mulberry32, valueNoise,
} from './config.js';

/* ---------------------------------------------------------------- *
 *  Storage
 * ---------------------------------------------------------------- */

const blocks = new Uint8Array(WORLD_SIZE * WORLD_SIZE * WORLD_HEIGHT);
const heights = new Int32Array(WORLD_SIZE * WORLD_SIZE);

export { blocks, heights };

const blockIndex = (x, y, z) => (y * WORLD_SIZE + z) * WORLD_SIZE + x;

/** The block id at an integer cell; everything outside the map reads as air. */
export function getBlock(x, y, z) {
  if (x < 0 || x >= WORLD_SIZE || z < 0 || z >= WORLD_SIZE || y < 0 || y >= WORLD_HEIGHT) return AIR;
  return blocks[(y * WORLD_SIZE + z) * WORLD_SIZE + x];
}

let meshInvalidator = null;
let batchDepth = 0;

/** render.js installs its chunk-rebuild callback once the GL context exists. */
export function setMeshInvalidator(fn) {
  meshInvalidator = fn;
}

/** Hold remeshes while a group of edits lands (generation, screenshot staging). */
export function beginEdits() {
  batchDepth++;
}

export function endEdits() {
  batchDepth = Math.max(0, batchDepth - 1);
}

/** Write one block and request a remesh of the chunk it touches. */
export function setBlock(x, y, z, id) {
  if (x < 0 || x >= WORLD_SIZE || z < 0 || z >= WORLD_SIZE || y < 0 || y >= WORLD_HEIGHT) return;
  blocks[(y * WORLD_SIZE + z) * WORLD_SIZE + x] = id;
  if (batchDepth === 0 && meshInvalidator) meshInvalidator(x, y, z);
}

export const isOpaque = (id) => id !== AIR && id !== WATER;
export const isSolid = (id) => id !== AIR && id !== WATER;

/* ---------------------------------------------------------------- *
 *  Landmarks other modules point at
 * ---------------------------------------------------------------- */

export const islands = [];        // { cx, cz, radius, bottom, thickness, top, rim }
export const crystals = [];       // [x, y, z] for every reverse-gravity crystal
export const fields = [];         // { x, y, z, radius, period, timer, pulse }
export const cacti = [];          // [x, y, z] at the base of each cactus trunk
export const desertAnchors = [];  // { x, z, columns } for the largest sand patches

// Cells that already hold a crystal. Clusters, spur crystals and field rings
// all consult this registry, so no two structures ever grow into one another.
const crystalKeys = new Set();
const crystalKey = (x, y, z) => x + ',' + y + ',' + z;
const hasCrystal = (x, y, z) => crystalKeys.has(crystalKey(x, y, z));

/** True when any of the 26 neighbours of a cell is already a crystal. */
function touchesCrystal(x, y, z) {
  for (let dy = -1; dy <= 1; dy++) {
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        if ((dx || dy || dz) && hasCrystal(x + dx, y + dy, z + dz)) return true;
      }
    }
  }
  return false;
}

/** Claim an air-free cell for a crystal. Returns false when the spot is taken. */
function placeCrystal(x, y, z) {
  const existing = getBlock(x, y, z);
  if (existing === AIR || existing === WATER) return false;
  if (hasCrystal(x, y, z)) return false;
  setBlock(x, y, z, CRYSTAL);
  crystalKeys.add(crystalKey(x, y, z));
  crystals.push([x, y, z]);
  return true;
}

/** Air directly beneath a cell: what makes a crystal visible from the ground. */
function hasOpenUnderside(x, y, z) {
  return getBlock(x, y - 1, z) === AIR;
}

/** Manhattan distance between two integer cells. */
const cellDistance = (a, b) =>
  Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);

/* ---------------------------------------------------------------- *
 *  Sky islands
 * ---------------------------------------------------------------- */

const ISLAND_COUNT = 7;
const FIELD_ISLANDS = 3;            // the first few islands carry a field ring

function resetLandmarks() {
  islands.length = 0;
  crystals.length = 0;
  fields.length = 0;
  cacti.length = 0;
  desertAnchors.length = 0;
  crystalKeys.clear();
}

function generateIslands(seed) {
  for (let i = 0; i < ISLAND_COUNT; i++) {
    const rnd = mulberry32((seed ^ Math.imul(i + 1, 0x9e3779b1)) >>> 0);
    const cx = 16 + Math.round(rnd() * (WORLD_SIZE - 32));
    const cz = 16 + Math.round(rnd() * (WORLD_SIZE - 32));
    const radius = 4.6 + rnd() * 4.4;
    const bottom = 46 + Math.floor(rnd() * 6);
    const thickness = 3 + Math.floor(rnd() * 3);
    const island = { cx, cz, radius, bottom, thickness, top: bottom + thickness, rim: [] };
    islands.push(island);
    carveIsland(island, seed + i * 71);
  }

  // Fields are laid down before the clusters, so a cluster can never swallow a
  // ring cell; each ring then leaves a one-cell buffer of untouched stone.
  reserveFieldRings();
  islands.forEach((island, i) => growCrystalClusters(island, seed + i * 131));
}

/**
 * One island is a stack of stone with a grass lid, narrowing toward the rim.
 * The floor wobbles with noise so the surface you walk on while inverted has
 * ledges to catch, and stone fins hang off the underside.
 */
function carveIsland(island, seed) {
  const { cx, cz, radius, bottom, thickness, rim } = island;
  const reach = Math.ceil(radius);
  let topMost = bottom;

  for (let dx = -reach; dx <= reach; dx++) {
    for (let dz = -reach; dz <= reach; dz++) {
      const dist = Math.hypot(dx, dz) / radius;
      if (dist > 1) continue;
      const taper = Math.sqrt(Math.max(0, 1 - dist * dist));
      if (taper < 0.26) continue;

      const x = cx + dx, z = cz + dz;
      if (x < 2 || z < 2 || x >= WORLD_SIZE - 2 || z >= WORLD_SIZE - 2) continue;

      const wobble = fbm(x * 0.42, z * 0.42, 2, seed) - 0.5;
      const low = Math.round(bottom + (1 - taper) * 3.0 + wobble * 1.7);
      const high = Math.round(bottom + thickness * (0.58 + taper * 0.8) + wobble * 1.9);
      const top = Math.max(low + 1, Math.min(WORLD_HEIGHT - 3, high));

      for (let y = low; y <= top; y++) {
        let id = STONE;
        if (y === top) id = GRASS;
        else if (y >= top - 1) id = DIRT;
        setBlock(x, y, z, id);
      }

      // A few hanging fins break the flat silhouette from below.
      if (dist < 0.82 && taper > 0.3 && hash2i(x, z, seed + 17) < 0.13 && low - 1 > 4) {
        setBlock(x, low - 1, z, STONE);
        if (hash2i(x, z, seed + 29) < 0.3) setBlock(x, low - 2, z, STONE);
      }

      if (dist > 0.38 && dist < 0.94) rim.push([x, low, z]);
      if (top > topMost) topMost = top;
    }
  }
  island.top = topMost;
}

/* ---------------------------------------------------------------- *
 *  Reverse-gravity crystal fields
 * ---------------------------------------------------------------- */

/**
 * Three islands carry a field: six crystals, one per 60° sector of the rim,
 * wrapped in a sphere of influence. Sectors are reserved here so cluster growth
 * steers around them, and each ring leaves gaps where a cluster already stands.
 */
function reserveFieldRings() {
  const count = Math.min(FIELD_ISLANDS, islands.length);
  for (let n = 0; n < count; n++) {
    const island = islands[n * 2 % islands.length];
    if (!island || island.rim.length === 0) continue;
    if (fields.some((f) => f.x === island.cx + 0.5 && f.z === island.cz + 0.5)) continue;

    const field = {
      x: island.cx + 0.5,
      y: island.bottom,
      z: island.cz + 0.5,
      radius: Math.max(FIELD_MIN_RADIUS, island.radius + 12),
      period: FIELD_PERIOD,
      timer: FIELD_FIRST_PULSE + n * 4.5,
      pulse: 0,
    };

    const sectors = new Array(6).fill(null);
    for (const spot of island.rim) {
      const [x, y, z] = spot;
      if (hasCrystal(x, y, z) || touchesCrystal(x, y, z)) continue;
      if (!hasOpenUnderside(x, y, z)) continue;
      const angle = (Math.atan2(z - island.cz, x - island.cx) + Math.PI * 2) % (Math.PI * 2);
      const sector = Math.min(5, Math.floor((angle / (Math.PI * 2)) * 6));
      if (sectors[sector]) continue;
      // A sector slots the cell with the most exposed underside, ties by rnd.
      const alt = sectors[sector];
      if (!alt || hash2i(x, z, 991) > hash2i(alt[0], alt[2], 991)) sectors[sector] = spot;
    }

    let placed = 0;
    for (const spot of sectors) {
      if (!spot) continue;
      if (placeCrystal(spot[0], spot[1], spot[2])) placed++;
    }
    if (placed > 0) fields.push(field);
  }
}

/* ---------------------------------------------------------------- *
 *  Crystal clusters
 * ---------------------------------------------------------------- */

// Placement rules, stated once and enforced in canAnchor / growCrystalClusters:
//   1. an anchor is a solid rim cell with open air directly below it;
//   2. anchors on one island stay CLUSTER_SPACING apart so veins read separately;
//   3. a cluster never touches an existing crystal (rings, other clusters);
//   4. every vein cell is a neighbouring rim cell, so the crystal stays attached;
//   5. a cluster is 3–5 cells and may hang at most one cell below the rim line;
//   6. at most CLUSTERS_PER_ISLAND clusters per island, and at most one per
//      island quadrant, keeping the underside balanced.
const CLUSTERS_PER_ISLAND = 2;
const CLUSTER_SPACING = 8.5;
const CLUSTER_MIN = 3;
const CLUSTER_MAX = 5;
const VEIN_REACH = 2;

function clusterAnchorOk(island, spot, anchors) {
  const [x, y, z] = spot;
  if (getBlock(x, y, z) === AIR || getBlock(x, y, z) === WATER) return false;
  if (!hasOpenUnderside(x, y, z)) return false;
  if (hasCrystal(x, y, z) || touchesCrystal(x, y, z)) return false;

  for (const anchor of anchors) {
    if (Math.hypot(anchor[0] - x, anchor[2] - z) < CLUSTER_SPACING) return false;
  }

  // Keep the vein clear of the reserved field sectors on this island.
  const field = fields.find((f) => f.x === island.cx + 0.5 && f.z === island.cz + 0.5);
  if (field) {
    const angle = (Math.atan2(z - island.cz, x - island.cx) + Math.PI * 2) % (Math.PI * 2);
    const sector = Math.min(5, Math.floor((angle / (Math.PI * 2)) * 6));
    const sectorCrystal = crystals.some(([cx, cy, cz]) => {
      if (cy !== island.bottom) return false;
      if (Math.hypot(cx - field.x, cz - field.z) > island.radius + 1) return false;
      const a = (Math.atan2(cz - island.cz, cx - island.cx) + Math.PI * 2) % (Math.PI * 2);
      return Math.min(5, Math.floor((a / (Math.PI * 2)) * 6)) === sector;
    });
    if (sectorCrystal) return false;
  }
  return true;
}

function growCrystalClusters(island, seed) {
  if (island.rim.length === 0) return;
  const rnd = mulberry32(seed >>> 0);
  const wanted = 1 + (rnd() < 0.5 ? 1 : 0);
  const anchors = [];

  for (let c = 0; c < Math.min(wanted, CLUSTERS_PER_ISLAND); c++) {
    let anchor = null;
    for (let attempt = 0; attempt < 72 && !anchor; attempt++) {
      const spot = island.rim[Math.floor(rnd() * island.rim.length)];
      if (!clusterAnchorOk(island, spot, anchors)) continue;
      // Prefer the middle of the underside where the light is lowest.
      const d = Math.hypot(spot[0] - island.cx, spot[2] - island.cz) / island.radius;
      if (d < 0.3) continue;
      anchor = spot;
    }
    if (!anchor) continue;

    const size = CLUSTER_MIN + Math.floor(rnd() * (CLUSTER_MAX - CLUSTER_MIN + 1));
    const vein = [anchor];
    const claimed = new Set([crystalKey(anchor[0], anchor[1], anchor[2])]);

    // Grow a connected vein: each new cell sits within VEIN_REACH of a cell
    // already in the vein, prefers one step, and never bridges to another
    // crystal structure or leaves the island rim.
    let guard = 0;
    while (vein.length < size && guard++ < 96) {
      const source = vein[Math.floor(rnd() * vein.length)];
      let best = null;
      let bestScore = Infinity;

      for (const spot of island.rim) {
        const key = crystalKey(spot[0], spot[1], spot[2]);
        if (claimed.has(key)) continue;
        const dist = cellDistance(spot, source);
        if (dist === 0 || dist > VEIN_REACH) continue;
        if (Math.abs(spot[1] - anchor[1]) > 1) continue;
        if (getBlock(spot[0], spot[1], spot[2]) === AIR) continue;
        if (touchesCrystal(spot[0], spot[1], spot[2])) continue;

        const score = dist + rnd() * 0.45;
        if (score < bestScore) { bestScore = score; best = spot; }
      }

      if (!best) break;
      claimed.add(crystalKey(best[0], best[1], best[2]));
      vein.push(best);
    }

    let placed = 0;
    for (const [x, y, z] of vein) {
      if (placeCrystal(x, y, z)) placed++;
    }
    if (placed >= 2) anchors.push(anchor);
  }
}

/* ---------------------------------------------------------------- *
 *  Terrain generation
 * ---------------------------------------------------------------- */

export function generateWorld(seed) {
  beginEdits();
  blocks.fill(AIR);
  heights.fill(0);
  resetLandmarks();

  // The desert mask is a slow broad field crossed with a fine grain field: big
  // sandy provinces with ragged edges rather than isolated single-block specks.
  const desert = new Uint8Array(WORLD_SIZE * WORLD_SIZE);
  const patchSums = new Map();

  for (let x = 0; x < WORLD_SIZE; x++) {
    for (let z = 0; z < WORLD_SIZE; z++) {
      const base = fbm(x * 0.014, z * 0.014, 4, seed);
      const detail = fbm(x * 0.052 + 31.7, z * 0.052 - 12.3, 3, seed + 101);
      const ridge = Math.pow(fbm(x * 0.009 - 61.2, z * 0.009 + 44.1, 3, seed + 202), 2.0);
      const basin = fbm(x * 0.0085 + 11.3, z * 0.0085 - 7.9, 2, seed + 303);
      const lake = Math.max(0, basin - 0.52) / 0.48;

      let h = Math.round(5 + base * 16 + detail * 4 + ridge * 21 - lake * lake * 16);

      const patch = fbm(x * 0.0105 - 21.5, z * 0.0105 + 8.2, 3, seed + 404);
      const grain = fbm(x * 0.046 + 3.1, z * 0.046 - 9.7, 2, seed + 505);
      const dry = patch * 0.72 + grain * 0.28;
      const sandy = dry > 0.565 && h > SEA_LEVEL + 2 && h <= 45;
      const beach = h <= SEA_LEVEL + 1;

      if (sandy) {
        // A gentle dune ripple lifts and lowers the sand a block or so.
        h += Math.round((valueNoise(x * 0.11, z * 0.11, seed + 808) - 0.5) * 2.6);
      }
      h = clamp(h, 3, WORLD_HEIGHT - 12);
      heights[z * WORLD_SIZE + x] = h;
      desert[z * WORLD_SIZE + x] = sandy ? 1 : 0;

      const index = z * WORLD_SIZE + x;
      for (let y = 0; y <= h; y++) {
        let id;
        if (sandy) {
          // Two or three metres of loose sand over bedrock, so a dug dune reads
          // exactly like a dune rather than a painted grass plain.
          id = y > h - 3 ? SAND : STONE;
        } else if (y === h) {
          id = beach ? SAND : (h > 44 ? STONE : GRASS);
        } else if (y > h - 4) {
          id = beach ? SAND : DIRT;
        } else {
          id = STONE;
        }
        blocks[blockIndex(x, y, z)] = id;
      }
      for (let y = h + 1; y <= SEA_LEVEL; y++) blocks[blockIndex(x, y, z)] = WATER;

      if (sandy) {
        const cx = x >> 4, cz = z >> 4;
        const cell = cx * WORLD_CHUNKS + cz;
        let sum = patchSums.get(cell);
        if (!sum) patchSums.set(cell, sum = { sx: 0, sz: 0, n: 0 });
        sum.sx += x; sum.sz += z; sum.n++;
      }
    }
  }

  plantForest(seed);
  plantDesert(seed, desert);

  for (const [cell, sum] of patchSums) {
    if (sum.n < 48) continue;
    const cx = Math.floor(cell / WORLD_CHUNKS), cz = cell % WORLD_CHUNKS;
    desertAnchors.push({
      x: Math.round(sum.sx / sum.n),
      z: Math.round(sum.sz / sum.n),
      columns: sum.n,
      cx, cz,
    });
  }
  desertAnchors.sort((a, b) => b.columns - a.columns);
  desertAnchors.length = Math.min(desertAnchors.length, 8);

  generateIslands(seed);
  endEdits();
}

/** Trees only take root in grass, so a desert stays open by construction. */
function plantForest(seed) {
  for (let x = 3; x < WORLD_SIZE - 3; x++) {
    for (let z = 3; z < WORLD_SIZE - 3; z++) {
      const h = heights[z * WORLD_SIZE + x];
      if (h <= SEA_LEVEL + 1 || h > 42) continue;
      if (getBlock(x, h, z) !== GRASS) continue;
      if (hash2i(x * 7 + 1, z * 13 + 5, seed + 555) < 0.991) continue;
      plantTree(x, h + 1, z, seed);
    }
  }
}

function plantTree(x, y, z, seed) {
  const rnd = mulberry32((x * 73856093 ^ z * 19349663 ^ seed) >>> 0);
  const trunk = 4 + Math.floor(rnd() * 3);
  const top = y + trunk;

  for (let dy = -2; dy <= 2; dy++) {
    const radius = dy === 2 ? 1 : 2;
    for (let dx = -radius; dx <= radius; dx++) {
      for (let dz = -radius; dz <= radius; dz++) {
        if (Math.abs(dx) === radius && Math.abs(dz) === radius && (dy === 2 || rnd() < 0.55)) continue;
        if (dx === 0 && dz === 0 && dy <= 0) continue;
        const yy = top + dy;
        if (getBlock(x + dx, yy, z + dz) === AIR) setBlock(x + dx, yy, z + dz, LEAVES);
      }
    }
  }
  for (let i = 0; i < trunk; i++) setBlock(x, y + i, z, LOG);
  setBlock(x, top, z, LOG);
}

/**
 * Cacti grow only on open sand well inside a desert patch (all four neighbours
 * sandy), at least three cells from the last one, and only on dry land above
 * the waterline. A short column of 2–4 blocks may sprout one or two arms.
 */
function plantDesert(seed, desert) {
  for (let x = 4; x < WORLD_SIZE - 4; x++) {
    for (let z = 4; z < WORLD_SIZE - 4; z++) {
      const index = z * WORLD_SIZE + x;
      if (!desert[index]) continue;
      if (heights[index] <= SEA_LEVEL + 1) continue;
      if (getBlock(x, heights[index], z) !== SAND) continue;

      // Require a sandy interior so no cactus stands on a grass border.
      const neighbours = [
        index - 1, index + 1,
        index - WORLD_SIZE, index + WORLD_SIZE,
        index - WORLD_SIZE - 1, index + WORLD_SIZE + 1,
      ];
      let sandNeighbours = 0;
      for (const n of neighbours) if (getBlock(n % WORLD_SIZE, heights[n], Math.floor(n / WORLD_SIZE)) === SAND) sandNeighbours++;
      if (sandNeighbours < 5) continue;

      const roll = hash2i(x * 11 + 3, z * 17 - 9, seed + 707);
      if (roll > 0.0075) continue;

      let tooClose = false;
      for (const [cx, , cz] of cacti) {
        if (Math.abs(cx - x) <= 2 && Math.abs(cz - z) <= 2) { tooClose = true; break; }
      }
      if (tooClose) continue;

      plantCactus(x, heights[index], z, seed);
    }
  }
}

function plantCactus(x, ground, z, seed) {
  const rnd = mulberry32((x * 374761393 ^ z * 668265263 ^ seed) >>> 0);
  const tall = 2 + Math.floor(rnd() * 3);

  for (let i = 1; i <= tall; i++) {
    if (getBlock(x, ground + i, z) !== AIR) break;
    setBlock(x, ground + i, z, CACTUS);
  }
  cacti.push([x, ground + 1, z]);

  if (tall < 3 || rnd() < 0.35) return;

  const arms = 1 + (rnd() < 0.4 ? 1 : 0);
  for (let a = 0; a < arms; a++) {
    const dir = rnd() < 0.5 ? -1 : 1;
    const armY = ground + 2 + Math.floor(rnd() * (tall - 2));
    const ax = x + dir * 2;
    if (getBlock(x + dir, armY, z) !== AIR) continue;
    if (getBlock(ax, armY, z) !== AIR || getBlock(ax, armY + 1, z) !== AIR) continue;
    setBlock(x + dir, armY, z, CACTUS);
    setBlock(ax, armY, z, CACTUS);
    setBlock(ax, armY + 1, z, CACTUS);
  }
}

/* ---------------------------------------------------------------- *
 *  Chunk meshing
 * ---------------------------------------------------------------- */

// Out-of-map neighbours read as stone so the cut edge has no see-through
// faces; the sky above stays open so the top faces of the map are drawn.
function meshBlock(x, y, z) {
  if (x < 0 || x >= WORLD_SIZE || z < 0 || z >= WORLD_SIZE || y < 0) return STONE;
  if (y >= WORLD_HEIGHT) return AIR;
  return blocks[(y * WORLD_SIZE + z) * WORLD_SIZE + x];
}

function meshIsOpaque(x, y, z) {
  return isOpaque(meshBlock(x, y, z));
}

/**
 * One chunk column as two vertex/index pairs: opaque terrain and translucent
 * water. A face is emitted only when the neighbour is air (or water, for solid
 * blocks). Each vertex carries a baked light value: face shade × ambient
 * occlusion × a crystal emission boost above 1.5.
 */
export function buildChunk(cx, cz) {
  const verts = [], indices = [], waterVerts = [], waterIndices = [];
  const x0 = cx * CHUNK_X, z0 = cz * CHUNK_Z;

  for (let lx = 0; lx < CHUNK_X; lx++) {
    const x = x0 + lx;
    for (let lz = 0; lz < CHUNK_Z; lz++) {
      const z = z0 + lz;
      for (let y = 0; y < WORLD_HEIGHT; y++) {
        const id = meshBlock(x, y, z);
        if (id === AIR) continue;

        const water = id === WATER;
        const tiles = BLOCKS[id].tiles;

        for (let f = 0; f < 6; f++) {
          const face = FACES[f];
          const nx = x + face.n[0], ny = y + face.n[1], nz = z + face.n[2];
          const nb = meshBlock(nx, ny, nz);

          if (water) {
            if (nb !== AIR) continue;
          } else if (nb !== AIR && nb !== WATER) {
            continue;
          }

          const target = water ? waterVerts : verts;
          const index = water ? waterIndices : indices;
          const base = target.length / 7;

          const tile = tiles[f];
          const tcol = tile % ATLAS_TILES;
          const trow = Math.floor(tile / ATLAS_TILES);

          const bx = x + Math.max(face.n[0], 0);
          const by = y + Math.max(face.n[1], 0);
          const bz = z + Math.max(face.n[2], 0);

          for (let i = 0; i < 4; i++) {
            const du = (i === 1 || i === 2) ? 1 : 0;
            const dv = i >= 2 ? 1 : 0;

            const px = bx + du * face.u[0] + dv * face.v[0];
            const py = by + du * face.u[1] + dv * face.v[1];
            const pz = bz + du * face.u[2] + dv * face.v[2];

            let light = face.shade;
            if (!water) {
              // Three neighbours around each corner give the ambient occlusion:
              // both edges blocked is the darkest case, none is the brightest.
              const su = du ? 1 : -1;
              const sv = dv ? 1 : -1;
              const s1 = meshIsOpaque(nx + face.u[0] * su, ny + face.u[1] * su, nz + face.u[2] * su) ? 1 : 0;
              const s2 = meshIsOpaque(nx + face.v[0] * sv, ny + face.v[1] * sv, nz + face.v[2] * sv) ? 1 : 0;
              const corner = meshIsOpaque(
                nx + face.u[0] * su + face.v[0] * sv,
                ny + face.u[1] * su + face.v[1] * sv,
                nz + face.u[2] * su + face.v[2] * sv) ? 1 : 0;
              const ao = (s1 && s2) ? 0 : 3 - (s1 + s2 + corner);
              light *= AO_LUT[ao];
            }

            const uv = face.uv[i];
            const u = (tcol + 0.03 + uv[0] * 0.94) / ATLAS_TILES;
            const v = (trow + 0.03 + uv[1] * 0.94) / ATLAS_TILES;

            // Face index travels with the vertex: the shader applies a per-face
            // gain and a sun-facing term without a second geometry pass.
            target.push(px, py, pz, u, v, light, f);
          }

          index.push(base, base + 1, base + 2, base, base + 2, base + 3);
        }
      }
    }
  }

  return { verts, indices, waterVerts, waterIndices, wVerts: waterVerts, wIndices: waterIndices };
}

/* ---------------------------------------------------------------- *
 *  Ray casting (Amanatides & Woo voxel traversal)
 * ---------------------------------------------------------------- */

const hit = { x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, dist: 0 };

/** First solid block along a ray, with the face normal that was entered. */
export function raycast(ox, oy, oz, dx, dy, dz, maxDist) {
  let x = Math.floor(ox), y = Math.floor(oy), z = Math.floor(oz);
  const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
  const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;

  const invX = dx !== 0 ? 1 / Math.abs(dx) : Infinity;
  const invY = dy !== 0 ? 1 / Math.abs(dy) : Infinity;
  const invZ = dz !== 0 ? 1 / Math.abs(dz) : Infinity;

  let tMaxX = dx !== 0 ? ((stepX > 0 ? x + 1 - ox : ox - x) * invX) : Infinity;
  let tMaxY = dy !== 0 ? ((stepY > 0 ? y + 1 - oy : oy - y) * invY) : Infinity;
  let tMaxZ = dz !== 0 ? ((stepZ > 0 ? z + 1 - oz : oz - z) * invZ) : Infinity;

  let nx = 0, ny = 0, nz = 0;
  let t = 0;

  for (let i = 0; i < 256; i++) {
    const id = getBlock(x, y, z);
    if (id !== AIR && id !== WATER) {
      hit.x = x; hit.y = y; hit.z = z;
      hit.nx = nx; hit.ny = ny; hit.nz = nz;
      hit.dist = t;
      return hit;
    }
    if (t > maxDist) return null;

    if (tMaxX <= tMaxY && tMaxX <= tMaxZ) {
      x += stepX; t = tMaxX; tMaxX += invX;
      nx = -stepX; ny = 0; nz = 0;
    } else if (tMaxY <= tMaxZ) {
      y += stepY; t = tMaxY; tMaxY += invY;
      nx = 0; ny = -stepY; nz = 0;
    } else {
      z += stepZ; t = tMaxZ; tMaxZ += invZ;
      nx = 0; ny = 0; nz = -stepZ;
    }
    if (y < -1 || y > WORLD_HEIGHT) return null;
  }
  return null;
}

/** The crystal field whose sphere of influence contains a point, if any. */
export function fieldAt(px, py, pz) {
  for (const field of fields) {
    const dx = px - field.x, dy = py - field.y, dz = pz - field.z;
    if (dx * dx + dy * dy + dz * dz <= field.radius * field.radius) return field;
  }
  return null;
}
