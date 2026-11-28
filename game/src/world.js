// Skyfall Blocks — the voxel world: storage, terrain and sky islands, reverse-gravity
// crystal fields, ray casting and chunk mesh geometry. No WebGL here; render.js uploads
// what buildChunk produces, and setBlock tells it which chunks went stale.

import {
  AIR, CRYSTAL, DIRT, FACES, GRASS, LEAVES, LOG, SEA_LEVEL, SAND, STONE, WATER,
  AO_LUT, ATLAS_TILES, BLOCKS, CHUNK_X, CHUNK_Z, FIELD_FIRST_PULSE, FIELD_MIN_RADIUS, FIELD_PERIOD,
  WORLD_CHUNKS, WORLD_HEIGHT, WORLD_SIZE, clamp, fbm, hash2i, mulberry32,
} from './config.js';

const blocks = new Uint8Array(WORLD_SIZE * WORLD_SIZE * WORLD_HEIGHT);
const heights = new Int32Array(WORLD_SIZE * WORLD_SIZE);

export { blocks, heights };

const blockIndex = (x, y, z) => (y * WORLD_SIZE + z) * WORLD_SIZE + x;

export function getBlock(x, y, z) {
  if (x < 0 || x >= WORLD_SIZE || z < 0 || z >= WORLD_SIZE || y < 0 || y >= WORLD_HEIGHT) return AIR;
  return blocks[(y * WORLD_SIZE + z) * WORLD_SIZE + x];
}

let meshInvalidator = null;
let batchDepth = 0;

/** render.js registers the chunk-rebuild hook once its GL context exists. */
export function setMeshInvalidator(fn) {
  meshInvalidator = fn;
}

/** Defer chunk rebuilds while a batch of edits lands (terrain generation, shots). */
export function beginEdits() {
  batchDepth++;
}

export function endEdits() {
  batchDepth = Math.max(0, batchDepth - 1);
}

export function setBlock(x, y, z, id) {
  if (x < 0 || x >= WORLD_SIZE || z < 0 || z >= WORLD_SIZE || y < 0 || y >= WORLD_HEIGHT) return;
  blocks[(y * WORLD_SIZE + z) * WORLD_SIZE + x] = id;
  if (batchDepth === 0 && meshInvalidator) meshInvalidator(x, y, z);
}

export const isOpaque = (id) => id !== AIR && id !== WATER;
export const isSolid = (id) => id !== AIR && id !== WATER;

/* ---------------------------------------------------------------- *
 *  Sky islands and their crystal fields
 * ---------------------------------------------------------------- */

export const islands = [];   // { cx, cz, radius, bottom, thickness, rim }
export const crystals = [];  // [x, y, z] of every reverse-gravity crystal in the world
export const fields = [];    // { x, y, z, radius, period, timer, pulse }

function generateIslands(seed) {
  islands.length = 0;
  crystals.length = 0;
  fields.length = 0;

  const count = 7;
  for (let i = 0; i < count; i++) {
    const rnd = mulberry32((seed ^ Math.imul(i + 1, 0x9e3779b1)) >>> 0);
    const cx = 16 + Math.round(rnd() * (WORLD_SIZE - 32));
    const cz = 16 + Math.round(rnd() * (WORLD_SIZE - 32));
    const radius = 4.4 + rnd() * 4.8;
    const bottom = 46 + Math.floor(rnd() * 5);      // 46..50, clear of the tallest trees
    const thickness = 3 + Math.floor(rnd() * 3);    // 3..5
    const island = { cx, cz, radius, bottom, thickness, rim: [] };
    islands.push(island);
    buildIsland(island, seed + i * 71);
  }

  buildCrystalFields();
}

function buildIsland(island, seed) {
  const { cx, cz, radius, bottom, thickness, rim } = island;
  const rnd = mulberry32(seed >>> 0);
  const reach = Math.ceil(radius);

  for (let dx = -reach; dx <= reach; dx++) {
    for (let dz = -reach; dz <= reach; dz++) {
      const d = Math.hypot(dx, dz) / radius;
      if (d > 1) continue;
      const taper = Math.sqrt(Math.max(0, 1 - d * d));
      if (taper < 0.24) continue;

      const x = cx + dx, z = cz + dz;
      if (x < 2 || z < 2 || x >= WORLD_SIZE - 2 || z >= WORLD_SIZE - 2) continue;

      // Wobbly surfaces, so the underside is a place to walk, not a flat lid.
      const wobble = fbm(x * 0.42, z * 0.42, 2, seed) - 0.5;
      const low = Math.round(bottom + (1 - taper) * 3.2 + wobble * 1.6);
      const high = Math.round(bottom + thickness * (0.6 + taper * 0.75) + wobble * 1.8);
      const top = Math.max(low + 1, Math.min(WORLD_HEIGHT - 3, high));

      for (let y = low; y <= top; y++) {
        let id = STONE;
        if (y === top) id = GRASS;
        else if (y >= top - 1) id = DIRT;
        setBlock(x, y, z, id);
      }

      // A few stone fins hang from the underside.
      if (d < 0.8 && taper > 0.3 && hash2i(x, z, seed + 17) < 0.14 && low - 1 > 4) {
        setBlock(x, low - 1, z, STONE);
      }

      if (d > 0.4 && d < 0.92) rim.push([x, low, z]);
    }
  }

  // Glowing reverse-gravity crystals sit in the underside, near the rim.
  const wanted = 2 + (rnd() < 0.55 ? 1 : 0);
  for (let i = 0; i < wanted && rim.length > 0; i++) {
    const pick = Math.floor(rnd() * rim.length);
    const spot = rim.splice(pick, 1)[0];
    const [x, y, z] = spot;
    if (getBlock(x, y, z) === AIR) continue;
    setBlock(x, y, z, CRYSTAL);
    crystals.push(spot);
  }
}

/**
 * Every second sky island carries a reverse-gravity crystal field: a ring of six
 * crystals embedded in its underside, wrapped in a sphere of influence. Each field
 * pulses on its own clock and, when it does, flips gravity for anyone inside.
 */
function buildCrystalFields() {
  const anchorIndices = [0, 2, 4].filter((i) => i < islands.length);

  anchorIndices.forEach((islandIndex, n) => {
    const island = islands[islandIndex];
    const field = {
      x: island.cx + 0.5,
      y: island.bottom,
      z: island.cz + 0.5,
      radius: Math.max(FIELD_MIN_RADIUS, island.radius + 12),
      period: FIELD_PERIOD,
      timer: FIELD_FIRST_PULSE + n * 4.5,
      pulse: 0,
    };

    // One crystal per 60-degree sector of the underside rim, so the field reads
    // as a ring from below rather than a random scatter.
    const sectors = new Array(6).fill(null);
    for (const spot of island.rim) {
      const [x, , z] = spot;
      const angle = (Math.atan2(z - island.cz, x - island.cx) + Math.PI * 2) % (Math.PI * 2);
      const sector = Math.min(5, Math.floor((angle / (Math.PI * 2)) * 6));
      if (!sectors[sector]) sectors[sector] = spot;
    }

    for (const spot of sectors) {
      if (!spot) continue;
      const [x, y, z] = spot;
      if (getBlock(x, y, z) === AIR) continue;
      setBlock(x, y, z, CRYSTAL);
      crystals.push([x, y, z]);
    }

    fields.push(field);
  });
}

/* ---------------------------------------------------------------- *
 *  Terrain generation
 * ---------------------------------------------------------------- */

export function generateWorld(seed) {
  // Generation writes thousands of blocks; remeshing each one would crawl.
  beginEdits();
  blocks.fill(AIR);

  for (let x = 0; x < WORLD_SIZE; x++) {
    for (let z = 0; z < WORLD_SIZE; z++) {
      const base = fbm(x * 0.014, z * 0.014, 4, seed);
      const detail = fbm(x * 0.052 + 31.7, z * 0.052 - 12.3, 3, seed + 101);
      const ridge = Math.pow(fbm(x * 0.009 - 61.2, z * 0.009 + 44.1, 3, seed + 202), 2.0);

      // Broad basins become lakes once the water table fills them.
      const basin = fbm(x * 0.0085 + 11.3, z * 0.0085 - 7.9, 2, seed + 303);
      const lake = Math.max(0, basin - 0.52) / 0.48;

      let h = Math.round(5 + base * 16 + detail * 4 + ridge * 21 - lake * lake * 16);
      h = clamp(h, 3, WORLD_HEIGHT - 12);
      heights[z * WORLD_SIZE + x] = h;

      const beach = h <= SEA_LEVEL + 1;
      for (let y = 0; y <= h; y++) {
        let id;
        if (y === h) id = beach ? SAND : (h > 44 ? STONE : GRASS);
        else if (y > h - 4) id = beach ? SAND : DIRT;
        else id = STONE;
        blocks[blockIndex(x, y, z)] = id;
      }
      for (let y = h + 1; y <= SEA_LEVEL; y++) blocks[blockIndex(x, y, z)] = WATER;
    }
  }

  // Trees: scattered by a deterministic hash, on dry grass away from the rim.
  for (let x = 3; x < WORLD_SIZE - 3; x++) {
    for (let z = 3; z < WORLD_SIZE - 3; z++) {
      const h = heights[z * WORLD_SIZE + x];
      if (h <= SEA_LEVEL + 1 || h > 42) continue;
      if (getBlock(x, h, z) !== GRASS) continue;
      if (hash2i(x * 7 + 1, z * 13 + 5, seed + 555) < 0.991) continue;
      plantTree(x, h + 1, z, seed);
    }
  }

  generateIslands(seed);
  endEdits();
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

/* ---------------------------------------------------------------- *
 *  Chunk meshing geometry
 * ---------------------------------------------------------------- */

// Neighbour lookups for meshing: the outside of the world reads as stone, so the
// map's cut edge has no faces to see through, while the top stays open sky.
function meshBlock(x, y, z) {
  if (x < 0 || x >= WORLD_SIZE || z < 0 || z >= WORLD_SIZE || y < 0) return STONE;
  if (y >= WORLD_HEIGHT) return AIR;
  return blocks[(y * WORLD_SIZE + z) * WORLD_SIZE + x];
}

function meshIsOpaque(x, y, z) {
  return isOpaque(meshBlock(x, y, z));
}

export function buildChunk(cx, cz) {
  const verts = [], indices = [], wVerts = [], wIndices = [];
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
          const F = FACES[f];
          const nx = x + F.n[0], ny = y + F.n[1], nz = z + F.n[2];
          const nb = meshBlock(nx, ny, nz);

          if (water) {
            if (nb !== AIR) continue;
          } else if (nb !== AIR && nb !== WATER) {
            continue;
          }

          const target = water ? wVerts : verts;
          const index = water ? wIndices : indices;
          const base = target.length / 6;

          const tile = tiles[f];
          const tcol = tile % ATLAS_TILES;
          const trow = Math.floor(tile / ATLAS_TILES);

          const bx = x + Math.max(F.n[0], 0);
          const by = y + Math.max(F.n[1], 0);
          const bz = z + Math.max(F.n[2], 0);

          for (let i = 0; i < 4; i++) {
            const du = (i === 1 || i === 2) ? 1 : 0;
            const dv = i >= 2 ? 1 : 0;

            const px = bx + du * F.u[0] + dv * F.v[0];
            const py = by + du * F.u[1] + dv * F.v[1];
            const pz = bz + du * F.u[2] + dv * F.v[2];

            let light = F.shade;
            if (!water) {
              const su = du ? 1 : -1, sv = dv ? 1 : -1;
              const s1 = meshIsOpaque(nx + F.u[0] * su, ny + F.u[1] * su, nz + F.u[2] * su) ? 1 : 0;
              const s2 = meshIsOpaque(nx + F.v[0] * sv, ny + F.v[1] * sv, nz + F.v[2] * sv) ? 1 : 0;
              const cr = meshIsOpaque(
                nx + F.u[0] * su + F.v[0] * sv,
                ny + F.u[1] * su + F.v[1] * sv,
                nz + F.u[2] * su + F.v[2] * sv) ? 1 : 0;
              const ao = (s1 && s2) ? 0 : 3 - (s1 + s2 + cr);
              light *= AO_LUT[ao];
              if (id === CRYSTAL) light = Math.min(light * 1.9, 2.1);
            }

            const uv = F.uv[i];
            const u = (tcol + 0.03 + uv[0] * 0.94) / ATLAS_TILES;
            const v = (trow + 0.03 + uv[1] * 0.94) / ATLAS_TILES;

            target.push(px, py, pz, u, v, light);
          }

          index.push(base, base + 1, base + 2, base, base + 2, base + 3);
        }
      }
    }
  }

  return { verts, indices, wVerts, wIndices };
}

/* ---------------------------------------------------------------- *
 *  Ray casting (Amanatides & Woo voxel traversal)
 * ---------------------------------------------------------------- */

const hit = { x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, dist: 0 };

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

export function fieldAt(px, py, pz) {
  for (const field of fields) {
    const dx = px - field.x, dy = py - field.y, dz = pz - field.z;
    if (dx * dx + dy * dy + dz * dz <= field.radius * field.radius) return field;
  }
  return null;
}
