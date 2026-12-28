// The light of every street lamp on the map, worked out once at boot into one small texture. Each lamp throws its light
// far along the road and only a little across it, as a road lantern does, and buildings stop it. Roads, pavements and
// the feet of walls read the sum, so a street is lit as one piece instead of as a row of painted discs.
import * as THREE from 'three';
import { float, mix, normalWorld, positionWorld, smoothstep, texture, vec2, vec3 } from 'three/tsl';
import { night } from './world.js';

const TEXEL = 1.5, HEAD = 9, REACH = 34, FULL = 2.4; // metres, metres, metres, and the light level that fills a texel
const COLOUR = [1, .62, .32], GAIN = 3.3;

// One light for the whole scene: every material reads the field through it. A wall stands on ground the buildings keep
// dark, so it reads the street in front of it; up the wall the light is gone a few metres above the lanterns.
export function createLampLight({ map, x0, z0, width, height }) {
  const light = new THREE.AmbientLight(), at = positionWorld.xz.add(normalWorld.xz.mul(2.8)).sub(vec2(x0, z0)).div(vec2(width * TEXEL, height * TEXEL));
  const field = texture(map, at), level = field.r.oneMinus().max(.004).log().negate().mul(FULL); // undoes the soft shoulder it is stored with
  // The lanterns hang about as high as a footbridge roof or a canopy: those get next to nothing on top. A road up there
  // has lamps of its own.
  const top = smoothstep(4.2, 6, positionWorld.y).mul(smoothstep(.35, .7, normalWorld.y)).mul(field.g.oneMinus());
  light.colorNode = vec3(...COLOUR).mul(mix(float(1), float(.04), top)).mul(level.div(level.mul(.22).add(1))).mul(smoothstep(5, 17, positionWorld.y).oneMinus()).mul(night).mul(GAIN);
  return light;
}

// Light on the ground from one lantern at `along` and `across` metres, 1 straight below it.
export function throwOf(along, across) {
  const r2 = along * along + across * across, slant = Math.sqrt(r2 + HEAD * HEAD), cos = HEAD / slant;
  if (r2 > REACH * REACH) return 0;
  const side = r2 ? along * along / r2 : 0, out = 1 - cos; // the beam is widest at about 65 degrees up and down the road
  const cut = Math.min(1, Math.max(0, (REACH - Math.sqrt(r2)) / 10));
  return cos * cos * cos * (1 + out * (2 * side + .6)) * cut * cut * (3 - 2 * cut);
}

export function bakeLampLight(spots, bounds, solid, roads = []) {
  const x0 = bounds.minX - 40, z0 = bounds.minZ - 40, width = Math.ceil((bounds.maxX + 40 - x0) / TEXEL), height = Math.ceil((bounds.maxZ + 40 - z0) / TEXEL);
  const level = new Float32Array(width * height), wall = new Uint8Array(width * height); // 0 not asked yet, 1 open, 2 building
  const blocked = (col, row) => {
    const i = row * width + col;
    if (!wall[i]) wall[i] = solid(x0 + (col + .5) * TEXEL, z0 + (row + .5) * TEXEL) ? 2 : 1;
    return wall[i] === 2;
  };
  const RAYS = 96, free = new Float32Array(RAYS + 1);
  for (const [px, pz, tx, tz] of spots) {
    const x = px + tx * 1.2, z = pz + tz * 1.2;
    // How far the light gets in each direction before a building, softened between neighbours.
    for (let k = 0; k < RAYS; k++) {
      const dx = Math.cos(k / RAYS * Math.PI * 2), dz = Math.sin(k / RAYS * Math.PI * 2);
      let r = TEXEL * 2;
      for (; r < REACH; r += TEXEL) {
        const col = Math.floor((x + dx * r - x0) / TEXEL), row = Math.floor((z + dz * r - z0) / TEXEL);
        if (col < 0 || row < 0 || col >= width || row >= height || blocked(col, row)) break;
      }
      free[k] = r;
    }
    free[RAYS] = free[0];
    // Lanterns age at their own pace; none shines exactly like the next one.
    const seed = Math.sin(px * 12.9898 + pz * 78.233) * 43758.5453, bright = .82 + .36 * (seed - Math.floor(seed));
    const c0 = Math.max(0, Math.floor((x - REACH - x0) / TEXEL)), c1 = Math.min(width - 1, Math.ceil((x + REACH - x0) / TEXEL));
    const r0 = Math.max(0, Math.floor((z - REACH - z0) / TEXEL)), r1 = Math.min(height - 1, Math.ceil((z + REACH - z0) / TEXEL));
    for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) {
      const dx = x0 + (col + .5) * TEXEL - x, dz = z0 + (row + .5) * TEXEL - z, r = Math.hypot(dx, dz);
      if (r >= REACH) continue;
      const turn = (Math.atan2(dz, dx) / (Math.PI * 2) + 1) % 1 * RAYS, k = Math.floor(turn), clear = free[k] + (free[k + 1] - free[k]) * (turn - k);
      const seen = Math.min(1, Math.max(0, (clear + 1.5 - r) / 3));
      if (seen) level[row * width + col] += throwOf(dx * tz - dz * tx, dx * tx + dz * tz) * bright * seen;
    }
  }
  // Arcades and set-back shopfronts lie inside the building outline: the light reaches a few metres in under them.
  for (let step = 0; step < 4; step++) {
    const before = level.slice();
    for (let row = 1; row < height - 1; row++) for (let col = 1; col < width - 1; col++) {
      const i = row * width + col;
      if (wall[i] === 2) level[i] = Math.max(before[i], .72 * Math.max(before[i - 1], before[i + 1], before[i - width], before[i + width]));
    }
  }
  const pixels = new Uint8Array(width * height * 2);
  // Where many lamps meet the eye and the camera both ease off: the sum is stored bent over, which also keeps
  // the dim edges fine-grained in eight bits.
  for (let i = 0; i < level.length; i++) pixels[i * 2] = Math.round(255 * (1 - Math.exp(-level[i] / FULL)));
  for (const { p, y, w } of roads) for (let i = 1; y && i < p.length; i++) { // the second channel: a road on a bridge
    if (Math.max(y[i - 1], y[i]) < 2.5) continue;
    const [ax, az] = p[i - 1], [bx, bz] = p[i], length = Math.hypot(bx - ax, bz - az) || 1, half = w / 2 + 1;
    for (let s = 0; s <= length; s += 1) for (let o = -half; o <= half; o += 1) {
      const col = Math.floor((ax + (bx - ax) * s / length + (bz - az) / length * o - x0) / TEXEL), row = Math.floor((az + (bz - az) * s / length - (bx - ax) / length * o - z0) / TEXEL);
      if (col >= 0 && row >= 0 && col < width && row < height) pixels[(row * width + col) * 2 + 1] = 255;
    }
  }
  const map = new THREE.DataTexture(pixels, width, height, THREE.RGFormat);
  map.name = 'lamp-light'; map.minFilter = map.magFilter = THREE.LinearFilter; map.unpackAlignment = 1; map.needsUpdate = true;
  return { map, x0, z0, width, height, levelAt: (x, z) => level[Math.floor((z - z0) / TEXEL) * width + Math.floor((x - x0) / TEXEL)] || 0 };
}
