// Skyfall Blocks — the WebGL2 renderer: shaders, the procedural texture atlas,
// chunk mesh uploads, the sky pass, the block world, the block highlight and the
// pulsing crystal-field rings. It reads camera state from player.js and block data
// from world.js; it owns every GL object.

import {
  ATLAS_PIXELS, ATLAS_TILES, CHUNK_X, CHUNK_Z, REACH, WORLD_CHUNKS, mulberry32,
} from './config.js';
import { buildChunk, fields, raycast, setMeshInvalidator } from './world.js';
import { camDir, camPos, camRight, camUp, isFlipped } from './player.js';

const canvas = document.getElementById('gl');
let gl = null;

export let viewW = 1, viewH = 1;
let triangleCount = 0;

const chunks = new Array(WORLD_CHUNKS * WORLD_CHUNKS);

export const getTriangleCount = () => triangleCount;
export const getChunkCount = () => chunks.filter(Boolean).length;

/* ---------------------------------------------------------------- *
 *  GL plumbing
 * ---------------------------------------------------------------- */

function fail(message) {
  console.error(message);
  const overlay = document.getElementById('overlay');
  if (overlay) {
    overlay.innerHTML = '<div class="card"><h1>SKYFALL BLOCKS</h1>' +
      '<p class="sub">WebGL2 is required</p><p class="foot">' + message + '</p></div>';
    overlay.style.opacity = '1';
    overlay.style.pointerEvents = 'auto';
  }
}

function compileShader(type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error('Shader compile failed: ' + log);
  }
  return shader;
}

function createProgram(vsSource, fsSource) {
  const program = gl.createProgram();
  const vs = compileShader(gl.VERTEX_SHADER, vsSource);
  const fs = compileShader(gl.FRAGMENT_SHADER, fsSource);
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error('Program link failed: ' + gl.getProgramInfoLog(program));
  }
  const uniforms = {};
  const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < count; i++) {
    const info = gl.getActiveUniform(program, i);
    const name = info.name.replace(/\[0\]$/, '');
    uniforms[name] = gl.getUniformLocation(program, name);
  }
  return { program, uniforms };
}

/* ---------------------------------------------------------------- *
 *  Shaders
 * ---------------------------------------------------------------- */

const BLOCK_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec2 aUV;
layout(location = 2) in float aLight;
uniform mat4 uVP;
out vec2 vUV;
out float vLight;
out vec3 vWorld;
void main() {
  vUV = aUV;
  vLight = aLight;
  vWorld = aPos;
  gl_Position = uVP * vec4(aPos, 1.0);
}`;

const BLOCK_FS = `#version 300 es
precision highp float;
in vec2 vUV;
in float vLight;
in vec3 vWorld;
uniform sampler2D uTex;
uniform vec3 uCam;
uniform vec3 uFogColor;
uniform float uFogNear;
uniform float uFogFar;
uniform float uAlpha;
uniform float uWater;
uniform float uTime;
uniform float uFlip;
out vec4 outColor;
void main() {
  vec3 base;
  if (uWater > 0.5) {
    // World-space ripple: no per-block tiling seams on a wide lake.
    float wave = sin(vWorld.x * 0.85 + uTime * 1.1) * 0.5
               + cos(vWorld.z * 0.95 + uTime * 0.85) * 0.5;
    base = vec3(0.165, 0.395, 0.605) + wave * 0.022;
  } else {
    base = texture(uTex, vUV).rgb;
  }
  // The sky islands live in their own band: blocks up there read violet, so the
  // zone you can walk on upside down is readable from the ground.
  float band = smoothstep(30.0, 44.0, vWorld.y);
  vec3 zoneTint = mix(vec3(1.0), vec3(0.80, 0.75, 1.03), band);
  vec3 col = base * vLight * zoneTint;
  if (uFlip > 0.5) {
    // While gravity is inverted the whole view cools toward dusk-violet.
    col = mix(col, col * vec3(0.84, 0.80, 1.16) + vec3(0.012, 0.0, 0.028), 0.72);
  }
  // Reverse-gravity crystals breathe: their baked emission is above 1.5.
  float glow = step(1.5, vLight) * (0.82 + 0.18 * sin(uTime * 2.6 + vWorld.y * 0.9));
  col *= mix(1.0, glow, step(1.5, vLight));
  float dist = distance(vWorld, uCam);
  float fog = clamp((dist - uFogNear) / (uFogFar - uFogNear), 0.0, 1.0);
  col = mix(col, uFogColor, fog);
  outColor = vec4(col, uAlpha);
}`;

const SKY_VS = `#version 300 es
precision highp float;
out vec2 vNdc;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vNdc = p * 2.0 - 1.0;
  gl_Position = vec4(vNdc, 0.0, 1.0);
}`;

const SKY_FS = `#version 300 es
precision highp float;
in vec2 vNdc;
uniform vec3 uCam;
uniform vec3 uRight;
uniform vec3 uUp;
uniform vec3 uFwd;
uniform float uTanHalfFov;
uniform float uAspect;
uniform vec3 uSun;
uniform float uTime;
uniform float uFlip;
out vec4 outColor;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}

void main() {
  vec3 dir = normalize(uFwd
    + uRight * (vNdc.x * uTanHalfFov * uAspect)
    + uUp * (vNdc.y * uTanHalfFov));

  vec3 zenith = vec3(0.19, 0.43, 0.82);
  vec3 horizon = vec3(0.72, 0.85, 0.97);
  vec3 below = vec3(0.55, 0.67, 0.76);

  // Flipped gravity turns the sky dusk-violet.
  zenith = mix(zenith, vec3(0.15, 0.09, 0.34), uFlip);
  horizon = mix(horizon, vec3(0.74, 0.47, 0.83), uFlip);
  below = mix(below, vec3(0.33, 0.21, 0.43), uFlip);

  float h = clamp(dir.y, -1.0, 1.0);
  vec3 col = mix(horizon, zenith, pow(max(h, 0.0), 0.55));
  col = mix(col, below, clamp(-h * 4.0, 0.0, 1.0));

  float sun = max(dot(dir, uSun), 0.0);
  col += vec3(1.0, 0.95, 0.80) * pow(sun, 1600.0) * 2.5;
  col += vec3(1.0, 0.88, 0.66) * pow(sun, 40.0) * 0.16;

  if (dir.y > 0.02) {
    float t = (86.0 - uCam.y) / dir.y;
    if (t > 0.0) {
      vec2 cp = (uCam.xz + dir.xz * t) * 0.07 + vec2(uTime * 0.012, uTime * 0.005);
      float n = noise(cp) * 0.55 + noise(cp * 2.9 + 13.0) * 0.30 + noise(cp * 6.1 - 7.0) * 0.15;
      float shade = 0.86 + 0.14 * noise(cp * 9.0);
      float a = smoothstep(0.56, 0.64, n) * smoothstep(0.06, 0.30, dir.y) * 0.92;
      col = mix(col, vec3(shade), a);
      col = mix(col, vec3(1.0), a);
    }
  }

  outColor = vec4(col, 1.0);
}`;

const LINE_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
uniform mat4 uVP;
uniform vec3 uOffset;
uniform float uScale;
void main() {
  gl_Position = uVP * vec4(aPos * uScale + uOffset, 1.0);
}`;

const LINE_FS = `#version 300 es
precision mediump float;
uniform vec4 uColor;
out vec4 outColor;
void main() { outColor = uColor; }`;

let blockProg, skyProg, lineProg;

/* ---------------------------------------------------------------- *
 *  Procedural texture atlas (4x4 tiles of 16x16 pixels)
 * ---------------------------------------------------------------- */

const TILE = ATLAS_PIXELS;
const atlasCanvas = document.createElement('canvas');
atlasCanvas.width = atlasCanvas.height = TILE * ATLAS_TILES;
const actx = atlasCanvas.getContext('2d');
actx.imageSmoothingEnabled = false;

const PALETTE = {
  grass: ['#4f8b3a', '#55943f', '#4a8537', '#5a9a44', '#518e3d'],
  dirt: ['#7a5b3e', '#75563a', '#80603f', '#6f5136'],
  stone: ['#8b8b90', '#86868b', '#909095', '#828287'],
  sand: ['#e2d8a6', '#ded3a0', '#e7ddae', '#d9cd99'],
  bark: ['#6b4a2a', '#654526', '#71502f', '#5f4124'],
  wood: ['#96703f', '#906b3c', '#9c7645', '#8a6638'],
  leaf: ['#35702d', '#3a7631', '#2f6a28', '#3f7c36', '#326d2b'],
  water: ['#2d6a9f', '#2f6ca2', '#2c689d', '#306ea4'],
  crystal: ['#7ff3ff', '#a6f8ff', '#5bd9ff', '#c9fbff', '#8ee9ff', '#e8ffff'],
};

function tileOrigin(tile) {
  return [(tile % ATLAS_TILES) * TILE, Math.floor(tile / ATLAS_TILES) * TILE];
}

function fillTile(tile, palette, seed) {
  const [ox, oy] = tileOrigin(tile);
  const rnd = mulberry32(seed);
  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      actx.fillStyle = palette[Math.floor(rnd() * palette.length)];
      actx.fillRect(ox + x, oy + y, 1, 1);
    }
  }
}

function drawAtlas() {
  actx.fillStyle = '#000';
  actx.fillRect(0, 0, atlasCanvas.width, atlasCanvas.height);

  // 0: grass top, 1: grass side, 2: dirt, 3: stone, 4: sand
  fillTile(0, PALETTE.grass, 11);
  fillTile(2, PALETTE.dirt, 23);
  fillTile(3, PALETTE.stone, 37);
  fillTile(4, PALETTE.sand, 53);

  // 1: grass side = dirt with a jagged grass cap
  {
    fillTile(1, PALETTE.dirt, 23);
    const [ox, oy] = tileOrigin(1);
    const rnd = mulberry32(71);
    for (let x = 0; x < TILE; x++) {
      const depth = 3 + (rnd() < 0.45 ? 1 : 0) + (rnd() < 0.2 ? 1 : 0);
      for (let y = 0; y < depth; y++) {
        actx.fillStyle = PALETTE.grass[Math.floor(rnd() * PALETTE.grass.length)];
        actx.fillRect(ox + x, oy + y, 1, 1);
      }
    }
  }

  // 5: bark (vertical streaks), 6: log rings
  {
    fillTile(5, PALETTE.bark, 89);
    const [ox, oy] = tileOrigin(5);
    const rnd = mulberry32(97);
    for (let x = 0; x < TILE; x += 3) {
      if (rnd() < 0.55) {
        actx.fillStyle = 'rgba(40,26,12,0.35)';
        actx.fillRect(ox + x, oy, 1, TILE);
      }
    }
  }
  {
    const [ox, oy] = tileOrigin(6);
    const rnd = mulberry32(103);
    for (let y = 0; y < TILE; y++) {
      for (let x = 0; x < TILE; x++) {
        const dx = x - 7.5, dy = y - 7.5;
        const d = Math.sqrt(dx * dx + dy * dy);
        const ring = (Math.sin(d * 2.1) * 0.5 + 0.5) * 0.75 + rnd() * 0.25;
        actx.fillStyle = ring > 0.5 ? PALETTE.wood[0] : PALETTE.wood[2];
        actx.fillRect(ox + x, oy + y, 1, 1);
      }
    }
    actx.fillStyle = '#5c3f23';
    actx.fillRect(ox + 7, oy + 7, 2, 2);
  }

  // 7: leaves, 8: water
  {
    fillTile(7, PALETTE.leaf, 131);
    const [ox, oy] = tileOrigin(7);
    const rnd = mulberry32(137);
    for (let i = 0; i < 34; i++) {
      actx.fillStyle = 'rgba(12,32,10,0.5)';
      actx.fillRect(ox + Math.floor(rnd() * TILE), oy + Math.floor(rnd() * TILE), 1, 1);
    }
  }
  {
    fillTile(8, PALETTE.water, 149);
    const [ox, oy] = tileOrigin(8);
    const rnd = mulberry32(151);
    for (let i = 0; i < 18; i++) {
      actx.fillStyle = 'rgba(180,220,255,0.16)';
      actx.fillRect(ox + Math.floor(rnd() * TILE), oy + Math.floor(rnd() * TILE), 2, 1);
    }
  }

  // 9: reverse-gravity crystal, a bright faceted shard that glows in the shader
  {
    const [ox, oy] = tileOrigin(9);
    for (let y = 0; y < TILE; y++) {
      for (let x = 0; x < TILE; x++) {
        const dx = x - 7.5, dy = y - 7.5;
        const facet = (Math.sin((dx + dy) * 0.95) * 0.5 + 0.5);
        const core = Math.hypot(dx, dy) < 6.2;
        actx.fillStyle = core
          ? PALETTE.crystal[Math.min(PALETTE.crystal.length - 1, Math.floor(facet * 3) + (Math.hypot(dx, dy) < 3 ? 2 : 0))]
          : '#2b2a63';
        actx.fillRect(ox + x, oy + y, 1, 1);
      }
    }
    actx.fillStyle = 'rgba(255,255,255,0.95)';
    actx.fillRect(ox + 7, oy + 4, 1, 4);
    actx.fillRect(ox + 6, oy + 6, 1, 3);
    actx.fillStyle = 'rgba(178,132,255,0.9)';
    actx.fillRect(ox + 9, oy + 3, 1, 5);
    actx.fillRect(ox + 10, oy + 7, 1, 4);
  }
}

let atlasTexture = null;

/* ---------------------------------------------------------------- *
 *  Vertex buffers
 * ---------------------------------------------------------------- */

function uploadMesh(verts, indices) {
  if (indices.length === 0) return null;
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);

  const vbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);

  const ibo = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(indices), gl.STATIC_DRAW);

  const stride = 6 * 4;
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, 12);
  gl.enableVertexAttribArray(2);
  gl.vertexAttribPointer(2, 1, gl.FLOAT, false, stride, 20);

  gl.bindVertexArray(null);
  return { vao, vbo, ibo, count: indices.length };
}

function disposeMesh(mesh) {
  if (!mesh) return;
  gl.deleteBuffer(mesh.vbo);
  gl.deleteBuffer(mesh.ibo);
  gl.deleteVertexArray(mesh.vao);
}

export function rebuildChunk(cx, cz) {
  if (!gl) return;
  if (cx < 0 || cz < 0 || cx >= WORLD_CHUNKS || cz >= WORLD_CHUNKS) return;
  const slot = cz * WORLD_CHUNKS + cx;
  const mesh = buildChunk(cx, cz);
  const chunk = chunks[slot];

  if (chunk) {
    triangleCount -= (chunk.opaque ? chunk.opaque.count : 0) / 3;
    triangleCount -= (chunk.water ? chunk.water.count : 0) / 3;
    disposeMesh(chunk.opaque);
    disposeMesh(chunk.water);
  }

  const opaque = uploadMesh(mesh.verts, mesh.indices);
  const water = uploadMesh(mesh.wVerts, mesh.wIndices);
  triangleCount += (opaque ? opaque.count : 0) / 3 + (water ? water.count : 0) / 3;

  chunks[slot] = { cx, cz, opaque, water };
}

export function rebuildAroundBlock(x, y, z) {
  const cx = Math.floor(x / CHUNK_X), cz = Math.floor(z / CHUNK_Z);
  rebuildChunk(cx, cz);
  if (x % CHUNK_X === 0) rebuildChunk(cx - 1, cz);
  if (x % CHUNK_X === CHUNK_X - 1) rebuildChunk(cx + 1, cz);
  if (z % CHUNK_Z === 0) rebuildChunk(cx, cz - 1);
  if (z % CHUNK_Z === CHUNK_Z - 1) rebuildChunk(cx, cz + 1);
}

export function rebuildAll() {
  // Drop every mesh first: rebuildChunk would otherwise subtract counts that
  // rebuildAll is already resetting, leaving the triangle total wrong.
  for (let i = 0; i < chunks.length; i++) {
    if (!chunks[i]) continue;
    disposeMesh(chunks[i].opaque);
    disposeMesh(chunks[i].water);
    chunks[i] = null;
  }
  triangleCount = 0;
  for (let cx = 0; cx < WORLD_CHUNKS; cx++) {
    for (let cz = 0; cz < WORLD_CHUNKS; cz++) rebuildChunk(cx, cz);
  }
}

/* ---------------------------------------------------------------- *
 *  Highlight cube and field rings
 * ---------------------------------------------------------------- */

let highlightVao = null, highlightBuffer = null;
let ringVao = null;
let skyVao = null;

function buildLineBuffers() {
  highlightVao = gl.createVertexArray();
  highlightBuffer = gl.createBuffer();
  const e = 0.002;
  const a = -e, b = 1 + e;
  const c = [
    a, a, a,  b, a, a,   b, a, a,  b, a, b,
    b, a, b,  a, a, b,   a, a, b,  a, a, a,
    a, b, a,  b, b, a,   b, b, a,  b, b, b,
    b, b, b,  a, b, b,   a, b, b,  a, b, a,
    a, a, a,  a, b, a,   b, a, a,  b, b, a,
    b, a, b,  b, b, b,   a, a, b,  a, b, b,
  ];
  gl.bindVertexArray(highlightVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, highlightBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(c), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 12, 0);

  // A unit circle in the XZ plane, as line segments: scaled to each field radius.
  const segments = 64;
  const ring = [];
  for (let i = 0; i < segments; i++) {
    const a0 = (i / segments) * Math.PI * 2;
    const a1 = ((i + 1) / segments) * Math.PI * 2;
    ring.push(Math.cos(a0), 0, Math.sin(a0), Math.cos(a1), 0, Math.sin(a1));
  }
  ringVao = gl.createVertexArray();
  const ringBuffer = gl.createBuffer();
  gl.bindVertexArray(ringVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, ringBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(ring), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 12, 0);

  skyVao = gl.createVertexArray();
  gl.bindVertexArray(null);
}

/* ---------------------------------------------------------------- *
 *  Init
 * ---------------------------------------------------------------- */

export function initRenderer() {
  gl = canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'high-performance' });
  if (!gl) {
    fail('This browser could not create a WebGL2 context.');
    return false;
  }

  try {
    blockProg = createProgram(BLOCK_VS, BLOCK_FS);
    skyProg = createProgram(SKY_VS, SKY_FS);
    lineProg = createProgram(LINE_VS, LINE_FS);
  } catch (err) {
    fail(String(err && err.message || err));
    return false;
  }

  drawAtlas();
  atlasTexture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, atlasTexture);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlasCanvas);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_2D, null);

  buildLineBuffers();
  setMeshInvalidator(rebuildAroundBlock);
  resize();
  return true;
}

export function atlasDataURL() {
  return atlasCanvas.toDataURL();
}

/* ---------------------------------------------------------------- *
 *  Resize / projection helpers
 * ---------------------------------------------------------------- */

export function resize() {
  if (!canvas) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(1, Math.floor(window.innerWidth * dpr));
  const h = Math.max(1, Math.floor(window.innerHeight * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  viewW = w;
  viewH = h;
}

const mat4 = () => new Float32Array(16);

function perspective(out, fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
  out[0] = f / aspect; out[1] = 0; out[2] = 0; out[3] = 0;
  out[4] = 0; out[5] = f; out[6] = 0; out[7] = 0;
  out[8] = 0; out[9] = 0; out[10] = (far + near) * nf; out[11] = -1;
  out[12] = 0; out[13] = 0; out[14] = 2 * far * near * nf; out[15] = 0;
  return out;
}

function lookAt(out, ex, ey, ez, cx, cy, cz, ux, uy, uz) {
  let zx = ex - cx, zy = ey - cy, zz = ez - cz;
  let l = Math.hypot(zx, zy, zz) || 1;
  zx /= l; zy /= l; zz /= l;

  let xx = uy * zz - uz * zy, xy = uz * zx - ux * zz, xz = ux * zy - uy * zx;
  l = Math.hypot(xx, xy, xz) || 1;
  xx /= l; xy /= l; xz /= l;

  const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;

  out[0] = xx; out[1] = yx; out[2] = zx; out[3] = 0;
  out[4] = xy; out[5] = yy; out[6] = zy; out[7] = 0;
  out[8] = xz; out[9] = yz; out[10] = zz; out[11] = 0;
  out[12] = -(xx * ex + xy * ey + xz * ez);
  out[13] = -(yx * ex + yy * ey + yz * ez);
  out[14] = -(zx * ex + zy * ey + zz * ez);
  out[15] = 1;
  return out;
}

function multiply(out, a, b) {
  for (let c = 0; c < 4; c++) {
    const b0 = b[c * 4], b1 = b[c * 4 + 1], b2 = b[c * 4 + 2], b3 = b[c * 4 + 3];
    out[c * 4]     = a[0] * b0 + a[4] * b1 + a[8]  * b2 + a[12] * b3;
    out[c * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9]  * b2 + a[13] * b3;
    out[c * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[c * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

const proj = mat4();
const view = mat4();
const vp = mat4();

/* ---------------------------------------------------------------- *
 *  Draw
 * ---------------------------------------------------------------- */

const SUN = (() => {
  const v = [0.42, 0.72, 0.28];
  const l = Math.hypot(v[0], v[1], v[2]);
  return new Float32Array([v[0] / l, v[1] / l, v[2] / l]);
})();

const FOG_COLOR = [0.72, 0.85, 0.97];
const FOG_NEAR = 34, FOG_FAR = 112;

function drawSky(aspect, now) {
  gl.useProgram(skyProg.program);
  const u = skyProg.uniforms;
  gl.uniform3f(u.uCam, camPos[0], camPos[1], camPos[2]);
  gl.uniform3f(u.uRight, camRight[0], camRight[1], camRight[2]);
  gl.uniform3f(u.uUp, camUp[0], camUp[1], camUp[2]);
  gl.uniform3f(u.uFwd, camDir[0], camDir[1], camDir[2]);
  gl.uniform1f(u.uTanHalfFov, Math.tan((72 * Math.PI / 180) / 2));
  gl.uniform1f(u.uAspect, aspect);
  gl.uniform3f(u.uSun, SUN[0], SUN[1], SUN[2]);
  gl.uniform1f(u.uTime, now);
  gl.uniform1f(u.uFlip, isFlipped() ? 1 : 0);

  gl.bindVertexArray(skyVao);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.bindVertexArray(null);
}

function drawWorld(now) {
  gl.useProgram(blockProg.program);
  const u = blockProg.uniforms;
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, atlasTexture);
  gl.uniform1i(u.uTex, 0);
  gl.uniformMatrix4fv(u.uVP, false, vp);
  gl.uniform3f(u.uCam, camPos[0], camPos[1], camPos[2]);
  gl.uniform3f(u.uFogColor, FOG_COLOR[0], FOG_COLOR[1], FOG_COLOR[2]);
  gl.uniform1f(u.uFogNear, FOG_NEAR);
  gl.uniform1f(u.uFogFar, FOG_FAR);
  gl.uniform1f(u.uTime, now);
  gl.uniform1f(u.uFlip, isFlipped() ? 1 : 0);

  // Opaque terrain.
  gl.uniform1f(u.uAlpha, 1);
  gl.uniform1f(u.uWater, 0);
  for (let i = 0; i < chunks.length; i++) {
    const mesh = chunks[i] && chunks[i].opaque;
    if (!mesh) continue;
    gl.bindVertexArray(mesh.vao);
    gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_INT, 0);
  }

  // Translucent water.
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.depthMask(false);
  gl.uniform1f(u.uAlpha, 0.82);
  gl.uniform1f(u.uWater, 1);
  for (let i = 0; i < chunks.length; i++) {
    const mesh = chunks[i] && chunks[i].water;
    if (!mesh) continue;
    gl.bindVertexArray(mesh.vao);
    gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_INT, 0);
  }
  gl.depthMask(true);
  gl.disable(gl.BLEND);
  gl.bindVertexArray(null);
}

function drawHighlight(target) {
  if (!target) return;
  gl.useProgram(lineProg.program);
  gl.uniformMatrix4fv(lineProg.uniforms.uVP, false, vp);
  gl.uniform3f(lineProg.uniforms.uOffset, target.x, target.y, target.z);
  gl.uniform1f(lineProg.uniforms.uScale, 1);
  gl.uniform4f(lineProg.uniforms.uColor, 0.06, 0.07, 0.08, 0.85);
  gl.bindVertexArray(highlightVao);
  gl.drawArrays(gl.LINES, 0, 24);
  gl.bindVertexArray(null);
}

/** The crystal-field spheres: a bright rim ring at the field's height plus a
 *  wider, fainter one below, flaring when the field is about to pulse. */
function drawFields(now) {
  if (fields.length === 0) return;
  gl.useProgram(lineProg.program);
  gl.uniformMatrix4fv(lineProg.uniforms.uVP, false, vp);
  gl.bindVertexArray(ringVao);

  for (const field of fields) {
    const charge = Math.max(field.pulse, 1 - field.timer / 3);      // last 3s brighten
    const alpha = 0.24 + Math.max(0, charge) * 0.62;
    const shimmer = 0.9 + 0.1 * Math.sin(now * 2.2 + field.x * 0.1);

    gl.uniform3f(lineProg.uniforms.uOffset, field.x, field.y - 1.2, field.z);
    gl.uniform1f(lineProg.uniforms.uScale, field.radius);
    gl.uniform4f(lineProg.uniforms.uColor, 0.82, 0.70, 1.0, alpha * shimmer);
    gl.drawArrays(gl.LINES, 0, 128);

    gl.uniform3f(lineProg.uniforms.uOffset, field.x, field.y - 9, field.z);
    gl.uniform1f(lineProg.uniforms.uScale, field.radius * 0.7);
    gl.uniform4f(lineProg.uniforms.uColor, 0.46, 0.30, 0.9, alpha * 0.5);
    gl.drawArrays(gl.LINES, 0, 128);
  }
  gl.bindVertexArray(null);
}

export function draw() {
  if (!gl) return;
  const now = performance.now() / 1000;
  const aspect = viewW / viewH;

  perspective(proj, (72 * Math.PI) / 180, aspect, 0.08, 320);
  lookAt(view,
    camPos[0], camPos[1], camPos[2],
    camPos[0] + camDir[0], camPos[1] + camDir[1], camPos[2] + camDir[2],
    0, isFlipped() ? -1 : 1, 0);
  multiply(vp, proj, view);

  gl.viewport(0, 0, viewW, viewH);
  gl.clearColor(FOG_COLOR[0], FOG_COLOR[1], FOG_COLOR[2], 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

  gl.disable(gl.DEPTH_TEST);
  gl.depthMask(false);
  drawSky(aspect, now);

  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LEQUAL);
  gl.depthMask(true);
  drawWorld(now);

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  // The highlight target is a 6-block ray from the eye, same reach as mining.
  drawHighlight(raycast(camPos[0], camPos[1], camPos[2], camDir[0], camDir[1], camDir[2], REACH));
  drawFields(now);
  gl.disable(gl.BLEND);
}

export { canvas };
