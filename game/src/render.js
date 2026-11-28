// Skyfall Blocks — the WebGL2 renderer.
//
// One file owns every GPU object: the two shader programs, the pixel atlas
// painted at load time, one opaque and one water mesh per chunk, the sky pass,
// the block highlight and the crystal-field rings. It also runs the day-night
// clock: a keyframed palette tints the sky and every block, the sun's height
// reshapes the distance fog, and water gets an animated shimmer of its own.
//
// Camera state comes from player.js; block data from world.js. Nothing here
// mutates the world.

import {
  ATLAS_PIXELS, ATLAS_TILES, CHUNK_X, CHUNK_Z, REACH, WORLD_CHUNKS, clamp, mulberry32,
} from './config.js';
import { buildChunk, fields, raycast, setMeshInvalidator } from './world.js';
import { camDir, camPos, camRight, camUp, getFov, isFlipped, state } from './player.js';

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
    overlay.hidden = false;
    overlay.innerHTML =
      '<section class="card error"><p class="eyebrow">WEBGL2 REQUIRED</p>' +
      '<h1>SKYFALL BLOCKS</h1><p class="sub">this browser cannot start the renderer</p>' +
      '<p class="foot">' + message + '</p></section>';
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
 *  Block shader
 * ---------------------------------------------------------------- */

const BLOCK_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec2 aUV;
layout(location = 2) in float aLight;
layout(location = 3) in float aFace;
uniform mat4 uVP;
out vec2 vUV;
out float vLight;
out float vFace;
out vec3 vWorld;
void main() {
  vUV = aUV;
  vLight = aLight;
  vFace = aFace;
  vWorld = aPos;
  gl_Position = uVP * vec4(aPos, 1.0);
}`;

const BLOCK_FS = `#version 300 es
precision highp float;
in vec2 vUV;
in float vLight;
in float vFace;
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
uniform float uNight;
uniform float uUnderwater;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uDayTint;
uniform float uAmbient;

out vec4 outColor;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

vec3 faceNormal(int f) {
  if (f == 0) return vec3( 1.0,  0.0,  0.0);
  if (f == 1) return vec3(-1.0,  0.0,  0.0);
  if (f == 2) return vec3( 0.0,  1.0,  0.0);
  if (f == 3) return vec3( 0.0, -1.0,  0.0);
  if (f == 4) return vec3( 0.0,  0.0,  1.0);
  return vec3( 0.0,  0.0, -1.0);
}

// Hand-tuned gains over the baked face shade and AO. Tops catch the luminary,
// undersides sink, and the four sides step apart so a smooth wall still reads
// as six planes without any geometry change.
float faceGain(int f) {
  if (f == 0) return 1.00;
  if (f == 1) return 0.93;
  if (f == 2) return 1.06;
  if (f == 3) return 0.87;
  if (f == 4) return 0.98;
  return 0.95;
}

void main() {
  int face = int(vFace + 0.5);
  vec3 n = faceNormal(face);
  vec3 viewDir = normalize(uCam - vWorld);

  vec3 base;
  float spec = 0.0;
  float fresnel = 0.0;
  float shimmer = 0.0;

  if (uWater > 0.5) {
    // The surface is animated in world space, so a wide lake has no repeating
    // per-block seam. Three travelling trains give a slow swell, a cross ripple
    // and a long drift; their slope becomes a water normal for the sun glint.
    vec2 p = vWorld.xz;
    float t = uTime;
    float w1 = sin(p.x * 0.66 + t * 1.24);
    float w2 = cos(p.y * 0.84 - t * 0.98);
    float w3 = sin((p.x + p.y) * 0.37 + t * 0.61);

    vec2 slope = vec2(
      cos(p.x * 0.66 + t * 1.24) * 0.66,
      -sin(p.y * 0.84 - t * 0.98) * 0.84
    );
    vec3 wn = normalize(vec3(slope.x * 0.20, 1.0, slope.y * 0.20));

    // A finer fourth train adds the shimmer that reads as moving water even
    // when the camera is still; the three broad trains carry the swell.
    float ripple = sin(p.x * 3.15 + t * 2.05 + sin(p.y * 2.40 - t * 1.30))
                 * sin(p.y * 2.85 - t * 1.75 + cos(p.x * 1.90 + t * 0.90));

    base = vec3(0.105, 0.345, 0.535);
    base += (w1 * 0.5 + w2 * 0.5) * 0.042 + w3 * 0.016;
    base += vec3(0.075, 0.120, 0.135) * ripple * 0.55;

    // Twinkling glints: sparse world-space cells that catch the light for a
    // moment, then fade as the phase moves on.
    vec2 cell = floor(p * 3.2);
    float h = hash21(cell);
    float phase = fract(uTime * 0.7 + h);
    float glint = smoothstep(0.86, 1.0, sin(phase * 6.2831853) * 0.5 + 0.5);
    shimmer = step(0.86, h) * glint;

    vec3 halfway = normalize(uSunDir + viewDir);
    spec = pow(max(dot(wn, halfway), 0.0), 110.0) * (0.55 + 0.45 * uSunColor.g);
    float sparkle = pow(max(dot(wn, normalize(uSunDir + viewDir)), 0.0), 420.0) * shimmer;
    fresnel = pow(1.0 - max(dot(wn, viewDir), 0.0), 3.0);

    base = mix(base, vec3(0.46, 0.67, 0.84), fresnel * 0.36);
    base *= mix(0.55, 1.0, uAmbient);
    base += vec3(0.55, 0.72, 0.86) * sparkle * 1.25;

    // Water is dimmer and bluer under a night sky.
    base *= mix(vec3(1.0), vec3(0.62, 0.70, 0.92), uNight * 0.7);
  } else {
    base = texture(uTex, vUV).rgb;
  }

  float gain = faceGain(face);
  float sunFace = max(dot(n, uSunDir), 0.0);
  float moonFace = max(dot(n, -uSunDir), 0.0);

  float lighting = vLight * gain * (uAmbient * 0.92 + sunFace * 0.24);
  lighting += moonFace * 0.055 * uNight;
  vec3 col = base * lighting * uDayTint;

  // Sky-island band: blocks higher than the tree line read violet, so the zone
  // you will walk on upside down is legible from the ground.
  float band = smoothstep(30.0, 44.0, vWorld.y);
  col *= mix(vec3(1.0), vec3(0.82, 0.77, 1.05), band * (1.0 - uNight * 0.4));

  // Reverse-gravity crystals breathe: the mesher wrote a light above 1.5 for
  // them, and their glow deliberately ignores the daylight tint.
  float emissive = step(1.5, vLight);
  float pulse = 0.76 + 0.24 * sin(uTime * 2.3 + vWorld.y * 0.9 + vWorld.x * 0.31);
  vec3 glow = base * (1.15 + 0.26 * pulse) + vec3(0.05, 0.14, 0.18) * pulse;
  col = mix(col, glow, emissive);

  // Inverted gravity cools the whole view toward dusk-violet.
  if (uFlip > 0.5) {
    col = mix(col, col * vec3(0.85, 0.81, 1.16) + vec3(0.012, 0.0, 0.03), 0.68);
  }

  // Sun glint rides on top of the water shade, before the fog.
  col += uSunColor * spec * (1.0 - emissive) * 0.9;

  // Distance fog. Two smoothsteps give a soft shoulder at the near edge and a
  // fully opaque far edge; the day-night clock pulls the pair in at night and
  // underwater, where the fog colour shifts to lake blue as well.
  float dist = distance(vWorld, uCam);
  float fog = smoothstep(uFogNear, uFogFar, dist);
  fog = fog * fog * (3.0 - 2.0 * fog);
  vec3 fogCol = uFogColor;
  if (uUnderwater > 0.5) fogCol = mix(fogCol, vec3(0.055, 0.17, 0.27), 0.85);
  col = mix(col, fogCol, fog);

  // Underwater also drinks a slice of the red channel out of nearby terrain.
  if (uUnderwater > 0.5) col *= vec3(0.82, 0.94, 1.02);

  outColor = vec4(col, uAlpha);
}`;

/* ---------------------------------------------------------------- *
 *  Sky shader
 * ---------------------------------------------------------------- */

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
uniform vec3 uSunDir;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uBelow;
uniform vec3 uSunColor;
uniform vec3 uCloudColor;
uniform float uTanHalfFov;
uniform float uAspect;
uniform float uTime;
uniform float uFlip;
uniform float uNight;
uniform float uUnderwater;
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

  float h = clamp(dir.y, -1.0, 1.0);

  // Zenith-to-horizon gradient, with a darker below-horizon bowl so the world
  // seems to stand on something when you look down from an island.
  vec3 col = mix(uHorizon, uZenith, pow(max(h, 0.0), 0.52));
  col = mix(col, uBelow, clamp(-h * 4.2, 0.0, 1.0));

  // The sun: a hard disc, a soft bloom, and a warm band that rides the horizon
  // at dawn and dusk (faded out entirely at night).
  float sun = max(dot(dir, uSunDir), 0.0);
  col += uSunColor * pow(sun, 2200.0) * 2.8;
  col += uSunColor * pow(sun, 48.0) * 0.18;
  col += uSunColor * pow(1.0 - abs(h), 7.0) * 0.11 * (1.0 - uNight);

  // Moon opposite the sun, plus a star field that lights up as night falls.
  vec3 moonDir = -uSunDir;
  float moon = max(dot(dir, moonDir), 0.0);
  col += vec3(0.74, 0.82, 1.0) * pow(moon, 1100.0) * 1.7 * uNight;
  col += vec3(0.35, 0.42, 0.66) * pow(moon, 26.0) * 0.10 * uNight;

  if (uNight > 0.02 && dir.y > -0.12) {
    vec3 cell = floor(normalize(dir) * 175.0);
    float seed = hash(cell.xz + cell.y * 7.13 + 3.7);
    float star = step(0.9974, seed);
    float twinkle = 0.66 + 0.34 * sin(uTime * 1.8 + seed * 51.0);
    col += vec3(0.86, 0.93, 1.0) * star * twinkle * uNight * 1.4;
  }

  // Two cloud decks at different heights and drift speeds. The lower deck is
  // denser and darker, which gives the sky some depth without a texture.
  if (dir.y > 0.015) {
    float t = (92.0 - uCam.y) / dir.y;
    if (t > 0.0) {
      vec2 cp = (uCam.xz + dir.xz * t) * 0.068 + vec2(uTime * 0.012, uTime * 0.004);
      float n = noise(cp) * 0.56 + noise(cp * 2.8 + 13.0) * 0.29 + noise(cp * 6.0 - 7.0) * 0.15;
      float shade = 0.84 + 0.16 * noise(cp * 9.0);
      float a = smoothstep(0.56, 0.64, n) * smoothstep(0.05, 0.30, dir.y) * 0.9;
      col = mix(col, uCloudColor * shade, a);

      vec2 cp2 = (uCam.xz + dir.xz * t * 1.7) * 0.11 + vec2(uTime * 0.02, -uTime * 0.006);
      float n2 = noise(cp2 * 1.4 + 5.0);
      float a2 = smoothstep(0.62, 0.70, n2) * smoothstep(0.08, 0.34, dir.y) * 0.42;
      col = mix(col, uCloudColor * 0.78, a2);
    }
  }

  // Inverted gravity turns the whole sky dusk-violet.
  col = mix(col, mix(col, vec3(0.36, 0.24, 0.52), 0.62), uFlip);

  // Underwater the sky closes in to a blue-green murk.
  if (uUnderwater > 0.5) col = mix(col, vec3(0.035, 0.13, 0.22), 0.90);

  outColor = vec4(col, 1.0);
}`;

/* ---------------------------------------------------------------- *
 *  Line shader (highlight + field rings)
 * ---------------------------------------------------------------- */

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
 *  Procedural texture atlas (4 × 4 tiles of 16 × 16 pixels)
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
  cactus: ['#4d8b3c', '#55963f', '#478236', '#5c9e46', '#4a8a39'],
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

  fillTile(0, PALETTE.grass, 11);
  fillTile(2, PALETTE.dirt, 23);
  fillTile(3, PALETTE.stone, 37);
  fillTile(4, PALETTE.sand, 53);

  // 1: grass side — dirt with a ragged grass cap.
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

  // 5: bark streaks, 6: log rings.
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

  // 7: leaves with dark gaps, 8: water with pale streaks.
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

  // 9: reverse-gravity crystal — a bright faceted shard on a dark crust.
  {
    const [ox, oy] = tileOrigin(9);
    for (let y = 0; y < TILE; y++) {
      for (let x = 0; x < TILE; x++) {
        const dx = x - 7.5, dy = y - 7.5;
        const facet = Math.sin((dx + dy) * 0.95) * 0.5 + 0.5;
        const core = Math.hypot(dx, dy) < 6.2;
        actx.fillStyle = core
          ? PALETTE.crystal[Math.min(PALETTE.crystal.length - 1,
              Math.floor(facet * 3) + (Math.hypot(dx, dy) < 3 ? 2 : 0))]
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

  // 10: cactus skin — ribbed bands with pale spines.
  {
    fillTile(10, PALETTE.cactus, 167);
    const [ox, oy] = tileOrigin(10);
    const rnd = mulberry32(173);
    for (let x = 1; x < TILE; x += 4) {
      actx.fillStyle = 'rgba(22,64,20,0.45)';
      actx.fillRect(ox + x, oy, 1, TILE);
    }
    for (let i = 0; i < 14; i++) {
      actx.fillStyle = 'rgba(226,240,196,0.55)';
      actx.fillRect(ox + Math.floor(rnd() * TILE), oy + Math.floor(rnd() * TILE), 1, 1);
    }
  }
}

let atlasTexture = null;

/* ---------------------------------------------------------------- *
 *  Vertex buffers
 * ---------------------------------------------------------------- */

const STRIDE = 7 * 4;   // position(3) + uv(2) + light(1) + face(1)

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

  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, STRIDE, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, STRIDE, 12);
  gl.enableVertexAttribArray(2);
  gl.vertexAttribPointer(2, 1, gl.FLOAT, false, STRIDE, 20);
  gl.enableVertexAttribArray(3);
  gl.vertexAttribPointer(3, 1, gl.FLOAT, false, STRIDE, 24);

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
 *  Highlight cube, field rings and sky quad
 * ---------------------------------------------------------------- */

let highlightVao = null;
let ringVao = null;
let skyVao = null;

function buildLineBuffers() {
  highlightVao = gl.createVertexArray();
  const highlightBuffer = gl.createBuffer();
  const e = 0.002;
  const a = -e, b = 1 + e;
  const cube = [
    a, a, a,  b, a, a,   b, a, a,  b, a, b,
    b, a, b,  a, a, b,   a, a, b,  a, a, a,
    a, b, a,  b, b, a,   b, b, a,  b, b, b,
    b, b, b,  a, b, b,   a, b, b,  a, b, a,
    a, a, a,  a, b, a,   b, a, a,  b, b, a,
    b, a, b,  b, b, b,   a, a, b,  a, b, b,
  ];
  gl.bindVertexArray(highlightVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, highlightBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(cube), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 12, 0);

  // A unit circle in the XZ plane, as line segments, scaled per field radius.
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
 *  Day-night clock and palette
 * ---------------------------------------------------------------- */

const DAY_LENGTH = 240;          // seconds for one full cycle
let dayPhase = 0.16;             // 0 dawn, 0.25 noon, 0.5 dusk, 0.75 midnight
let dayPaused = false;
let lastNow = 0;

/** Jump the clock to a phase (0..1) and optionally hold it there for a shot. */
export function setDayPhase(phase, paused = true) {
  dayPhase = ((phase % 1) + 1) % 1;
  dayPaused = paused;
}

export function setDayCyclePaused(paused) {
  dayPaused = !!paused;
}

export function getDayPhase() {
  return dayPhase;
}

/**
 * Palette keyframes around the cycle. `tint` multiplies every block colour,
 * `ambient` scales the light, and `night` drives stars, the moon, the fog pull-in
 * and the cooler water. Neighbouring stops are blended with a smoothstep so the
 * sky never steps between keyframes.
 */
const SKY_STOPS = [
  {
    t: 0.00,
    zenith: [0.20, 0.24, 0.48], horizon: [0.99, 0.62, 0.40], below: [0.32, 0.27, 0.38],
    sun: [1.00, 0.62, 0.36], cloud: [1.00, 0.78, 0.70],
    tint: [1.06, 0.94, 0.90], ambient: 0.80, night: 0.30,
  },
  {
    t: 0.16,
    zenith: [0.14, 0.40, 0.80], horizon: [0.68, 0.85, 0.99], below: [0.45, 0.62, 0.76],
    sun: [1.00, 0.95, 0.86], cloud: [1.00, 1.00, 1.00],
    tint: [1.00, 1.00, 1.00], ambient: 1.00, night: 0.00,
  },
  {
    t: 0.34,
    zenith: [0.15, 0.42, 0.82], horizon: [0.76, 0.89, 1.00], below: [0.50, 0.66, 0.80],
    sun: [1.00, 0.98, 0.92], cloud: [1.00, 1.00, 1.00],
    tint: [1.01, 1.00, 0.98], ambient: 1.00, night: 0.00,
  },
  {
    t: 0.50,
    zenith: [0.22, 0.13, 0.36], horizon: [0.98, 0.46, 0.38], below: [0.30, 0.21, 0.34],
    sun: [1.00, 0.48, 0.28], cloud: [1.00, 0.68, 0.60],
    tint: [1.04, 0.86, 0.84], ambient: 0.76, night: 0.18,
  },
  {
    t: 0.62,
    zenith: [0.07, 0.07, 0.22], horizon: [0.45, 0.28, 0.46], below: [0.12, 0.10, 0.18],
    sun: [0.50, 0.50, 0.80], cloud: [0.40, 0.30, 0.44],
    tint: [0.80, 0.76, 0.95], ambient: 0.64, night: 0.60,
  },
  {
    t: 0.78,
    zenith: [0.012, 0.025, 0.090], horizon: [0.050, 0.080, 0.180], below: [0.020, 0.030, 0.070],
    sun: [0.55, 0.65, 0.95], cloud: [0.14, 0.16, 0.26],
    tint: [0.55, 0.62, 0.88], ambient: 0.50, night: 1.00,
  },
  {
    t: 1.00,
    zenith: [0.20, 0.24, 0.48], horizon: [0.99, 0.62, 0.40], below: [0.32, 0.27, 0.38],
    sun: [1.00, 0.62, 0.36], cloud: [1.00, 0.78, 0.70],
    tint: [1.06, 0.94, 0.90], ambient: 0.80, night: 0.30,
  },
];

const vecLerp = (a, b, t) => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

function sampleSky(phase) {
  let i = 0;
  while (i < SKY_STOPS.length - 2 && phase > SKY_STOPS[i + 1].t) i++;
  const a = SKY_STOPS[i], b = SKY_STOPS[i + 1];
  let t = clamp((phase - a.t) / (b.t - a.t || 1), 0, 1);
  t = t * t * (3 - 2 * t);
  return {
    zenith: vecLerp(a.zenith, b.zenith, t),
    horizon: vecLerp(a.horizon, b.horizon, t),
    below: vecLerp(a.below, b.below, t),
    sun: vecLerp(a.sun, b.sun, t),
    cloud: vecLerp(a.cloud, b.cloud, t),
    tint: vecLerp(a.tint, b.tint, t),
    ambient: a.ambient + (b.ambient - a.ambient) * t,
    night: a.night + (b.night - a.night) * t,
  };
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
 *  Resize and matrix helpers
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
 *  Drawing
 * ---------------------------------------------------------------- */

const sunDir = [0, 1, 0];

function updateSun(phase) {
  const elevation = Math.sin(phase * Math.PI * 2);
  const azimuth = Math.cos(phase * Math.PI * 2);
  const len = Math.hypot(azimuth * 0.74, elevation, 0.34) || 1;
  sunDir[0] = (azimuth * 0.74) / len;
  sunDir[1] = elevation / len;
  sunDir[2] = 0.34 / len;
}

function drawSky(aspect, now, sky, underwater) {
  gl.useProgram(skyProg.program);
  const u = skyProg.uniforms;
  gl.uniform3f(u.uCam, camPos[0], camPos[1], camPos[2]);
  gl.uniform3f(u.uRight, camRight[0], camRight[1], camRight[2]);
  gl.uniform3f(u.uUp, camUp[0], camUp[1], camUp[2]);
  gl.uniform3f(u.uFwd, camDir[0], camDir[1], camDir[2]);
  gl.uniform3f(u.uSunDir, sunDir[0], sunDir[1], sunDir[2]);
  gl.uniform3f(u.uZenith, sky.zenith[0], sky.zenith[1], sky.zenith[2]);
  gl.uniform3f(u.uHorizon, sky.horizon[0], sky.horizon[1], sky.horizon[2]);
  gl.uniform3f(u.uBelow, sky.below[0], sky.below[1], sky.below[2]);
  gl.uniform3f(u.uSunColor, sky.sun[0], sky.sun[1], sky.sun[2]);
  gl.uniform3f(u.uCloudColor, sky.cloud[0], sky.cloud[1], sky.cloud[2]);
  gl.uniform1f(u.uTanHalfFov, Math.tan((getFov() * Math.PI / 180) / 2));
  gl.uniform1f(u.uAspect, aspect);
  gl.uniform1f(u.uTime, now);
  gl.uniform1f(u.uFlip, isFlipped() ? 1 : 0);
  gl.uniform1f(u.uNight, sky.night);
  gl.uniform1f(u.uUnderwater, underwater ? 1 : 0);

  gl.bindVertexArray(skyVao);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.bindVertexArray(null);
}

function drawWorld(now, sky, fogColor, fogNear, fogFar, underwater) {
  gl.useProgram(blockProg.program);
  const u = blockProg.uniforms;
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, atlasTexture);
  gl.uniform1i(u.uTex, 0);
  gl.uniformMatrix4fv(u.uVP, false, vp);
  gl.uniform3f(u.uCam, camPos[0], camPos[1], camPos[2]);
  gl.uniform3f(u.uFogColor, fogColor[0], fogColor[1], fogColor[2]);
  gl.uniform1f(u.uFogNear, fogNear);
  gl.uniform1f(u.uFogFar, fogFar);
  gl.uniform1f(u.uTime, now);
  gl.uniform1f(u.uFlip, isFlipped() ? 1 : 0);
  gl.uniform1f(u.uNight, sky.night);
  gl.uniform1f(u.uUnderwater, underwater ? 1 : 0);
  gl.uniform3f(u.uSunDir, sunDir[0], sunDir[1], sunDir[2]);
  gl.uniform3f(u.uSunColor, sky.sun[0], sky.sun[1], sky.sun[2]);
  gl.uniform3f(u.uDayTint, sky.tint[0], sky.tint[1], sky.tint[2]);
  gl.uniform1f(u.uAmbient, sky.ambient);

  // Opaque terrain.
  gl.uniform1f(u.uAlpha, 1);
  gl.uniform1f(u.uWater, 0);
  for (let i = 0; i < chunks.length; i++) {
    const mesh = chunks[i] && chunks[i].opaque;
    if (!mesh) continue;
    gl.bindVertexArray(mesh.vao);
    gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_INT, 0);
  }

  // Translucent water after the opaque pass.
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.depthMask(false);
  gl.uniform1f(u.uAlpha, underwater ? 0.72 : 0.82);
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

/** Crystal-field rings: a bright rim at the field height, a fainter echo below,
 *  both flaring as the pulse timer runs out. */
function drawFields(now) {
  if (fields.length === 0) return;
  gl.useProgram(lineProg.program);
  gl.uniformMatrix4fv(lineProg.uniforms.uVP, false, vp);
  gl.bindVertexArray(ringVao);

  for (const field of fields) {
    const charge = Math.max(field.pulse, 1 - field.timer / 3);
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

/**
 * Distance fog, tuned to the sky: near the horizon the fog is the horizon
 * colour, so the map edge dissolves instead of ending. High sun opens the fog
 * to the far wall; night and rain-dark phases pull it in and cool it.
 */
function fogFor(sky, underwater) {
  if (underwater) {
    const near = 1.4;
    const far = 26 + 8 * sky.ambient;
    return { color: [0.045, 0.150, 0.240], near, far };
  }
  const elevation = Math.max(0, sunDir[1]);
  const colour = vecLerp(sky.horizon, sky.below, 0.26 - 0.10 * elevation);
  // Sunset warms the fog a little; night pushes it toward the blue below.
  const warm = Math.max(0, 0.42 - Math.abs(sunDir[1]) * 2.2) * (1 - sky.night);
  colour[0] += warm * 0.10;
  colour[1] += warm * 0.035;
  const near = 26 + 16 * sky.ambient - 8 * sky.night;
  const far = 118 + 62 * elevation - 34 * sky.night;
  return { color: colour, near, far };
}

export function draw() {
  if (!gl) return;

  const now = performance.now() / 1000;
  const rawDt = lastNow ? Math.min(now - lastNow, 0.1) : 0;
  lastNow = now;
  if (!dayPaused) dayPhase = (dayPhase + rawDt / DAY_LENGTH) % 1;

  updateSun(dayPhase);
  const sky = sampleSky(dayPhase);
  const aspect = viewW / viewH;
  const underwater = !!state.inWater;
  const fog = fogFor(sky, underwater);
  const fov = getFov() * Math.PI / 180;

  perspective(proj, fov, aspect, 0.08, 360);
  lookAt(view,
    camPos[0], camPos[1], camPos[2],
    camPos[0] + camDir[0], camPos[1] + camDir[1], camPos[2] + camDir[2],
    0, isFlipped() ? -1 : 1, 0);
  multiply(vp, proj, view);

  gl.viewport(0, 0, viewW, viewH);
  gl.clearColor(fog.color[0], fog.color[1], fog.color[2], 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

  gl.disable(gl.DEPTH_TEST);
  gl.depthMask(false);
  drawSky(aspect, now, sky, underwater);

  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LEQUAL);
  gl.depthMask(true);
  drawWorld(now, sky, fog.color, fog.near, fog.far, underwater);

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  drawHighlight(raycast(camPos[0], camPos[1], camPos[2], camDir[0], camDir[1], camDir[2], REACH));
  drawFields(now);
  gl.disable(gl.BLEND);
}

export { canvas };
