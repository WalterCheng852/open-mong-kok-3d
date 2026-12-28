// Visible ends for every drivable road that stops in the data: a row of water-filled barriers where the kerb
// already stops the car, and site hoarding behind major roads so the view does not run on into empty ground.
// The map simply ends there; these are a game boundary, not a claim about real road works.
import * as THREE from 'three';
import { vec3, mix, step, fract, time } from 'three/tsl';
import { night, isSceneryRoad } from './world.js';

const UNIT = 1.2;         // barrier length along the row
const ROW_BACK = 3;      // simulated map-boundary setback, leaving room for the car's nose
const HOARD_OUT = 1.6;    // hoarding sits beyond the end node, where the car cannot reach
const HOARD_HEIGHT = 2.4;
const MAJOR = new Set(['trunk', 'trunk_link', 'primary', 'primary_link', 'secondary', 'secondary_link', 'tertiary', 'tertiary_link',
  'residential', 'unclassified', 'living_street']);

function barrierGeometry() {
  // Water barrier profile: wide foot, narrow ridge.
  const g = new THREE.BoxGeometry(UNIT - .06, .8, .5, 1, 1, 1);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) if (p.getY(i) > 0) { p.setZ(i, p.getZ(i) * .45); p.setX(i, p.getX(i) * .94); }
  g.translate(0, .4, 0); g.computeVertexNormals();
  return g;
}

// Dead ends of drivable roads. An end whose next metre and a half runs onto another road's surface joins it
// without sharing a node; a parallel carriageway ending alongside does not.
export function findRoadEnds(data) {
  const drivable = data.roads.filter(r => r.k !== 'pedestrian' && (!isSceneryRoad(r) || r.deck));
  const degree = new Map();
  for (const r of drivable) r.p.forEach((p, i) => { const k = p.join(','); degree.set(k, (degree.get(k) || 0) + (i === 0 || i === r.p.length - 1 ? 1 : 2)); });
  const cell = 60, grid = new Map();
  drivable.forEach((r, id) => r.p.forEach(p => { const k = Math.floor(p[0] / cell) + ',' + Math.floor(p[1] / cell); (grid.get(k) || grid.set(k, new Set()).get(k)).add(id); }));
  const touches = (x, z, own) => {
    const cx = Math.floor(x / cell), cz = Math.floor(z / cell);
    for (let i = -1; i <= 1; i++) for (let k = -1; k <= 1; k++) for (const id of grid.get((cx + i) + ',' + (cz + k)) || []) {
      const r = drivable[id]; if (r === own) continue;
      for (let s = 1; s < r.p.length; s++) {
        const a = r.p[s - 1], b = r.p[s], dx = b[0] - a[0], dz = b[1] - a[1];
        const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz || 1)));
        if (Math.hypot(a[0] + dx * t - x, a[1] + dz * t - z) < r.w / 2) return true;
      }
    }
    return false;
  };
  const ends = [];
  for (const r of drivable) {
    if (r.p.length < 2) continue;
    for (const [i, j] of [[0, 1], [r.p.length - 1, r.p.length - 2]]) {
      const p = r.p[i], q = r.p[j];
      if (degree.get(p.join(',')) !== 1 || (r.y && r.y[i] > .5)) continue;
      const dx = p[0] - q[0], dz = p[1] - q[1], length = Math.hypot(dx, dz);
      if (length < 2 || touches(p[0] + dx / length * 1.5, p[1] + dz / length * 1.5, r)) continue;
      ends.push({ road: r, x: p[0], z: p[1], ux: dx / length, uz: dz / length, w: r.w, major: MAJOR.has(r.k) });
    }
  }
  return ends;
}

export function createRoadEnds(data) {
  const ends = findRoadEnds(data);
  const group = new THREE.Group(); group.name = 'road-ends';
  const plastic = new THREE.MeshStandardNodeMaterial({ roughness: .55, metalness: 0 });
  const lampMat = new THREE.MeshBasicNodeMaterial();
  // Warning lamps flash together at night and sit dark by day.
  lampMat.colorNode = mix(vec3(.18, .11, .03), vec3(3.2, 1.5, .25), step(.5, fract(time.mul(1.1))).mul(night));
  const panelMat = new THREE.MeshStandardNodeMaterial({ color: new THREE.Color(.025, .07, .045), roughness: .8 });
  const capMat = new THREE.MeshStandardNodeMaterial({ color: new THREE.Color(.6, .6, .57), roughness: .8 });
  const barrier = barrierGeometry();
  const lamp = new THREE.BoxGeometry(.16, .16, .07).translate(0, .9, 0);
  const box = new THREE.BoxGeometry(1, 1, 1);

  const units = [], lamps = [], panels = [], caps = [], blocks = [], whites = new Set();
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), s = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  const place = (list, x, y, z, yaw, sx = 1, sy = 1, sz = 1) => { q.setFromAxisAngle(up, yaw); list.push(m.compose(v.set(x, y, z), q, s.set(sx, sy, sz)).clone()); };
  // Clip the enlarged boundary to other mapped carriageways, including clearance for the car body.
  // The same runs generate plastic, hoarding and colliders; no invisible full-width box spans a gap.
  const segments = new Map(), parallel = new Map(), cellSize = 40;
  for (const e of ends) {
    const peers = parallel.get(e.road) || new Set(); parallel.set(e.road, peers);
    for (const other of ends) if (Math.hypot(e.x - other.x, e.z - other.z) < 80 && e.ux * other.ux + e.uz * other.uz > .8) peers.add(other.road);
  }
  for (const road of data.roads) {
    if (road.k === 'pedestrian' || isSceneryRoad(road)) continue;
    for (let i = 1; i < road.p.length; i++) {
      const a = road.p[i - 1], b = road.p[i], dx = b[0] - a[0], dz = b[1] - a[1], radius = road.w / 2 + 2;
      const segment = { road, a, dx, dz, length2: dx * dx + dz * dz || 1, radius };
      for (let x = Math.floor((Math.min(a[0], b[0]) - radius) / cellSize); x <= Math.floor((Math.max(a[0], b[0]) + radius) / cellSize); x++) {
        for (let z = Math.floor((Math.min(a[1], b[1]) - radius) / cellSize); z <= Math.floor((Math.max(a[1], b[1]) + radius) / cellSize); z++) {
          const key = x + ',' + z;
          if (!segments.has(key)) segments.set(key, []);
          segments.get(key).push(segment);
        }
      }
    }
  }
  function occupied(x, z, own) {
    for (const s of segments.get(Math.floor(x / cellSize) + ',' + Math.floor(z / cellSize)) || []) {
      if (s.road === own || parallel.get(own)?.has(s.road)) continue;
      const t = Math.max(0, Math.min(1, ((x - s.a[0]) * s.dx + (z - s.a[1]) * s.dz) / s.length2));
      if (Math.hypot(x - s.a[0] - s.dx * t, z - s.a[1] - s.dz * t) < s.radius) return true;
    }
    return false;
  }
  // Twenty-metre returns stop an oblique approach sliding around a row end. These are game
  // boundary dimensions, not surveyed construction sites; parallel clipped road ends share the closure.
  const rowsToBuild = ends.flatMap(e => {
    const half = Math.ceil((e.w + 32) / UNIT) * UNIT / 2;
    return [e, ...[-1, 1].map(side => ({ ...e, major: false, side: true,
      x: e.x - e.ux * (ROW_BACK + 10) + e.uz * half * side + e.uz * side * ROW_BACK,
      z: e.z - e.uz * (ROW_BACK + 10) - e.ux * half * side - e.ux * side * ROW_BACK,
      ux: e.uz * side, uz: -e.ux * side, rowWidth: 20 }))];
  });
  for (const e of rowsToBuild) {
    const yaw = Math.atan2(e.ux, e.uz), lx = e.uz, lz = -e.ux;
    const width = e.rowWidth || e.w + 2 * 16, count = Math.max(2, Math.ceil(width / UNIT)), span = count * UNIT;
    const rx = e.x - e.ux * ROW_BACK, rz = e.z - e.uz * ROW_BACK;
    let start = -1;
    const finish = k => {
      if (start < 0) return;
      const half = (k - start) * UNIT / 2, off = -span / 2 + (start + k) * UNIT / 2;
      const x = rx + lx * off, z = rz + lz * off;
      blocks.push({ road: null, vertices: null, indices: null,
        parapets: [{ x, y: .45, z, hx: half, hy: .45, hz: .25, yaw }],
        minX: x - half - 1, maxX: x + half + 1, minZ: z - half - 1, maxZ: z + half + 1 });
      if (e.major) {
        const hx = x + e.ux * (HOARD_OUT + ROW_BACK), hz = z + e.uz * (HOARD_OUT + ROW_BACK);
        place(panels, hx, HOARD_HEIGHT / 2, hz, yaw, half * 2, HOARD_HEIGHT, .08);
        place(caps, hx, HOARD_HEIGHT - .04, hz, yaw, half * 2, .08, .12);
      }
      start = -1;
    };
    for (let k = 0; k < count; k++) {
      const off = -span / 2 + UNIT * (k + .5), x = rx + lx * off, z = rz + lz * off;
      const clear = !occupied(x, z, e.road) && (!e.major || !occupied(x + e.ux * (HOARD_OUT + ROW_BACK), z + e.uz * (HOARD_OUT + ROW_BACK), e.road));
      if (!clear) { finish(k); continue; }
      if (start < 0) start = k;
      place(units, x, 0, z, yaw); if (k % 2) whites.add(units.length - 1);
      if (k % 2 === 0) place(lamps, x, 0, z, yaw);
    }
    finish(count);
  }

  const instanced = (geometry, material, list, name) => {
    if (!list.length) return null;
    const mesh = new THREE.InstancedMesh(geometry, material, list.length);
    list.forEach((matrix, i) => mesh.setMatrixAt(i, matrix));
    mesh.frustumCulled = false; mesh.name = name; group.add(mesh);
    return mesh;
  };
  const rows = instanced(barrier, plastic, units, 'road-end-barriers');
  if (rows) {
    const red = new THREE.Color(.55, .045, .035), white = new THREE.Color(.82, .82, .78);
    units.forEach((_, i) => rows.setColorAt(i, whites.has(i) ? white : red));
  }
  instanced(lamp, lampMat, lamps, 'road-end-lamps');
  instanced(box, panelMat, panels, 'road-end-hoarding');
  instanced(box, capMat, caps, 'road-end-hoarding-caps');
  return { group, blocks, ends };
}
