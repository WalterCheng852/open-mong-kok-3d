// Sunlight and shade for the whole district from one small texture, so phones get building shadows without a shadow map.
// The sun never moves, so for every ground texel the height its shade reaches is worked out once at boot: any point in the
// world below that height is in shadow. A second channel holds how closed-in the street is, which dims the sky light.
import * as THREE from 'three';
import { abs, float, max, mix, normalWorld, positionWorld, smoothstep, texture, uniform, vec2 } from 'three/tsl';

// Afternoon sun from the south-west, 59 degrees up: about a quarter of the carriageways lie in building shade and the
// rest in sun, so most streets show both.
export const SUN = new THREE.Vector3(-192, 520, 246).normalize();
const TEXEL = 2, MAX_HEIGHT = 128; // metres; taller shade is clipped, which only lights the tops of towers
const WALL_OFFSET = 2.4; // a wall reads the ground in front of it, not its own building

// Height of the solid world per texel. Buildings are scan-converted from their outlines; decks from their ribbons.
export function heightRaster({ x0, z0, width, height }, footprints, roads = []) {
  const heights = new Float32Array(width * height), hits = [];
  const fill = (pts, top) => {
    let low = Infinity, high = -Infinity;
    for (const p of pts) { low = Math.min(low, p[1]); high = Math.max(high, p[1]); }
    for (let row = Math.max(0, Math.floor((low - z0) / TEXEL)); row <= Math.min(height - 1, Math.floor((high - z0) / TEXEL)); row++) {
      const z = z0 + (row + .5) * TEXEL; hits.length = 0;
      for (let k = 0; k < pts.length; k++) {
        const a = pts[k], b = pts[(k + 1) % pts.length];
        if ((a[1] > z) !== (b[1] > z)) hits.push(a[0] + (z - a[1]) * (b[0] - a[0]) / (b[1] - a[1]));
      }
      hits.sort((a, b) => a - b);
      for (let k = 0; k + 1 < hits.length; k += 2) {
        const from = Math.max(0, Math.round((hits[k] - x0) / TEXEL)), to = Math.min(width, Math.round((hits[k + 1] - x0) / TEXEL));
        for (let col = from; col < to; col++) heights[row * width + col] = Math.max(heights[row * width + col], top);
      }
    }
  };
  for (const { pts, h } of footprints) fill(pts, h);
  for (const r of roads) for (let i = 1; i < r.p.length; i++) {
    const top = Math.min(r.y[i], r.y[i - 1]) - .4; // the deck itself stays in the sun
    if (top < 2.5) continue;
    const a = r.p[i - 1], b = r.p[i], length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const nx = (b[1] - a[1]) / length * r.w / 2, nz = -(b[0] - a[0]) / length * r.w / 2;
    fill([[a[0] + nx, a[1] + nz], [b[0] + nx, b[1] + nz], [b[0] - nx, b[1] - nz], [a[0] - nx, a[1] - nz]], top);
  }
  return heights;
}

// Walk away from the sun one column at a time; each texel inherits its sunward neighbour's shade, lowered by the sun's slope.
export function sweepShade(heights, width, height, sun = SUN) {
  const shade = Float32Array.from(heights), stepX = Math.sign(sun.x), slope = Math.abs(sun.z / sun.x);
  const drop = TEXEL * Math.hypot(1, slope) * sun.y / Math.hypot(sun.x, sun.z);
  for (let i = 1; i < width; i++) {
    const col = stepX < 0 ? i : width - 1 - i, from = col + stepX;
    const shift = (Math.round(slope * i) - Math.round(slope * (i - 1))) * Math.sign(sun.z);
    for (let row = 0; row < height; row++) {
      const source = row + shift;
      if (source < 0 || source >= height) continue;
      const reach = shade[source * width + from] - drop, at = row * width + col;
      if (reach > shade[at]) shade[at] = reach;
    }
  }
  return shade;
}

// Mean of the nearby building heights (each capped), by two running sums: 0 in the open, near 1 in a narrow lane.
function closeness(heights, width, height, radius = 7, cap = 24) {
  const pass = (source, lines, length, lineStep, step) => {
    const out = new Float32Array(source.length);
    for (let line = 0; line < lines; line++) {
      let sum = 0;
      const at = k => source[line * lineStep + Math.max(0, Math.min(length - 1, k)) * step];
      for (let k = -radius; k <= radius; k++) sum += at(k);
      for (let k = 0; k < length; k++) { out[line * lineStep + k * step] = sum / (2 * radius + 1); sum += at(k + radius + 1) - at(k - radius); }
    }
    return out;
  };
  const capped = heights.map(h => Math.min(h, cap) / cap);
  return pass(pass(capped, height, width, width, 1), width, height, 1, width);
}

export function groundMask(shade, width, height) {
  const mask = Float32Array.from(shade, v => (v > .9 ? 1 : 0)), across = new Float32Array(mask.length), out = new Float32Array(mask.length);
  const WEIGHTS = [.0625, .25, .375, .25, .0625];
  for (let row = 0; row < height; row++) for (let col = 0; col < width; col++) {
    let sum = 0; for (let k = -2; k <= 2; k++) sum += WEIGHTS[k + 2] * mask[row * width + Math.max(0, Math.min(width - 1, col + k))];
    across[row * width + col] = sum;
  }
  for (let row = 0; row < height; row++) for (let col = 0; col < width; col++) {
    let sum = 0; for (let k = -2; k <= 2; k++) sum += WEIGHTS[k + 2] * across[Math.max(0, Math.min(height - 1, row + k)) * width + col];
    out[row * width + col] = sum;
  }
  return out;
}

export function createSunShade(data, footprints, bounds, isElevated) {
  const x0 = bounds.minX - 60, z0 = bounds.minZ - 60;
  const width = Math.ceil((bounds.maxX + 60 - x0) / TEXEL), height = Math.ceil((bounds.maxZ + 60 - z0) / TEXEL);
  const frame = { x0, z0, width, height };
  const heights = heightRaster(frame, footprints, data.roads.filter(r => r.y && isElevated(r)));
  const shade = sweepShade(heights, width, height), closed = closeness(heights, width, height);
  // A tree shades the ground beside it, not its own crown: a low patch where its shadow falls.
  const lean = Math.hypot(SUN.x, SUN.z) / SUN.y, flat = Math.hypot(SUN.x, SUN.z);
  for (const [x, z, h = 7, crown = 5] of data.trees || []) {
    const cx = (x - SUN.x / flat * lean * h * .65 - x0) / TEXEL, cz = (z - SUN.z / flat * lean * h * .65 - z0) / TEXEL, r = Math.max(1, crown * .42 / TEXEL);
    for (let row = Math.floor(cz - r); row <= cz + r; row++) for (let col = Math.floor(cx - r); col <= cx + r; col++) {
      if (row < 0 || col < 0 || row >= height || col >= width || (row - cz) ** 2 + (col - cx) ** 2 > r * r) continue;
      shade[row * width + col] = Math.max(shade[row * width + col], 1.6);
    }
  }
  // Reach jumps from nothing to a whole building between two texels, and blending that jump draws an edge in 2 m
  // scallops. On the road the edge comes from a blurred yes/no mask instead: its halfway line is straight.
  const onRoad = groundMask(shade, width, height);
  const pixels = new Uint8Array(width * height * 4);
  for (let i = 0; i < shade.length; i++) {
    pixels[i * 4] = Math.min(255, Math.round(Math.max(0, shade[i]) / MAX_HEIGHT * 255));
    pixels[i * 4 + 1] = Math.round(Math.min(1, closed[i]) * 255);
    pixels[i * 4 + 2] = Math.round(onRoad[i] * 255); pixels[i * 4 + 3] = 255;
  }
  const map = new THREE.DataTexture(pixels, width, height, THREE.RGBAFormat);
  map.name = 'sun-shade'; map.minFilter = map.magFilter = THREE.LinearFilter; map.unpackAlignment = 1; map.needsUpdate = true;

  const at = positionWorld.xz.add(normalWorld.xz.mul(WALL_OFFSET)).sub(vec2(x0, z0)).div(vec2(width * TEXEL, height * TEXEL));
  const read = texture(map, at), reach = read.r.mul(MAX_HEIGHT);
  const sunColour = uniform(new THREE.Color()), skyColour = uniform(new THREE.Color());
  // Inside the box of real shadows round the car (sun-shadow.js) the baked shade steps aside; `on` is 0 without them.
  const near = { on: uniform(0), centre: uniform(new THREE.Vector3()), right: uniform(new THREE.Vector3(1, 0, 0)), up: uniform(new THREE.Vector3(0, 0, 1)), half: uniform(1) };
  const fromCentre = positionWorld.sub(near.centre), side = max(abs(fromCentre.dot(near.right)), abs(fromCentre.dot(near.up)));
  const real = near.on.mul(float(1).sub(smoothstep(.86, .97, side.div(near.half))));
  const aloft = smoothstep(.35, 1.5, reach.sub(positionWorld.y)), grounded = smoothstep(.36, .64, read.b);
  const lit = float(1).sub(mix(grounded, aloft, smoothstep(.2, .5, positionWorld.y))).max(real);
  // Closed-in streets lose sky light near the ground and regain it with height.
  const open = float(1).sub(read.g.mul(.55).mul(float(1).sub(smoothstep(0, 28, positionWorld.y))));
  return { map, near, sunColour, skyColour, sunNode: sunColour.mul(lit), skyNode: skyColour.mul(open),
    // For checks: the shade height at a point of the map, in metres.
    reachAt: (x, z) => shade[Math.floor((z - z0) / TEXEL) * width + Math.floor((x - x0) / TEXEL)] };
}
