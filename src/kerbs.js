// Raised kerb stones along the edges of ground carriageways, open where another road joins.
// With data.pavement they follow HyD's surveyed kerb lines; without it, the rendered OSM ribbon edge. The profile
// (12 cm face, chamfer, 26 cm top, back slope to the pavement) is a game value. Visual only: the car is kept on
// the road by createKerb in world.js.
import * as THREE from 'three';
import { vertexColor, mx_noise_float, positionWorld } from 'three/tsl';
import { ribbonPoint } from './road-ribbon.js';
import { capsuleIntervals } from './barrier-layout.js';

const CELL = 150, GRID = 40, VISIBLE = 300, JOIN = .5;
// 4 m is the largest corner fillet radius (a game value, not from a drawing); it shrinks to fit short segments.
const CORNER_R = 4, MIN_GAP = Math.PI / 6, MAX_GAP = 5 * Math.PI / 6, ARC_STEP = Math.PI / 12;
// [outward offset from the road edge, height, linear grey] around the profile, road side first.
const PROFILE = [[-.02, .02, .12], [-.02, .14, .26], [.02, .155, .36], [.28, .155, .38], [.48, 0, .3]];

const drawn = r => r.k !== 'pedestrian' && r.k !== 'service' && !r.deck && !(r.y && Math.max(...r.y) > .3);
const cutter = r => r.k !== 'pedestrian' && !r.deck && !(r.y && Math.min(...r.y) >= 2.5);
const det = (a, b) => a[0] * b[1] - a[1] * b[0];

const keys = (a, b, pad, fn) => {
  for (let x = Math.floor((Math.min(a[0], b[0]) - pad) / GRID); x <= Math.floor((Math.max(a[0], b[0]) + pad) / GRID); x++)
    for (let z = Math.floor((Math.min(a[1], b[1]) - pad) / GRID); z <= Math.floor((Math.max(a[1], b[1]) + pad) / GRID); z++) fn(x + ',' + z);
};
function segmentGrid(data) {
  const segments = [], grid = new Map();
  data.roads.forEach((road, id) => {
    if (!cutter(road)) return;
    for (let i = 1; i < road.p.length; i++) {
      const s = segments.push({ id, i, a: road.p[i - 1], b: road.p[i], radius: road.w / 2 + .05 }) - 1;
      keys(road.p[i - 1], road.p[i], road.w / 2 + 1, key => { if (!grid.has(key)) grid.set(key, []); grid.get(key).push(s); });
    }
  });
  return { segments, grid };
}

// Rounded junction corners, shared by the kerb stones here and the asphalt fill in world.js so both follow one arc.
// Each corner: the two arms (road id, segment, side), tangent points TA/TB, the square corner P, the arc centre C,
// radius R and the arc points.
const cornerCache = new WeakMap();
// True on the asphalt a rounded corner added, or on its kerb stones (within `margin` inside the arc): the kite
// P-TA-C-TB holds both, and anything there farther than R - margin from the centre is no longer footway.
export function inCornerFill(corner, x, z, margin = .6) {
  const { P, TA, C, TB, R } = corner;
  if (Math.hypot(x - C[0], z - C[1]) <= R - margin) return false;
  const quad = [P, TA, C, TB];
  let sign = 0;
  for (let k = 0; k < 4; k++) {
    const a = quad[k], b = quad[(k + 1) % 4], c = (b[0] - a[0]) * (z - a[1]) - (b[1] - a[1]) * (x - a[0]);
    if (c && sign && Math.sign(c) !== sign) return false;
    if (c) sign = Math.sign(c);
  }
  return true;
}
export function kerbCorners(data) {
  // Surveyed kerbs already have their real corners.
  if (data.pavement) return { list: [], intruding: 0 };
  if (cornerCache.has(data)) return cornerCache.get(data);
  const { segments, grid } = segmentGrid(data);
  const list = [];
  let intruding = 0;
  const nodes = new Map(), nodeKey = p => `${Math.round(p[0] * 2)},${Math.round(p[1] * 2)}`;
  data.roads.forEach((road, id) => {
    if (!drawn(road)) return;
    road.p.forEach((p, i) => {
      const k = nodeKey(p);
      if (!nodes.has(k)) nodes.set(k, []);
      nodes.get(k).push([id, i]);
    });
  });
  for (const entries of nodes.values()) {
    const arms = [];
    for (const [id, i] of entries) {
      const r = data.roads[id];
      for (const j of [i + 1, i - 1]) {
        if (j < 0 || j >= r.p.length) continue;
        const p = r.p[i], q = r.p[j], dx = q[0] - p[0], dz = q[1] - p[1], len = Math.hypot(dx, dz);
        if (len < .05) continue;
        arms.push({ id, w: r.w, p, segI: j > i ? j : i, forward: j > i, ux: dx / len, uz: dz / len, len, angle: Math.atan2(dz, dx) });
      }
    }
    if (new Set(arms.map(a => a.id)).size < 2) continue;
    arms.sort((u, v) => u.angle - v.angle);
    for (let idx = 0; idx < arms.length; idx++) {
      const A = arms[idx], B = arms[(idx + 1) % arms.length];
      let gap = B.angle - A.angle;
      if (idx === arms.length - 1) gap += Math.PI * 2;
      if (gap < MIN_GAP || gap > MAX_GAP) continue;
      // In (x, z) polar angle order, A's +90° normal faces B and B's -90° normal faces A.
      const nA = [-A.uz, A.ux], nB = [B.uz, -B.ux], hA = A.w / 2, hB = B.w / 2;
      const d = [B.p[0] + hB * nB[0] - A.p[0] - hA * nA[0], B.p[1] + hB * nB[1] - A.p[1] - hA * nA[1]];
      const denom = det([A.ux, A.uz], [B.ux, B.uz]);
      const sA = det(d, [B.ux, B.uz]) / denom, sB = det(d, [A.ux, A.uz]) / denom;
      if (sA < 0 || sB < 0) continue;
      const tanHalf = Math.tan(gap / 2);
      const tMax = Math.min(A.len - sA, B.len - sB, .9 * Math.min(A.w, B.w));
      const t = Math.min(CORNER_R / tanHalf, tMax), R = t * tanHalf;
      if (R < 1) continue;
      const P = [A.p[0] + hA * nA[0] + sA * A.ux, A.p[1] + hA * nA[1] + sA * A.uz];
      const TA = [P[0] + t * A.ux, P[1] + t * A.uz], TB = [P[0] + t * B.ux, P[1] + t * B.uz];
      const C = [TA[0] + R * nA[0], TA[1] + R * nA[1]];
      // Decreasing polar angle from TA to TB keeps add()'s front-face winding and road-facing vertical face.
      const sweep = Math.PI - gap, steps = Math.max(1, Math.ceil(sweep / ARC_STEP));
      const phiA = Math.atan2(TA[1] - C[1], TA[0] - C[0]);
      const angles = Array.from({ length: steps + 1 }, (_, k) => phiA - sweep * k / steps);
      const points = angles.map(a => [C[0] + R * Math.cos(a), C[1] + R * Math.sin(a)]);
      // A junction drawn from several OSM nodes can put another carriageway inside the fillet: keep that corner square.
      let intrudes = false;
      for (let k = 1; k < points.length && !intrudes; k++) {
        const p = points[k - 1], q = points[k];
        keys(p, q, 0, key => { for (const s of grid.get(key) || []) {
          const seg = segments[s];
          if (seg.id !== A.id && seg.id !== B.id && capsuleIntervals(p, q, seg.a, seg.b, seg.radius).length) intrudes = true;
        } });
      }
      if (intrudes) { intruding++; continue; }
      list.push({ A, B, P, TA, TB, C, R, angles, points });
    }
  }
  const result = { list, intruding };
  cornerCache.set(data, result);
  return result;
}

export function createKerbs(data) {
  const { segments, grid } = segmentGrid(data);
  const near = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < JOIN;
  // A road that carries straight on from this one (same node, nearly the same bearing) is the same kerb, not a junction.
  const continues = (s, a, b, w) => {
    if (!(near(s.a, a) || near(s.a, b) || near(s.b, a) || near(s.b, b))) return false;
    const ux = b[0] - a[0], uz = b[1] - a[1], vx = s.b[0] - s.a[0], vz = s.b[1] - s.a[1];
    const mag = Math.hypot(ux, uz) * Math.hypot(vx, vz);
    if (!mag) return false;
    const cos = Math.abs(ux * vx + uz * vz) / mag;
    // Different-width forks at 20°-30° (e.g. slip roads leaving a main road) must still cut each other.
    return cos > .94 || (cos > .87 && Math.abs(s.radius - .05 - w / 2) < .25);
  };

  const cells = new Map();
  const add = (p, q, nx, nz) => {
    const key = `${Math.floor((p[0] + q[0]) / 2 / CELL)},${Math.floor((p[1] + q[1]) / 2 / CELL)}`;
    if (!cells.has(key)) cells.set(key, { x: p[0], z: p[1], position: [], normal: [], color: [] });
    const cell = cells.get(key);
    for (let k = 1; k < PROFILE.length; k++) {
      const [o0, y0, c0] = PROFILE[k - 1], [o1, y1, c1] = PROFILE[k];
      // Face normal in the (outward, up) plane, rotated into the world.
      const dy = y1 - y0, dout = o1 - o0, len = Math.hypot(dy, dout), fo = -dy / len, fy = dout / len;
      const quad = [[p, o0, y0, c0], [q, o0, y0, c0], [q, o1, y1, c1], [p, o0, y0, c0], [q, o1, y1, c1], [p, o1, y1, c1]];
      for (const [at, o, y, c] of quad) {
        cell.position.push(at[0] + nx * o - cell.x, y, at[1] + nz * o - cell.z);
        cell.normal.push(nx * fo, fy, nz * fo);
        cell.color.push(c, c, c * .97);
      }
    }
  };

  let metres = 0;
  const corners = kerbCorners(data);
  const cornerCuts = new Map();
  const pushCut = (key, cut) => { if (!cornerCuts.has(key)) cornerCuts.set(key, []); cornerCuts.get(key).push(cut); };
  for (const { A, B, TA, TB, angles, points } of corners.list) {
    pushCut(`${A.id}:${A.segI}:${A.forward ? -1 : 1}`, { tx: TA[0], tz: TA[1], end: A.forward ? 0 : 1 });
    pushCut(`${B.id}:${B.segI}:${B.forward ? 1 : -1}`, { tx: TB[0], tz: TB[1], end: B.forward ? 0 : 1 });
    for (let k = 1; k < points.length; k++) {
      const p = points[k - 1], q = points[k], am = (angles[k - 1] + angles[k]) / 2;
      add(p, q, -Math.cos(am), -Math.sin(am));
      metres += Math.hypot(q[0] - p[0], q[1] - p[1]);
    }
  }

  // Surveyed kerb lines: stones face whichever side of the line is carriageway. Each segment runs so that its
  // outward normal is (dz, -dx), the left-edge case of the ribbons below, which keeps add()'s winding.
  for (const line of data.pavement?.kerb || []) {
    for (let k = 2; k < line.length; k += 2) {
      let p = [line[k - 2], line[k - 1]], q = [line[k], line[k + 1]];
      let dx = q[0] - p[0], dz = q[1] - p[1];
      const len = Math.hypot(dx, dz);
      if (len < .05) continue;
      const mx = (p[0] + q[0]) / 2 + dz / len * .5, mz = (p[1] + q[1]) / 2 - dx / len * .5;
      if (data.pavement.inRoad(mx, mz)) { [p, q] = [q, p]; dx = -dx; dz = -dz; }
      add(p, q, dz / len, -dx / len);
      metres += len;
    }
  }

  if (!data.pavement) data.roads.forEach((road, id) => {
    if (!drawn(road)) return;
    for (let i = 1; i < road.p.length; i++) {
      const [lax, laz, rax, raz] = ribbonPoint(road, i - 1), [lbx, lbz, rbx, rbz] = ribbonPoint(road, i);
      for (const [a, b, side] of [[[lax, laz], [lbx, lbz], 1], [[rax, raz], [rbx, rbz], -1]]) {
        const dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz);
        if (len < .05) continue;
        // Outward = away from the centre line on this side.
        const nx = side * dz / len, nz = -side * dx / len;
        const seen = new Set(), cuts = [];
        keys(a, b, 0, key => { for (const s of grid.get(key) || []) seen.add(s); });
        for (const s of seen) {
          const seg = segments[s];
          if (seg.id === id ? Math.abs(seg.i - i) <= 1 : continues(seg, road.p[i - 1], road.p[i], road.w)) continue;
          cuts.push(...capsuleIntervals(a, b, seg.a, seg.b, seg.radius));
        }
        for (const cut of cornerCuts.get(`${id}:${i}:${side}`) || []) {
          const tAt = Math.min(1, Math.max(0, ((cut.tx - a[0]) * dx + (cut.tz - a[1]) * dz) / (len * len)));
          cuts.push(cut.end === 0 ? [0, tAt] : [tAt, 1]);
        }
        cuts.sort((u, v) => u[0] - v[0]);
        let at = 0;
        const keep = (t0, t1) => {
          if ((t1 - t0) * len < .3) return;
          add([a[0] + dx * t0, a[1] + dz * t0], [a[0] + dx * t1, a[1] + dz * t1], nx, nz);
          metres += (t1 - t0) * len;
        };
        for (const [lo, hi] of cuts) { if (lo > at) keep(at, lo); at = Math.max(at, hi); }
        if (at < 1) keep(at, 1);
      }
    }
  });

  const material = new THREE.MeshStandardNodeMaterial({ roughness: .9 });
  // Concrete grain so the stone does not read as flat plastic close up.
  material.colorNode = vertexColor().mul(mx_noise_float(positionWorld.mul(7)).mul(.14).add(.93));
  const group = new THREE.Group(); group.name = 'kerbs';
  let triangles = 0;
  for (const [key, cell] of cells) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(cell.position, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(cell.normal, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(cell.color, 3));
    geometry.computeBoundingSphere(); triangles += cell.position.length / 9;
    const mesh = new THREE.Mesh(geometry, material); mesh.name = `kerbs-${key}`; mesh.position.set(cell.x, 0, cell.z);
    group.add(mesh);
  }
  group.userData.metrics = { metres: Math.round(metres), cells: cells.size, triangles, corners: corners.list.length, intruding: corners.intruding };
  return { group, update(x, z) {
    for (const cell of group.children) cell.visible = Math.hypot(cell.position.x - x, cell.position.z - z) < VISIBLE;
  } };
}
