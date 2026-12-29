// Finds photographed buildings that end in mid-air and writes data/photo-skirts.json. The survey models were set down on
// their lowest corner, so on a slope the rest of the site hangs above the flat streets. Under each hanging outer wall the
// map draws plain render down to the ground, as the retaining walls and basements of such a hillside site would be.
// Usage: node tools/build-photo-skirts.mjs   (reads assets/real-lite and assets/real-additions; never writes them)
import fs from 'node:fs';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { createHydPavement } from '../src/hyd-pavement.js';

await MeshoptDecoder.ready;
const NORM = { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 };
const CTOR = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const G = 2, X0 = -1800, Z0 = -1800, W = 1800; // 2 m grid
const HIGH = 1.5;     // m: a wall that starts lower than this is close enough to the ground
const OVERHANG = 9;   // m: a hanging area no deeper than this, seen from what stands on the ground, is a bay, an arcade or a canopy
const BESIDE = 6;     // m: and next to what stands on the ground nothing is drawn, whatever the area
const MASS = 6;       // m from lowest to highest photo geometry: a building, not a bridge deck or a roof on posts
const MAX_DROP = 32;  // m
// Only where the ground really slopes: King's Park, Ho Man Tin, Kadoorie Hill and what lies east of them. On the flat
// land to the west an open base is a real one, with pillars, a bus station or a footbridge. The two boxes there were
// looked at one by one: a building left on one corner, and a podium with its lower floors missing.
const HILLS = 230, CHECKED = [[-1530, -545, -1480, -485], [-1100, -545, -1000, -380]];
// The railway yard at Mong Kok East: its photographed deck is thin and drawn in places only.
const YARD = [340, -330, 480, 40];
const within = (x, z, [x0, z0, x1, z1]) => x > x0 && x < x1 && z > z0 && z < z1;
const slopes = (x, z) => (x > HILLS && !within(x, z, YARD)) || CHECKED.some(box => within(x, z, box));

function triangles(file) {
  const b = fs.readFileSync(file), jsonLength = b.readUInt32LE(12), j = JSON.parse(b.subarray(20, 20 + jsonLength)), bin = b.subarray(20 + jsonLength + 8);
  const view = index => {
    const v = j.bufferViews[index], ext = v.extensions?.EXT_meshopt_compression;
    if (!ext) return new Uint8Array(bin.buffer, bin.byteOffset + (v.byteOffset || 0), v.byteLength).slice();
    const out = new Uint8Array(ext.count * ext.byteStride);
    MeshoptDecoder.decodeGltfBuffer(out, ext.count, ext.byteStride, new Uint8Array(bin.buffer, bin.byteOffset + (ext.byteOffset || 0), ext.byteLength), ext.mode, ext.filter);
    return out;
  };
  const out = [];
  for (const node of j.nodes) {
    if (node.mesh === undefined) continue;
    const t = node.translation || [0, 0, 0], s = node.scale || [1, 1, 1];
    for (const p of j.meshes[node.mesh].primitives) {
      const a = j.accessors[p.attributes.POSITION], data = view(a.bufferView), C = CTOR[a.componentType];
      const stride = (j.bufferViews[a.bufferView].byteStride || j.bufferViews[a.bufferView].extensions?.EXT_meshopt_compression?.byteStride || 12) / C.BYTES_PER_ELEMENT;
      const comps = new C(data.buffer, 0, data.byteLength / C.BYTES_PER_ELEMENT), offset = (a.byteOffset || 0) / C.BYTES_PER_ELEMENT;
      const norm = a.normalized ? NORM[a.componentType] : 1, P = new Float32Array(a.count * 3);
      for (let i = 0; i < a.count; i++) for (let k = 0; k < 3; k++) P[i * 3 + k] = comps[i * stride + offset + k] / norm * s[k] + t[k];
      const ia = j.accessors[p.indices], IC = CTOR[ia.componentType], idata = view(ia.bufferView);
      out.push({ P, I: new IC(idata.buffer, ia.byteOffset || 0, ia.count) });
    }
  }
  return out;
}

const cells = new Map();
for (const root of ['assets/real-lite/', 'assets/real-additions/']) for (const cell of JSON.parse(fs.readFileSync(root + 'index.json')).cells) {
  const key = cell.ix + ',' + cell.iz; // the place, whichever of its files a building came in
  (cells.get(key) || cells.set(key, []).get(key)).push(root + cell.f);
}
const low = new Float32Array(W * W).fill(Infinity), high = new Float32Array(W * W).fill(-Infinity), walls = [];
const index = (x, z) => Math.floor((z - Z0) / G) * W + Math.floor((x - X0) / G);
for (const [key, files] of cells) for (const file of files) for (const { P, I } of triangles(file)) {
  const spot = i => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];
  for (let t = 0; t < I.length; t += 3) {
    const [a, b, c] = [spot(I[t]), spot(I[t + 1]), spot(I[t + 2])], u = b.map((v, k) => v - a[k]), v = c.map((q, k) => q - a[k]);
    const steps = Math.min(80, Math.ceil(Math.max(Math.hypot(...u), Math.hypot(...v)) / 1.5)) || 1;
    for (let i = 0; i <= steps; i++) for (let k = 0; k <= steps - i; k++) {
      const [x, y, z] = a.map((q, n) => q + (u[n] * i + v[n] * k) / steps), at = index(x, z);
      if (y < low[at]) low[at] = y;
      if (y > high[at]) high[at] = y;
    }
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], size = Math.hypot(...n);
    if (size < .1 || Math.abs(n[1]) / size > .3) continue;
    for (const [p, q] of [[a, b], [b, c], [c, a]]) {
      const other = [a, b, c].find(r => r !== p && r !== q), length = Math.hypot(q[0] - p[0], q[2] - p[2]);
      if (length < .5 || Math.min(p[1], q[1]) < HIGH || Math.max(p[1], q[1]) > MAX_DROP) continue;
      if (Math.abs(p[1] - q[1]) > length * .6 || other[1] < Math.max(p[1], q[1]) - .01) continue; // the foot of its wall
      walls.push({ key, p, q, n: [n[0] / size, n[2] / size] });
    }
  }
}
// How far each spot is from photo geometry that reaches the ground: two sweeps over the grid.
const reach = new Float32Array(W * W).fill(1e6);
for (let i = 0; i < reach.length; i++) if (low[i] < HIGH) reach[i] = 0;
const D = G * Math.SQRT2;
for (let z = 1; z < W - 1; z++) for (let x = 1; x < W - 1; x++) { const i = z * W + x; reach[i] = Math.min(reach[i], reach[i - 1] + G, reach[i - W] + G, reach[i - W - 1] + D, reach[i - W + 1] + D); }
for (let z = W - 2; z > 0; z--) for (let x = W - 2; x > 0; x--) { const i = z * W + x; reach[i] = Math.min(reach[i], reach[i + 1] + G, reach[i + W] + G, reach[i + W + 1] + D, reach[i + W - 1] + D); }

// Hanging areas: neighbouring spots with nothing near the ground, deep enough and tall enough to be buildings.
const area = new Int32Array(W * W), good = new Set(), hanging = i => low[i] >= HIGH && low[i] <= MAX_DROP;
for (let start = 0, id = 0; start < area.length; start++) {
  if (area[start] || !hanging(start)) continue;
  const list = [start]; area[start] = ++id;
  let deep = 0, tall = 0;
  for (let n = 0; n < list.length; n++) {
    const i = list[n]; deep = Math.max(deep, reach[i]); if (high[i] - low[i] >= MASS) tall++;
    for (const k of [i - 1, i + 1, i - W, i + W]) if (!area[k] && hanging(k)) { area[k] = id; list.push(k); }
  }
  if (deep >= OVERHANG && tall >= 12 && tall / list.length > .12) good.add(id);
}
const data = JSON.parse(fs.readFileSync('data/mongkok.json')), pavement = createHydPavement(JSON.parse(fs.readFileSync('data/hyd-pavement.json')));
const roads = new Map(), CELL = 30;
for (const r of data.sourceRoads || data.roads) for (let i = 1; i < r.p.length; i++) {
  if (Math.max(r.y?.[i] ?? 0, r.y?.[i - 1] ?? 0) >= 2.5) continue;
  const s = { a: r.p[i - 1], b: r.p[i], w: r.w / 2 + .5 };
  for (let gx = Math.floor((Math.min(s.a[0], s.b[0]) - s.w) / CELL); gx <= Math.floor((Math.max(s.a[0], s.b[0]) + s.w) / CELL); gx++)
    for (let gz = Math.floor((Math.min(s.a[1], s.b[1]) - s.w) / CELL); gz <= Math.floor((Math.max(s.a[1], s.b[1]) + s.w) / CELL); gz++) { const k = gx + ',' + gz; (roads.get(k) || roads.set(k, []).get(k)).push(s); }
}
const onRoad = (x, z) => pavement.inRoad(x, z) || pavement.inFoot(x, z) || (roads.get(Math.floor(x / CELL) + ',' + Math.floor(z / CELL)) || []).some(({ a, b, w }) => {
  const dx = b[0] - a[0], dz = b[1] - a[1], t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(x - a[0] - dx * t, z - a[1] - dz * t) < w;
});
const out = {}, seen = new Set(), dropped = { flat: 0, road: 0, near: 0, deck: 0, lower: 0 }; let metres = 0, count = 0;
for (const { key, p, q, n } of walls) {
  const length = Math.hypot(q[0] - p[0], q[2] - p[2]), parts = Math.max(1, Math.round(length / 3));
  let run = null;
  const close = () => { if (run) { const [a, b] = run, id = [...a, ...b].map(v => Math.round(v * 2)).join(); if (!seen.has(id)) { seen.add(id); (out[key] ||= []).push([...a, ...b].map(v => +v.toFixed(2))); metres += Math.hypot(b[0] - a[0], b[2] - a[2]); count++; } run = null; } };
  for (let i = 0; i < parts; i++) {
    const at = t => p.map((v, k) => v + (q[k] - v) * t), a = at(i / parts), b = at((i + 1) / parts), m = at((i + .5) / parts), g = index(m[0], m[2]);
    let floor = Infinity, top = -Infinity;
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) { floor = Math.min(floor, low[g + dx + dz * W]); top = Math.max(top, high[g + dx + dz * W]); }
    const why = !slopes(m[0], m[2]) ? 'flat' : floor < m[1] - .6 ? 'lower' : reach[g] < (good.has(area[g]) ? BESIDE : OVERHANG) ? 'near' : top - m[1] < (good.has(area[g]) ? MASS / 2 : MASS) ? 'deck' : onRoad(m[0], m[2]) ? 'road' : null;
    if (why) { dropped[why]++; close(); continue; }
    if (run) run[1] = b; else run = [a, b];
  }
  close();
}
// Behind those walls a closed outline of each hanging area, for the stretches whose own foot was too broken to follow.
// It runs a step inside the building, so its top is tucked away, and in straight lines: marching squares, chained and
// simplified.
const inside = i => good.has(area[i]) && reach[i] >= BESIDE, core = i => inside(i) && [1, -1, W, -W].every(d => inside(i + d));
const next = new Map(), name = p => p[0] + ',' + p[1];
for (let gz = 2; gz < W - 3; gz++) for (let gx = 2; gx < W - 3; gx++) {
  const i = gz * W + gx, corner = [i, i + 1, i + W + 1, i + W].map(core), code = corner.reduce((s, v, k) => s + (v ? 1 << k : 0), 0);
  if (!code || code === 15) continue;
  const x = X0 + (gx + .5) * G, z = Z0 + (gz + .5) * G, side = [[x + G / 2, z], [x + G, z + G / 2], [x + G / 2, z + G], [x, z + G / 2]];
  // Always with the building on the same hand, so the pieces chain head to tail.
  for (let k = 0; k < 4; k++) if (corner[k] && !corner[(k + 1) % 4]) { let n = (k + 3) % 4; while (corner[n]) n = (n + 3) % 4; next.set(name(side[k]), [side[k], side[n]]); }
}
const simplify = p => {
  if (p.length < 3) return p;
  const [a, b] = [p[0], p.at(-1)], length = Math.hypot(b[0] - a[0], b[1] - a[1]); let far = 0, at = 0;
  for (let i = 1; i < p.length - 1; i++) { const d = length < .01 ? Math.hypot(p[i][0] - a[0], p[i][1] - a[1]) : Math.abs((b[0] - a[0]) * (p[i][1] - a[1]) - (b[1] - a[1]) * (p[i][0] - a[0])) / length; if (d > far) { far = d; at = i; } }
  return far < 1.6 ? [a, b] : [...simplify(p.slice(0, at + 1)).slice(0, -1), ...simplify(p.slice(at))];
};
let shell = 0;
while (next.size) {
  const line = []; let key = next.keys().next().value;
  while (next.has(key)) { const [a, b] = next.get(key); next.delete(key); if (!line.length) line.push(a); line.push(b); key = name(b); }
  if (line.length < 12) continue; // a loose piece a few metres wide
  const corners = simplify(line);
  for (let i = 1; i < corners.length; i++) {
    const [a, b] = [corners[i - 1], corners[i]], length = Math.hypot(b[0] - a[0], b[1] - a[1]), parts = Math.max(1, Math.round(length / 4)); let run = null;
    const heights = []; for (let t = 0; t <= parts; t++) { const g = index(a[0] + (b[0] - a[0]) * t / parts, a[1] + (b[1] - a[1]) * t / parts); if (hanging(g)) heights.push(low[g]); }
    if (!heights.length) continue;
    const y = +(heights.sort((u, v) => u - v)[heights.length >> 1] + .4).toFixed(1), at = t => [+(a[0] + (b[0] - a[0]) * t / parts).toFixed(1), +(a[1] + (b[1] - a[1]) * t / parts).toFixed(1)];
    const close = () => { if (run) { const [p, q] = run, key = Math.floor((p[0] + q[0]) / 300) + ',' + Math.floor((p[1] + q[1]) / 300); if (cells.has(key)) { (out[key] ||= []).push([p[0], y, p[1], q[0], y, q[1]]); shell++; } run = null; } };
    for (let t = 0; t < parts; t++) { const p = at(t), q = at(t + 1); if (!slopes((p[0] + q[0]) / 2, (p[1] + q[1]) / 2) || onRoad((p[0] + q[0]) / 2, (p[1] + q[1]) / 2)) { close(); continue; } if (run) run[1] = q; else run = [p, q]; }
    close();
  }
}
// Single buildings whose own foot is known edge by edge from the survey models: too near the ground on one side for the rules above.
for (const edges of Object.values(JSON.parse(fs.readFileSync('tools/photo-feet.json')).feet)) for (const e of edges) {
  const key = Math.floor((e[0] + e[3]) / 300) + ',' + Math.floor((e[2] + e[5]) / 300);
  if (!cells.has(key)) continue;
  (out[key] ||= []).push(e); count++;
}
fs.writeFileSync('data/photo-skirts.json', JSON.stringify(out) + '\n');
console.log(JSON.stringify({ cells: Object.keys(out).length, count, shell, areas: good.size, metres: Math.round(metres), candidates: walls.length, dropped, bytes: fs.statSync('data/photo-skirts.json').size }));
