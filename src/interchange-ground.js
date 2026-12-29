// Ground under and around the elevated interchanges: the leftover land between roads that used to be one flat
// grey-brown plane. Every dimension, colour and distance here is a game value (an approximation of how Hong Kong
// highway land looks), not survey data. Areas are derived from the map at load: a raster of the land that is not
// carriageway, building, sourced landcover, road-end barrier or elevated-pier footprint, within 40 m of an elevated
// scenery road. Under the decks it is bare concrete/gravel; elsewhere highway-verge grass with a low shrub band.
// Its boundary is a 1.8 m green chain-link fence 1.0 m outside the drivable road edge, with collision boxes that
// match the drawn posts, plinth and mesh. Fences are never built across a road, junction, crossing or barrier row.
import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { vec3, float, positionWorld, mx_noise_float, mix, fract, uv, step, max, attribute } from 'three/tsl';
import { isSceneryRoad, wet, night } from './world.js';

const STEP = 3;            // m, raster pitch
const ZONE = 40;           // m from an elevated road's edge in which land counts as interchange ground
const FADE = 10;           // m: grass and concrete fade out over this reach past ZONE rather than ending in a hard edge
const VERGE = 1;           // m between the drivable road edge and the fence
const DECK_SIDE = 1;       // m of shade each side of a deck
const FENCE_H = 1.8, FENCE_PANEL = 2.5, FENCE_THICK = .3, PLINTH_H = .2, POST = .08;
const SHRUB_H = .6, SHRUB_INSET = 1.5, SHRUB_WIDTH = 1.2, SHRUB_MIN_AREA_WIDTH = 6;
const CORNER = 4.5;        // m: junction discs the ground kerb leaves open beyond the road edge (createKerb)
const GROUND_Y = .014;
const CELL = 32;
const REACH_F = 12, REACH_G = 6; // distances beyond which a field value no longer matters, so lookups stay in one hash cell           // m, spatial hash

const sq = x => x * x;
function segment(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz || 1)));
  return { t, d: Math.hypot(px - ax - dx * t, pz - az - dz * t) };
}
function distance(px, pz, ax, az, bx, bz) { // no allocation: this runs for every raster corner
  const dx = bx - ax, dz = bz - az, t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(px - ax - dx * t, pz - az - dz * t);
}
function createHash() {
  const cells = new Map();
  return {
    add(item, x0, z0, x1, z1) {
      for (let i = Math.floor(x0 / CELL); i <= Math.floor(x1 / CELL); i++) for (let k = Math.floor(z0 / CELL); k <= Math.floor(z1 / CELL); k++) {
        const key = i + ',' + k; (cells.get(key) || cells.set(key, []).get(key)).push(item);
      }
    },
    cells() { return cells; },
    near(x, z, r, fn) {
      for (let i = Math.floor((x - r) / CELL); i <= Math.floor((x + r) / CELL); i++) for (let k = Math.floor((z - r) / CELL); k <= Math.floor((z + r) / CELL); k++) {
        const list = cells.get(i + ',' + k); if (list) for (const item of list) fn(item);
      }
    },
  };
}
const insideRing = (x, z, ring) => {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a[1] > z) !== (b[1] > z) && x < (b[0] - a[0]) * (z - a[1]) / (b[1] - a[1]) + a[0]) hit = !hit;
  }
  return hit;
};

export function buildInterchangeGround(data, { polygons = [], solids = [], approaches = [], walls = [], ends = [], trips = null } = {}) {
  const started = performance.now(), marks = {}, mark = name => { marks[name] = Math.round(performance.now() - started); };
  // ---- inputs, indexed
  const scenery = createHash(), ground = createHash(), blockers = createHash(), edges = createHash(), shapes = createHash();
  const sceneryRoads = data.roads.filter(r => isSceneryRoad(r) && r.k !== 'pedestrian');
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const r of sceneryRoads) for (let i = 1; i < r.p.length; i++) {
    const a = r.p[i - 1], b = r.p[i], hw = r.w / 2, s = { a, b, hw, y0: r.y[i - 1], y1: r.y[i], dx: b[0] - a[0], dz: b[1] - a[1], len2: (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2 || 1 };
    const reach = ZONE + FADE + hw + 4;
    scenery.add(s, Math.min(a[0], b[0]) - reach, Math.min(a[1], b[1]) - reach, Math.max(a[0], b[0]) + reach, Math.max(a[1], b[1]) + reach);
    minX = Math.min(minX, a[0], b[0]); maxX = Math.max(maxX, a[0], b[0]); minZ = Math.min(minZ, a[1], b[1]); maxZ = Math.max(maxZ, a[1], b[1]);
  }
  if (!sceneryRoads.length) return { empty: true, fence: { panels: [] }, blocks: [], stats: {} };
  const pad = ZONE + FADE + 12;
  const x0 = Math.floor((minX - pad) / STEP) * STEP, z0 = Math.floor((minZ - pad) / STEP) * STEP;
  const W = Math.ceil((maxX + pad - x0) / STEP) + 1, H = Math.ceil((maxZ + pad - z0) / STEP) + 1;

  // Ground roads: the same set the physics kerb treats as carriageway, plus pedestrian streets, which keep their paving.
  const nodes = new Map();
  for (const r of data.roads) {
    if (isSceneryRoad(r) && !r.deck) continue;
    const hw = r.w / 2;
    for (let i = 1; i < r.p.length; i++) {
      const a = r.p[i - 1], b = r.p[i];
      ground.add({ a, b, hw }, Math.min(a[0], b[0]) - hw - REACH_F, Math.min(a[1], b[1]) - hw - REACH_F, Math.max(a[0], b[0]) + hw + REACH_F, Math.max(a[1], b[1]) + hw + REACH_F);
    }
    if (r.k === 'pedestrian') continue;
    // Same junction rule as createKerb, whose discs stay drivable CORNER m past the widest road's edge.
    r.p.forEach((p, i) => {
      const key = p.join(','), n = nodes.get(key) || nodes.set(key, { p, ends: 0, r: 0 }).get(key);
      n.ends += i === 0 || i === r.p.length - 1 ? 1 : 2; n.r = Math.max(n.r, hw + CORNER);
      const a = r.p[i - 1], c = r.p[i + 1];
      if (a && c && (p[0] - a[0]) * (c[0] - p[0]) + (p[1] - a[1]) * (c[1] - p[1]) < .87 * Math.hypot(p[0] - a[0], p[1] - a[1]) * Math.hypot(c[0] - p[0], c[1] - p[1])) n.ends = 3;
    });
  }
  for (const n of nodes.values()) if (n.ends >= 3) ground.add({ disc: n.p, hw: n.r }, n.p[0] - n.r - REACH_F, n.p[1] - n.r - REACH_F, n.p[0] + n.r + REACH_F, n.p[1] + n.r + REACH_F);

  // Blockers keep fences and ground paint off things that already have their own footprint or collision.
  const block = (a, b, r) => blockers.add({ a, b, r }, Math.min(a[0], b[0]) - r - REACH_G, Math.min(a[1], b[1]) - r - REACH_G, Math.max(a[0], b[0]) + r + REACH_G, Math.max(a[1], b[1]) + r + REACH_G);
  for (const w of walls) block(w.a, w.b, w.kind === 'concrete' ? .27 : .125);
  for (const piece of ends) for (const q of piece.parapets || []) { // road-end barrier rows: the row's own length, plus the hoarding that stands up to 5 m behind it
    const cx = Math.cos(q.yaw) * q.hx, cz = -Math.sin(q.yaw) * q.hx;
    block([q.x - cx, q.z - cz], [q.x + cx, q.z + cz], q.hz + 5);
  }
  if (trips) for (const n of trips.nodes) { // kerb pickup points: 0.9 m past the road edge, as trips.js places them
    const next = trips.nodes[n.out[0]?.[0]];
    if (!next || n.road.k === 'pedestrian' || isSceneryRoad(n.road)) continue;
    const length = Math.hypot(next.x - n.x, next.z - n.z) || 1, off = n.road.w / 2 + .9;
    block([n.x + (next.z - n.z) / length * off, n.z - (next.x - n.x) / length * off], [n.x + (next.z - n.z) / length * off, n.z - (next.x - n.x) / length * off], 2);
  }
  for (const a of approaches) { // stop line, crossing and the 14 m run-up, across the road plus a pavement
    const w = a.road.w / 2 + 3;
    for (let s = 0; s <= 14; s += 2) { const x = a.x + a.dx * s, z = a.z + a.dz * s; block([x - a.dz * w, z + a.dx * w], [x + a.dz * w, z - a.dx * w], 1.5); }
  }
  for (const piece of solids) if (piece.vertices) for (let i = 0; i < piece.vertices.length; i += 3) {
    if (piece.vertices[i + 1] < .35) block([piece.vertices[i], piece.vertices[i + 2]], [piece.vertices[i], piece.vertices[i + 2]], 1.4);
  }
  const addRing = (ring, id) => {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      edges.add({ a, b, id }, Math.min(a[0], b[0]) - REACH_G, Math.min(a[1], b[1]) - REACH_G, Math.max(a[0], b[0]) + REACH_G, Math.max(a[1], b[1]) + REACH_G);
    }
  };
  const areas = [];
  const addArea = (outer, holes) => {
    const xs = outer.map(p => p[0]), zs = outer.map(p => p[1]), area = { outer, holes, id: areas.length };
    areas.push(area); addRing(outer, area.id); for (const h of holes) addRing(h, area.id);
    shapes.add(area, Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs));
  };
  const keep = (px0, pz0, px1, pz1) => px1 >= x0 - 40 && px0 <= x0 + W * STEP + 40 && pz1 >= z0 - 40 && pz0 <= z0 + H * STEP + 40;
  for (const b of data.buildings) {
    const xs = b.p.map(p => p[0]), zs = b.p.map(p => p[1]);
    if (keep(Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs))) addArea(b.p, []);
  }
  for (const p of polygons) {
    const xs = p.p.map(q => q[0]), zs = p.p.map(q => q[1]);
    if (keep(Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs))) addArea(p.p, p.holes || []);
  }

  mark('inputs');
  // ---- the field at a point (metres; positive = free interchange ground). Used by the raster and the fence tests.
  const eval_ = { dScen: 0, Z: 0, F: 0, G: 0, U: 0, dcn: 0, y: 0, L: 0 };
  function field(x, z, out = eval_) {
    let dScen = 99, U = -99, dcn = 1, y = 0;
    scenery.near(x, z, 0, s => {
      const t = Math.max(0, Math.min(1, ((x - s.a[0]) * s.dx + (z - s.a[1]) * s.dz) / s.len2)), d = Math.hypot(x - s.a[0] - s.dx * t, z - s.a[1] - s.dz * t);
      if (d - s.hw < dScen) dScen = d - s.hw;
      const under = s.hw + DECK_SIDE - d;
      if (under > U) { U = under; dcn = Math.min(1, d / (s.hw + DECK_SIDE)); y = s.y0 + (s.y1 - s.y0) * t; }
    });
    const Z = ZONE + FADE - dScen;
    let F = REACH_F, G = REACH_G, inside = false, dEdge = REACH_G;
    // Past the fade-out only Z is needed (it is the smallest field there), so skip the costly lookups.
    if (Z > 0) {
      ground.near(x, z, 0, s => {
        const d = s.disc ? Math.hypot(x - s.disc[0], z - s.disc[1]) - s.hw : distance(x, z, s.a[0], s.a[1], s.b[0], s.b[1]) - s.hw;
        // Junction discs get the same 1 m clearance as road edges.
        F = Math.min(F, d - VERGE);
      });
      blockers.near(x, z, 0, o => { G = Math.min(G, distance(x, z, o.a[0], o.a[1], o.b[0], o.b[1]) - o.r - .5); });
      edges.near(x, z, 0, e => { dEdge = Math.min(dEdge, distance(x, z, e.a[0], e.a[1], e.b[0], e.b[1])); });
      shapes.near(x, z, 0, area => {
        if (insideRing(x, z, area.outer) && !area.holes.some(h => insideRing(x, z, h))) inside = true;
      });
      G = Math.min(G, (inside ? -dEdge : dEdge) - .4);
      // Surveyed footways and carriageways are paved, however the estimated road widths leave them.
      if (G > -1 && (data.pavement?.inFoot(x, z) || data.pavement?.inRoad(x, z))) G = -1;
    }
    out.dScen = dScen; out.Z = Z; out.F = F; out.G = G; out.U = U; out.dcn = dcn; out.y = y;
    out.L = Math.min(F, G, Z);
    return out;
  }

  // ---- raster of corner values, computed only inside 32 m hash cells that an elevated road reaches
  const total = W * H;
  const Fgrid = new Float32Array(total).fill(-12), Lgrid = new Float32Array(total).fill(-12), Ugrid = new Float32Array(total).fill(-12);
  const Zgrid = new Float32Array(total).fill(-12), Dgrid = new Float32Array(total).fill(1);
  let evaluated = 0;
  const probe = {}, live = new Set(), hashCells = scenery.cells();
  for (const key of hashCells.keys()) live.add(key);
  for (const key of live) {
    const [ci, ck] = key.split(',').map(Number);
    // A whole cell more than ZONE + FADE + its half-diagonal from every deck holds no interchange ground.
    if (field((ci + .5) * CELL, (ck + .5) * CELL, probe).dScen - CELL * .71 > ZONE + FADE) continue;
    const i0 = Math.max(0, Math.ceil((ci * CELL - x0) / STEP)), i1 = Math.min(W - 1, Math.floor(((ci + 1) * CELL - 1e-6 - x0) / STEP));
    const j0 = Math.max(0, Math.ceil((ck * CELL - z0) / STEP)), j1 = Math.min(H - 1, Math.floor(((ck + 1) * CELL - 1e-6 - z0) / STEP));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const k = j * W + i, e = field(x0 + i * STEP, z0 + j * STEP); evaluated++;
      Fgrid[k] = e.F; Lgrid[k] = e.L; Ugrid[k] = Math.max(-12, e.U); Zgrid[k] = Math.max(-12, e.Z); Dgrid[k] = e.dcn;
    }
  }
  mark('raster'); marks.corners = evaluated;
  // Opening: ground narrower than ~6 m (pavement strips, gaps beside piers) stays as it was, so no fence or lawn
  // appears on a footpath. Chamfer distance transforms (3-4) erode then dilate; the +1.5 m slack keeps real edges.
  const OPEN_R = 3, SLACK = 1.5, MIN_AREA = 400;
  const distanceTo = inSet => {
    const d = new Float32Array(total), INF = 1e9;
    for (let k = 0; k < total; k++) d[k] = inSet[k] ? 0 : INF;
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const k = j * W + i; let m = d[k];
      if (i) m = Math.min(m, d[k - 1] + 3); if (j) { m = Math.min(m, d[k - W] + 3); if (i) m = Math.min(m, d[k - W - 1] + 4); if (i < W - 1) m = Math.min(m, d[k - W + 1] + 4); }
      d[k] = m;
    }
    for (let j = H - 1; j >= 0; j--) for (let i = W - 1; i >= 0; i--) {
      const k = j * W + i; let m = d[k];
      if (i < W - 1) m = Math.min(m, d[k + 1] + 3); if (j < H - 1) { m = Math.min(m, d[k + W] + 3); if (i < W - 1) m = Math.min(m, d[k + W + 1] + 4); if (i) m = Math.min(m, d[k + W - 1] + 4); }
      d[k] = m;
    }
    for (let k = 0; k < total; k++) d[k] = d[k] / 3 * STEP;
    return d;
  };
  // Land more than ZONE + FADE from any ground road is not interchange ground either: a viaduct over unmapped land or
  // water has nothing to fence from. The reach fades like the deck zone does.
  const nearRoad = new Uint8Array(total);
  for (let k = 0; k < total; k++) nearRoad[k] = Fgrid[k] < STEP && Zgrid[k] > -12 ? 1 : 0;
  const roadDistance = distanceTo(nearRoad);
  for (let k = 0; k < total; k++) {
    const reach = ZONE + FADE - roadDistance[k];
    if (reach < Zgrid[k]) Zgrid[k] = Math.max(-12, reach);
    if (reach < Lgrid[k]) Lgrid[k] = reach;
  }
  const solid = new Uint8Array(total), core = new Uint8Array(total);
  for (let k = 0; k < total; k++) solid[k] = Lgrid[k] > 0 ? 0 : 1;
  const clearance = distanceTo(solid);
  for (let k = 0; k < total; k++) core[k] = clearance[k] >= OPEN_R ? 1 : 0;
  const toCore = distanceTo(core);
  for (let k = 0; k < total; k++) if (Lgrid[k] > 0) Lgrid[k] = Math.min(Lgrid[k], OPEN_R + SLACK - toCore[k]);
  // Drop small isolated pieces (4-connected labels over the opened ground).
  const label = new Int32Array(total), stack = []; let components = 0, dropped = 0;
  for (let s0 = 0; s0 < total; s0++) {
    if (label[s0] || Lgrid[s0] <= 0) continue;
    const members = []; label[s0] = ++components; stack.push(s0);
    while (stack.length) {
      const k = stack.pop(); members.push(k);
      const i = k % W;
      for (const n of [i > 0 ? k - 1 : -1, i < W - 1 ? k + 1 : -1, k - W, k + W]) if (n >= 0 && n < total && !label[n] && Lgrid[n] > 0) { label[n] = components; stack.push(n); }
    }
    if (members.length * STEP * STEP < MIN_AREA) { for (const k of members) Lgrid[k] = -1; dropped++; }
  }
  mark('open');
  const sample = (grid, x, z) => { // bilinear lookup; outside the raster is no ground
    const fx = (x - x0) / STEP, fz = (z - z0) / STEP, i = Math.floor(fx), j = Math.floor(fz);
    if (i < 0 || j < 0 || i >= W - 1 || j >= H - 1) return -12;
    const tx = fx - i, tz = fz - j, k = j * W + i;
    return (grid[k] * (1 - tx) + grid[k + 1] * tx) * (1 - tz) + (grid[k + W] * (1 - tx) + grid[k + W + 1] * tx) * tz;
  };

  // ---- fill: clip each raster cell against a field, interpolating position, fade and shade at the cut.
  const stats = { cells: 0 };
  function fill(sign) {
    const pos = [], fade = [], shade = [], index = [];
    const corner = [[0, 0], [1, 0], [1, 1], [0, 1]], v = [0, 0, 0, 0];
    const cellValues = (i, j, ids) => {
      ids[0] = j * W + i; ids[1] = ids[0] + 1; ids[2] = ids[1] + W; ids[3] = ids[0] + W;
      let any = false, full = true;
      for (let c = 0; c < 4; c++) {
        v[c] = sign > 0 ? Math.min(Lgrid[ids[c]], Ugrid[ids[c]]) : Math.min(Lgrid[ids[c]], -Ugrid[ids[c]]);
        if (v[c] > 0) any = true; else full = false;
        if (Zgrid[ids[c]] < FADE) full = false;
      }
      return { any, full };
    };
    const ids = [0, 0, 0, 0];
    for (let j = 0; j < H - 1; j++) for (let i = 0; i < W - 1; i++) {
      const { any, full } = cellValues(i, j, ids);
      if (!any) continue;
      if (full && sign < 0) { // lawn interior: merge a row of whole cells into one quad (fade and shade are constant)
        let end = i + 1;
        while (end < W - 1 && cellValues(end, j, ids).full) end++;
        const base = pos.length / 3;
        for (const [px, pz] of [[i, j], [end, j], [end, j + 1], [i, j + 1]]) { pos.push(x0 + px * STEP, GROUND_Y, z0 + pz * STEP); fade.push(1); shade.push(1); }
        index.push(base, base + 1, base + 2, base, base + 2, base + 3);
        stats.cells += end - i; i = end - 1;
        continue;
      }
      cellValues(i, j, ids);
      const poly = [];
      for (let c = 0; c < 4; c++) {
        const n = (c + 1) % 4;
        if (v[c] > 0) poly.push([corner[c][0], corner[c][1], ids[c], ids[c]]);
        if ((v[c] > 0) !== (v[n] > 0)) { const t = v[c] / (v[c] - v[n]); poly.push([corner[c][0] + (corner[n][0] - corner[c][0]) * t, corner[c][1] + (corner[n][1] - corner[c][1]) * t, ids[c], ids[n], t]); }
      }
      if (poly.length < 3) continue;
      const base = pos.length / 3;
      for (const q of poly) {
        const [fx, fz, ia, ib, t = 0] = q, f = g => g[ia] + (g[ib] - g[ia]) * t;
        pos.push(x0 + (i + fx) * STEP, GROUND_Y, z0 + (j + fz) * STEP);
        fade.push(Math.max(0, Math.min(1, f(Zgrid) / FADE)));
        shade.push(f(Dgrid));
      }
      for (let c = 1; c < poly.length - 1; c++) index.push(base, base + c, base + c + 1);
      stats.cells++;
    }
    return { pos, fade, shade, index };
  }
  const concrete = fill(1), grass = fill(-1);
  mark('fill');

  // ---- fence: the F = 0 contour (1.0 m outside the road edge), linked into chains through shared raster edges.
  const crossing = (ia, ib) => { // point where F changes sign along a raster edge, plus a unique edge id
    const fa = Fgrid[ia], fb = Fgrid[ib], t = fa / (fa - fb);
    const ax = x0 + (ia % W) * STEP, az = z0 + Math.floor(ia / W) * STEP, bx = x0 + (ib % W) * STEP, bz = z0 + Math.floor(ib / W) * STEP;
    return { x: ax + (bx - ax) * t, z: az + (bz - az) * t, id: Math.min(ia, ib) * 2 + (Math.abs(ia - ib) === 1 ? 0 : 1) };
  };
  const pieces = [], byEdge = new Map();
  for (let j = 0; j < H - 1; j++) for (let i = 0; i < W - 1; i++) {
    const ids = [j * W + i, j * W + i + 1, (j + 1) * W + i + 1, (j + 1) * W + i];
    if (!ids.every(id => Zgrid[id] > 4)) continue; // fence ends before the fade-out begins
    const hits = [];
    for (let c = 0; c < 4; c++) {
      const a = ids[c], b = ids[(c + 1) % 4];
      if ((Fgrid[a] > 0) !== (Fgrid[b] > 0)) hits.push(crossing(a, b));
    }
    if (hits.length === 2) pieces.push([hits[0], hits[1]]);
    else if (hits.length === 4) { // saddle: join by the centre's sign
      const centre = (Fgrid[ids[0]] + Fgrid[ids[1]] + Fgrid[ids[2]] + Fgrid[ids[3]]) / 4;
      const pairs = (centre > 0) === (Fgrid[ids[0]] > 0) ? [[0, 3], [1, 2]] : [[0, 1], [2, 3]];
      for (const [p, q] of pairs) pieces.push([hits[p], hits[q]]);
    }
  }
  pieces.forEach((s, n) => { for (const h of s) (byEdge.get(h.id) || byEdge.set(h.id, []).get(h.id)).push(n); });
  const used = new Uint8Array(pieces.length), chains = [];
  for (let n = 0; n < pieces.length; n++) {
    if (used[n]) continue;
    used[n] = 1;
    const chain = [pieces[n][0], pieces[n][1]];
    for (const dir of [1, 0]) {
      for (;;) {
        const end = dir ? chain[chain.length - 1] : chain[0];
        const next = (byEdge.get(end.id) || []).find(m => !used[m]);
        if (next === undefined) break;
        used[next] = 1;
        const s = pieces[next], far = s[0].id === end.id ? s[1] : s[0];
        if (dir) chain.push(far); else chain.unshift(far);
      }
    }
    chains.push(chain);
  }

  mark('contour');
  // Resample each chain into panels ~2.5 m long and keep only those clear of everything else.
  const panels = [], shrubs = [];
  const gradient = { x: 0, z: 0 };
  const freeAt = (x, z, margin = 0, open = false) => { const e = field(x, z, probe); return e.F > -.01 && e.G > margin && e.Z > 4 && sample(Zgrid, x, z) > 4 && (!open || sample(Lgrid, x, z) > 0); };
  const outward = (x, z) => {
    const h = .5; gradient.x = field(x + h, z, probe).F - field(x - h, z, probe).F; gradient.z = field(x, z + h, probe).F - field(x, z - h, probe).F;
    const n = Math.hypot(gradient.x, gradient.z) || 1; gradient.x /= n; gradient.z /= n;
  };
  // A deck lower than 3.6 m would meet a 1.8 m fence, and low ramp ends touch a road: no fence there.
  const lowDeck = (x, z) => {
    let low = false;
    scenery.near(x, z, 0, s => {
      const { t, d } = segment(x, z, s.a[0], s.a[1], s.b[0], s.b[1]);
      if (d < s.hw + 2 && s.y0 + (s.y1 - s.y0) * t < 3.6) low = true;
    });
    return low;
  };
  let fenceLength = 0;
  for (const chain of chains) {
    let length = 0; const cum = [0];
    for (let i = 1; i < chain.length; i++) { length += Math.hypot(chain[i].x - chain[i - 1].x, chain[i].z - chain[i - 1].z); cum.push(length); }
    if (length < 8) continue;
    const count = Math.max(1, Math.round(length / FENCE_PANEL)), points = [];
    for (let k = 0, i = 1; k <= count; k++) {
      const d = length * k / count;
      while (i < chain.length - 1 && cum[i] < d) i++;
      const t = (d - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1);
      points.push([chain[i - 1].x + (chain[i].x - chain[i - 1].x) * t, chain[i - 1].z + (chain[i].z - chain[i - 1].z) * t]);
    }
    for (let k = 0; k < count; k++) {
      const a = points[k], b = points[k + 1], mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < .5 || lowDeck(mx, mz) || lowDeck(a[0], a[1]) || lowDeck(b[0], b[1])) continue;
      if (![a, [mx, mz], b].every(p => freeAt(p[0], p[1], .8))) continue;
      // The fence must border land worth fencing: the ground has to carry on at least 2.5 m past it.
      outward(mx, mz);
      if (!freeAt(mx + gradient.x * 2.5, mz + gradient.z * 2.5, .5, true)) continue;
      const ux = gradient.x, uz = gradient.z, wide = freeAt(mx + ux * (SHRUB_MIN_AREA_WIDTH + .5), mz + uz * (SHRUB_MIN_AREA_WIDTH + .5), .5, true);
      panels.push({ a, b, len, yaw: Math.atan2(b[0] - a[0], b[1] - a[1]) });
      fenceLength += len;
      if (wide) { // shrub band: 1.5 m in from the fence, over land that is not shaded by a deck
        const c = [mx + ux * (SHRUB_INSET + SHRUB_WIDTH / 2), mz + uz * (SHRUB_INSET + SHRUB_WIDTH / 2)];
        const s0 = [a[0] + ux * (SHRUB_INSET + SHRUB_WIDTH / 2), a[1] + uz * (SHRUB_INSET + SHRUB_WIDTH / 2)], s1 = [b[0] + ux * (SHRUB_INSET + SHRUB_WIDTH / 2), b[1] + uz * (SHRUB_INSET + SHRUB_WIDTH / 2)];
        if ([c, s0, s1].every(p => { const e = field(p[0], p[1], probe); return e.L > 1 && e.U < -1 && e.G > 1; })) shrubs.push({ c, len, yaw: panels.at(-1).yaw });
      }
    }
  }

  // Collision boxes, grouped into 48 m cells like the other physics pieces; the boxes are the drawn plinth footprint.
  const cellsOut = new Map();
  for (const p of panels) {
    const mx = (p.a[0] + p.b[0]) / 2, mz = (p.a[1] + p.b[1]) / 2, key = Math.floor(mx / 48) + ',' + Math.floor(mz / 48);
    const cell = cellsOut.get(key) || cellsOut.set(key, { road: null, vertices: null, indices: null, parapets: [], minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity, collisionSource: 'interchange-fence' }).get(key);
    cell.parapets.push({ x: mx, y: FENCE_H / 2, z: mz, hx: FENCE_THICK / 2, hy: FENCE_H / 2, hz: p.len / 2 + POST / 2, yaw: p.yaw });
    cell.minX = Math.min(cell.minX, p.a[0], p.b[0]) - 1; cell.maxX = Math.max(cell.maxX, p.a[0], p.b[0]) + 1;
    cell.minZ = Math.min(cell.minZ, p.a[1], p.b[1]) - 1; cell.maxZ = Math.max(cell.maxZ, p.a[1], p.b[1]) + 1;
  }
  const blocks = [...cellsOut.values()];
  stats.areaM2 = { concrete: concrete.index.length / 3 ? area(concrete) : 0, grass: area(grass) };
  stats.fenceLengthM = fenceLength; stats.panels = panels.length; stats.shrubBands = shrubs.length; stats.colliders = panels.length;
  stats.raster = { W, H, pitch: STEP };
  mark('fence'); stats.marksMs = marks;
  stats.buildMs = performance.now() - started;
  return { concrete, grass, fence: { panels }, shrubs, blocks, stats, field: (x, z) => ({ ...field(x, z, {}) }), groundAt: (x, z) => sample(Lgrid, x, z) > 0, underDeckAt: (x, z) => sample(Lgrid, x, z) > 0 && sample(Ugrid, x, z) > 0, x0, z0, W, H };
}
function area({ pos, index }) {
  let a = 0;
  for (let i = 0; i < index.length; i += 3) {
    const p = index[i] * 3, q = index[i + 1] * 3, r = index[i + 2] * 3;
    a += Math.abs((pos[q] - pos[p]) * (pos[r + 2] - pos[p + 2]) - (pos[r] - pos[p]) * (pos[q + 2] - pos[p + 2])) / 2;
  }
  return a;
}

// ---- rendering: one merged mesh per material (concrete, grass, shrubs, fence)
function groundMesh({ pos, fade, shade, index }, material, name) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(pos.map((_, i) => i % 3 === 1 ? 1 : 0), 3));
  g.setAttribute('fade', new THREE.Float32BufferAttribute(fade, 1));
  g.setAttribute('shade', new THREE.Float32BufferAttribute(shade, 1));
  g.setIndex(index);
  const mesh = new THREE.Mesh(g, material); mesh.name = name; mesh.renderOrder = -1.4; mesh.frustumCulled = false;
  return mesh;
}
// Axis-aligned box rotated about y, as 24 flat-shaded vertices; positions are appended to the lists.
// `only` lists the faces to emit: 0 +x, 1 -x, 2 top, 3 bottom, 4 +z, 5 -z (hidden faces cost triangles for nothing).
function box(out, cx, cy, cz, hx, hy, hz, yaw, color, panel = 0, only = [0, 1, 2, 4, 5]) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const faces = [[[1, 0, 0], [[1, -1, -1], [1, 1, -1], [1, 1, 1], [1, -1, 1]]], [[-1, 0, 0], [[-1, -1, 1], [-1, 1, 1], [-1, 1, -1], [-1, -1, -1]]],
    [[0, 1, 0], [[-1, 1, -1], [-1, 1, 1], [1, 1, 1], [1, 1, -1]]], [[0, -1, 0], [[-1, -1, 1], [-1, -1, -1], [1, -1, -1], [1, -1, 1]]],
    [[0, 0, 1], [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]]], [[0, 0, -1], [[1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1]]]];
  for (const [n, verts] of only.map(i => faces[i])) {
    const base = out.pos.length / 3;
    for (const [vx, vy, vz] of verts) {
      const lx = vx * hx, lz = vz * hz;
      out.pos.push(cx + lx * c + lz * s, cy + vy * hy, cz - lx * s + lz * c);
      out.nor.push(n[0] * c + n[2] * s, n[1], -n[0] * s + n[2] * c);
      out.col.push(...color); out.uv.push(0, 0); out.panel.push(panel);
    }
    out.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
}
// One quad from four world points; normals face up-ish so thin shrub slopes and post planes light consistently.
function quad(out, pts, normal, color, panel = 0, uvs = null) {
  const base = out.pos.length / 3;
  pts.forEach((q, i) => { out.pos.push(...q); out.nor.push(...normal); out.col.push(...color); out.uv.push(...(uvs ? uvs[i] : [0, 0])); out.panel.push(panel); });
  out.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
}
function list() { return { pos: [], nor: [], col: [], uv: [], panel: [], idx: [] }; }
function toGeometry(o) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(o.pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(o.nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(o.col, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(o.uv, 2));
  g.setAttribute('panel', new THREE.Float32BufferAttribute(o.panel, 1));
  g.setIndex(o.idx);
  return g;
}

export function createInterchangeGround(data, options = {}) {
  const layout = buildInterchangeGround(data, options), group = new THREE.Group();
  group.name = 'interchange-ground';
  if (layout.empty) return { group, blocks: [], layout };
  const started = performance.now();

  // Bare concrete/gravel under the decks: darker toward the deck centreline, where no light reaches.
  const concrete = new THREE.MeshStandardNodeMaterial({ roughness: .95, metalness: 0, transparent: true, depthWrite: false, side: THREE.DoubleSide });
  const speckle = mx_noise_float(positionWorld.mul(1.7)).mul(.12).add(mx_noise_float(positionWorld.mul(.23)).mul(.08)).add(1);
  const shadow = attribute('shade', 'float').mul(.38).add(.62);
  concrete.colorNode = vec3(.30, .29, .27).mul(speckle).mul(shadow).mul(mix(1, .8, wet));
  concrete.opacityNode = attribute('fade', 'float');
  // Highway-verge grass with low-frequency variation; same wet darkening as the landcover parks.
  const grass = new THREE.MeshStandardNodeMaterial({ roughness: .95, metalness: 0, transparent: true, depthWrite: false, side: THREE.DoubleSide });
  const patches = mx_noise_float(positionWorld.mul(.045)).mul(.35).add(1).mul(mx_noise_float(positionWorld.mul(.6)).mul(.06).add(1));
  grass.colorNode = vec3(.16, .24, .10).mul(patches).mul(mix(1, .8, wet));
  // Night has almost no light on verge ground, so lift it with a faint emissive term: dark green, never black. Zero by day.
  grass.emissiveNode = vec3(.040, .060, .026).mul(patches).mul(night);
  grass.opacityNode = attribute('fade', 'float');
  // Flat ground shows one face at a time, so three's second pass for see-through two-sided meshes only doubles draws.
  concrete.forceSinglePass = grass.forceSinglePass = true;
  if (layout.concrete.index.length) group.add(groundMesh(layout.concrete, concrete, 'interchange-concrete'));
  if (layout.grass.index.length) group.add(groundMesh(layout.grass, grass, 'interchange-grass'));

  const shrub = list();
  for (const s of layout.shrubs) { // a ridge: two sloped quads, 0.6 m high at the crest
    const sx = Math.cos(s.yaw), sz = -Math.sin(s.yaw), ax = Math.sin(s.yaw) * s.len / 2, az = Math.cos(s.yaw) * s.len / 2, hw = SHRUB_WIDTH / 2;
    for (const side of [-1, 1]) quad(shrub, [[s.c[0] + sx * hw * side - ax, 0, s.c[1] + sz * hw * side - az], [s.c[0] + sx * hw * side + ax, 0, s.c[1] + sz * hw * side + az], [s.c[0] + ax, SHRUB_H, s.c[1] + az], [s.c[0] - ax, SHRUB_H, s.c[1] - az]], [sx * side * .5, .87, sz * side * .5], [1, 1, 1]);
  }
  if (shrub.idx.length) {
    const m = new THREE.MeshStandardNodeMaterial({ roughness: 1, metalness: 0, side: THREE.DoubleSide });
    m.colorNode = vec3(.05, .12, .06).mul(mx_noise_float(positionWorld.mul(1.3)).mul(.25).add(1));
    const mesh = new THREE.Mesh(toGeometry(shrub), m); mesh.name = 'interchange-shrubs'; mesh.frustumCulled = false; group.add(mesh);
  }

  // Fence: posts and plinth are solid, the mesh is a diamond alpha mask on one plane per panel (as in landcover.js).
  const fenceList = list(), green = [.10, .22, .14], plinth = [.45, .45, .43];
  const posts = new Set();
  for (const p of layout.fence.panels) {
    const mx = (p.a[0] + p.b[0]) / 2, mz = (p.a[1] + p.b[1]) / 2;
    box(fenceList, mx, PLINTH_H / 2, mz, FENCE_THICK / 2, PLINTH_H / 2, p.len / 2 + POST / 2, p.yaw, plinth, 0, [0, 1, 2]);
    for (const e of [p.a, p.b]) {
      const key = e[0].toFixed(2) + ',' + e[1].toFixed(2);
      if (!posts.has(key)) { posts.add(key); const cx = Math.cos(p.yaw) * POST / 2, cz = -Math.sin(p.yaw) * POST / 2, sx = Math.sin(p.yaw) * POST / 2, sz = Math.cos(p.yaw) * POST / 2;
        for (const [dx, dz] of [[cx, cz], [sx, sz]]) quad(fenceList, [[e[0] - dx, PLINTH_H, e[1] - dz], [e[0] + dx, PLINTH_H, e[1] + dz], [e[0] + dx, FENCE_H, e[1] + dz], [e[0] - dx, FENCE_H, e[1] - dz]], [0, 0, 1], green);
      }
    }
    const first = fenceList.pos.length / 3, dx = Math.sin(p.yaw), dz = Math.cos(p.yaw), hl = p.len / 2;
    const corners = [[-hl, PLINTH_H], [hl, PLINTH_H], [hl, FENCE_H], [-hl, FENCE_H]];
    for (const [along, y] of corners) {
      fenceList.pos.push(mx + dx * along, y, mz + dz * along); fenceList.nor.push(-dz, 0, dx); fenceList.col.push(...green);
      fenceList.uv.push(along + hl + (mx + mz) * 13.7, y); fenceList.panel.push(1);
    }
    fenceList.idx.push(first, first + 1, first + 2, first, first + 2, first + 3);
  }
  if (fenceList.idx.length) {
    const m = new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: .7, metalness: .25, side: THREE.DoubleSide, alphaTest: .5 });
    // Wire pitch 9 cm in metres of fence, so every panel meshes the same however long it is.
    const a = fract(uv().x.add(uv().y).mul(1 / .09)), b = fract(uv().x.sub(uv().y).mul(1 / .09));
    m.opacityNode = max(attribute('panel', 'float').oneMinus(), max(step(a, .07), step(b, .07)));
    const mesh = new THREE.Mesh(toGeometry(fenceList), m); mesh.name = 'interchange-fence'; mesh.frustumCulled = false; group.add(mesh);
  }
  let triangles = 0;
  group.traverse(o => { if (o.geometry?.index) triangles += o.geometry.index.count / 3; });
  layout.stats.triangles = triangles; layout.stats.meshMs = performance.now() - started;
  group.userData.metrics = layout.stats;
  return { group, blocks: layout.blocks, layout, isGround: layout.groundAt, isUnderDeck: layout.underDeckAt };
}
