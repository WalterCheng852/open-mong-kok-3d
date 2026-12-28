// Surface state and CPU sampling of the existing MaterialX road puddles; no rendering is required.
export const SURFACE_GRIP = Object.freeze({ dry: .95, wet: .67, standingWater: .45 }); // driving.md D1 ranges
const WET_SECONDS = 90, DRY_SECONDS = 300; // provisional wetting/drying times, independent of graphics quality
const PUDDLE_SCALE = .13, ROAD_Y = .03; // existing world.js road shader coordinates
const PUDDLE_LOW = -.25, PUDDLE_HIGH = .45; // existing world.js smoothstep thresholds
const MATERIAL_GRIP = { line: .72, manhole: .55, crossing: .65 }; // provisional wet painted/metal surface factors
const CELL = 32; // provisional spatial lookup cell, metres
const clamp = n => Math.max(0, Math.min(1, n));
const mix = (a, b, t) => a + (b - a) * t;
const fade = t => t * t * t * (t * (t * 6 - 15) + 10);
const rot = (n, k) => (n << k) | (n >>> (32 - k));

// Port of Three r172 mx_hash_int_2 / mx_gradient_float_1 (MIT, Three.js authors).
// Keep uint32 wrapping: the road material uses the same MaterialX Perlin field.
function hash(x, y, z) {
  const seed = (0xdeadbeef + 12 + 13) >>> 0;
  let a = (seed + x) >>> 0, b = (seed + y) >>> 0, c = (seed + z) >>> 0;
  c = ((c ^ b) - rot(b, 14)) >>> 0;
  a = ((a ^ c) - rot(c, 11)) >>> 0;
  b = ((b ^ a) - rot(a, 25)) >>> 0;
  c = ((c ^ b) - rot(b, 16)) >>> 0;
  a = ((a ^ c) - rot(c, 4)) >>> 0;
  b = ((b ^ a) - rot(a, 14)) >>> 0;
  return ((c ^ b) - rot(b, 24)) >>> 0;
}
function gradient(h, x, y, z) {
  h &= 15;
  const u = h < 8 ? x : y, v = h < 4 ? y : h === 12 || h === 14 ? x : z;
  return (h & 1 ? -u : u) + (h & 2 ? -v : v);
}
function corner(ix, iy, iz, fx, fy, fz, dx, dy, dz) {
  return gradient(hash(ix + dx, iy + dy, iz + dz), fx - dx, fy - dy, fz - dz);
}
export function puddleAt(x, z) {
  x = Math.fround(x * PUDDLE_SCALE); z = Math.fround(z * PUDDLE_SCALE);
  const y = ROAD_Y * PUDDLE_SCALE, ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = x - ix, fy = y - iy, fz = z - iz, u = fade(fx), v = fade(fy), w = fade(fz);
  const noise = mix(mix(mix(corner(ix, iy, iz, fx, fy, fz, 0, 0, 0), corner(ix, iy, iz, fx, fy, fz, 1, 0, 0), u), mix(corner(ix, iy, iz, fx, fy, fz, 0, 1, 0), corner(ix, iy, iz, fx, fy, fz, 1, 1, 0), u), v),
    mix(mix(corner(ix, iy, iz, fx, fy, fz, 0, 0, 1), corner(ix, iy, iz, fx, fy, fz, 1, 0, 1), u), mix(corner(ix, iy, iz, fx, fy, fz, 0, 1, 1), corner(ix, iy, iz, fx, fy, fz, 1, 1, 1), u), v), w) * .982;
  const t = clamp((noise - PUDDLE_LOW) / (PUDDLE_HIGH - PUDDLE_LOW));
  return t * t * (3 - 2 * t);
}

export function createSurface(data = { roads: [] }, manholes = [], approaches = []) {
  let water = .5, rain = 1; // start on a wet road; weather.js sets the rain from then on
  const cells = new Map();
  function add(item, minX, minZ, maxX, maxZ) {
    for (let x = Math.floor(minX / CELL); x <= Math.floor(maxX / CELL); x++) for (let z = Math.floor(minZ / CELL); z <= Math.floor(maxZ / CELL); z++) {
      const key = `${x},${z}`;
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(item);
    }
  }
  for (const r of data.roads) {
    let along = 0;
    for (let i = 1; i < r.p.length; i++) {
      const a = r.p[i - 1], b = r.p[i], length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (!length) continue;
      add({ kind: 'line', x: a[0], z: a[1], dx: (b[0] - a[0]) / length, dz: (b[1] - a[1]) / length, length, along, road: r },
        Math.min(a[0], b[0]) - r.w / 2, Math.min(a[1], b[1]) - r.w / 2, Math.max(a[0], b[0]) + r.w / 2, Math.max(a[1], b[1]) + r.w / 2);
      along += length;
    }
  }
  for (const [x, z] of manholes) add({ kind: 'manhole', x, z }, x - .42, z - .42, x + .42, z + .42);
  // Existing white stop lines, not fabricated zebra crossings. Future crossing records use the same factor.
  for (const a of approaches) add({ ...a, kind: 'crossing' }, a.x - a.width, a.z - a.width, a.x + a.width, a.z + a.width);
  function materialAt(x, z) {
    let factor = 1;
    const nearby = cells.get(`${Math.floor(x / CELL)},${Math.floor(z / CELL)}`);
    if (!nearby) return factor;
    for (const s of nearby) {
      const px = x - s.x, pz = z - s.z;
      if (s.kind === 'manhole') { if (px * px + pz * pz < .42 ** 2) factor = Math.min(factor, MATERIAL_GRIP.manhole); continue; }
      const along = px * s.dx + pz * s.dz, across = Math.abs(px * s.dz - pz * s.dx);
      if (s.kind === 'crossing') { if (Math.abs(along) < .15 && across < s.width / 2) factor = Math.min(factor, MATERIAL_GRIP.crossing); continue; }
      const lanes = s.road.k === 'pedestrian' ? 0 : s.road.k === 'service' ? 1 : s.road.l;
      const laneWidth = s.road.w / Math.max(1, lanes), edge = (across + s.road.w / 2) / laneWidth;
      if (along >= 0 && along <= s.length && lanes >= 2 && across < s.road.w / 2 - 1.2 &&
        Math.min(edge - Math.floor(edge), Math.ceil(edge) - edge) * laneWidth < .07 && ((s.along + along) % 9) < 3.15) factor = Math.min(factor, MATERIAL_GRIP.line);
    }
    return mix(1, factor, Math.min(1, water * 2));
  }
  return {
    get water() { return water; }, get rain() { return rain; },
    get state() { return water < .25 ? 'dry' : water < .8 ? 'wet' : 'standingWater'; },
    get grip() { return water <= .5 ? mix(SURFACE_GRIP.dry, SURFACE_GRIP.wet, water * 2) : mix(SURFACE_GRIP.wet, SURFACE_GRIP.standingWater, (water - .5) * 2); },
    setRain(value) { rain = clamp(value); },
    set(state) { if (!(state in SURFACE_GRIP)) throw new Error('Unknown surface: ' + state); water = state === 'dry' ? 0 : state === 'wet' ? .5 : 1; },
    // Water settles at a depth set by how hard it rains: drizzle and rain leave a wet road, only heavy rain floods it.
    update(dt) {
      const target = rain > 0 ? .3 + .7 * rain : 0;
      water = clamp(water + Math.max(-dt / DRY_SECONDS, Math.min(rain * dt / WET_SECONDS, target - water)));
    },
    depthAt(x, z) { return Math.max(0, (water - .5) * 2) * puddleAt(x, z); },
    materialAt,
  };
}
