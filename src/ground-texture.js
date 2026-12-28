// One tiling texture that gives asphalt and paving their grain, drawn once at boot so nothing is downloaded and the
// shader reads a picture (with mipmaps, so it cannot shimmer) instead of computing noise for every pixel.
// Red: stones in the asphalt. Green: cracks and sealed joints, 1 = none. Blue: broad stains and wear.
import * as THREE from 'three';

const SIZE = 512;

export function drawGround(size = SIZE) {
  let seed = 20261222;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const wrap = v => ((v % size) + size) % size, count = size * size;
  // Smooth noise that repeats at the tile edge: random values on a grid of `cells`, blended between.
  const noise = cells => {
    const grid = Float32Array.from({ length: cells * cells }, random), out = new Float32Array(count), ease = t => t * t * (3 - 2 * t);
    for (let y = 0; y < size; y++) {
      const v = y / size * cells, j = Math.floor(v), fy = ease(v - j), j1 = (j + 1) % cells;
      for (let x = 0; x < size; x++) {
        const u = x / size * cells, i = Math.floor(u), fx = ease(u - i), i1 = (i + 1) % cells;
        const top = grid[j * cells + i] * (1 - fx) + grid[j * cells + i1] * fx, low = grid[j1 * cells + i] * (1 - fx) + grid[j1 * cells + i1] * fx;
        out[y * size + x] = top * (1 - fy) + low * fy;
      }
    }
    return out;
  };
  const stones = new Float32Array(count).fill(.42);
  for (let n = 0; n < count / 9; n++) { // pale and dark chips, one to three texels wide
    const x = random() * size | 0, y = random() * size | 0, r = random() < .3 ? 2 : 1, tone = random() < .55 ? .55 + random() * .45 : random() * .25;
    for (let j = 0; j < r; j++) for (let i = 0; i <= r; i++) stones[wrap(y + j) * size + wrap(x + i)] = tone;
  }
  const cracks = new Float32Array(count).fill(1);
  for (let n = 0; n < 9; n++) { // wandering hairlines with a few branches; every third is a wider tar-sealed joint
    const sealed = n % 3 === 0;
    const walk = (x, y, angle, steps) => {
      for (let k = 0; k < steps; k++) {
        angle += (random() - .5) * (sealed ? .18 : .7); x += Math.cos(angle); y += Math.sin(angle);
        for (let j = 0; j < (sealed ? 3 : 1); j++) for (let i = 0; i < (sealed ? 3 : 1); i++) {
          const at = wrap(Math.floor(y) + j) * size + wrap(Math.floor(x) + i);
          cracks[at] = Math.min(cracks[at], sealed ? .72 : .45 + random() * .35);
        }
        if (!sealed && random() < .008) walk(x, y, angle + (random() < .5 ? 1 : -1), steps - k >> 1);
      }
    };
    walk(random() * size, random() * size, random() * Math.PI * 2, 120 + random() * 200);
  }
  const broad = [noise(4), noise(11), noise(37)], pixels = new Uint8Array(count * 4);
  for (let i = 0; i < count; i++) {
    pixels[i * 4] = stones[i] * 255;
    pixels[i * 4 + 1] = cracks[i] * 255;
    pixels[i * 4 + 2] = (broad[0][i] * .5 + broad[1][i] * .3 + broad[2][i] * .2) * 255;
    pixels[i * 4 + 3] = 255;
  }
  return pixels;
}

let shared = null;
export function groundTexture() {
  if (shared) return shared;
  const map = shared = new THREE.DataTexture(drawGround(), SIZE, SIZE, THREE.RGBAFormat);
  map.name = 'ground-grain';
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.magFilter = THREE.LinearFilter; map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true; map.anisotropy = 8; map.needsUpdate = true;
  return map;
}
