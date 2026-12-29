// OSM signal junctions with simulated timing; heads and stop lines follow the existing road geometry.
import * as THREE from 'three';
import { isSceneryRoad, roadClearance } from './world.js';
import { roadsideSite } from './road-ribbon.js';
import { coordinate } from './green-wave.js';

export function signalState(time, offset, phase) {
  const t = ((time + offset) % 58 + 58) % 58;
  const local = phase === 0 ? t : (t + 29) % 58;
  // Two seconds of red+amber is a game simulation value, not a live junction timing feed.
  return local < 24 ? 'green' : local < 27 ? 'amber' : local < 56 ? 'red' : 'redamber';
}

// This countdown describes the game's cycle, not a live roadside timing feed.
export function signalCountdown(time, offset, phase) {
  const t = ((time + offset + (phase === 0 ? 0 : 29)) % 58 + 58) % 58;
  const state = signalState(time, offset, phase);
  const stopped = state === 'red' || state === 'redamber';
  // The existing countdown's red indicator also covers red+amber; it must never appear green early.
  return { state: stopped ? 'red' : state, next: stopped ? 'green' : 'red', seconds: Math.ceil(stopped ? 58 - t : 27 - t) };
}

// The junction rule below puts every stop line 12 m before the OSM junction centre. Where TD surveyed the painted
// line, the light, the red-light rule and the traffic queue all use that line, so stopping at the paint is right.
// Where only the crossing was surveyed, the line goes CROSSING_SETBACK before its first bar (a game value).
const REACH = 25, CROSSING_SETBACK = 2;
const DRAW = 400, REFRESH = 15; // metres: how far lights are drawn, and travel between rebuilds of that set
export function alignApproaches(approaches, roadLines = [], stripes = []) {
  const lines = [];
  for (const [, code, p] of roadLines) {
    if (code !== 'RM1011') continue;
    const n = p.length, dx = p[n - 2] - p[0], dz = p[n - 1] - p[1], length = Math.hypot(dx, dz);
    if (length > 1.5) lines.push({ x: (p[0] + p[n - 2]) / 2, z: (p[1] + p[n - 1]) / 2, dx: dx / length, dz: dz / length });
  }
  const pairs = [];
  for (const a of approaches) for (const line of lines) {
    if (Math.abs(line.dx * a.dx + line.dz * a.dz) > .5) continue;
    const shift = (line.x - a.x) * a.dx + (line.z - a.z) * a.dz;
    if (Math.abs(shift) > REACH || Math.abs((line.x - a.x) * a.dz - (line.z - a.z) * a.dx) > a.width / 2 + 1) continue;
    pairs.push({ a, line, shift });
  }
  pairs.sort((p, q) => Math.abs(p.shift) - Math.abs(q.shift));
  const move = (a, shift) => {
    a.x += a.dx * shift; a.z += a.dz * shift; a.along += shift;
    // Keep seg/along on the road the line now sits on; the junction arrows are measured back from there.
    const p = a.road.p, length = () => Math.hypot(p[a.seg][0] - p[a.seg - 1][0], p[a.seg][1] - p[a.seg - 1][1]);
    while (a.along > length() && a.seg + a.sign >= 1 && a.seg + a.sign < p.length) { a.along -= length(); a.seg += a.sign; }
    while (a.along < 0 && a.seg - a.sign >= 1 && a.seg - a.sign < p.length) { a.seg -= a.sign; a.along += length(); }
    a.along = Math.max(.01, Math.min(length() - .01, a.along));
  };
  const matched = new Set(), taken = new Set(), doubled = new Set();
  for (const { a, line, shift } of pairs) {
    if (matched.has(a)) continue;
    // Two OSM clusters can claim one painted line; two lights on different cycles must not share it.
    if (taken.has(line)) { doubled.add(a); continue; }
    matched.add(a); taken.add(line); move(a, shift); a.painted = true;
  }
  const kept = approaches.filter(a => matched.has(a) || !doubled.has(a));
  for (const a of kept) {
    if (a.painted) continue;
    const groups = new Map();
    for (const [id, kind, r] of stripes) {
      if (kind !== 'signal' || Math.abs(r[0] - a.x) > 40 || Math.abs(r[1] - a.z) > 40) continue;
      const cx = (r[0] + r[4]) / 2 - a.x, cz = (r[1] + r[5]) / 2 - a.z;
      if (Math.abs(cx * a.dz - cz * a.dx) > a.width / 2) continue;
      let first = Infinity;
      for (let i = 0; i < r.length; i += 2) first = Math.min(first, (r[i] - a.x) * a.dx + (r[i + 1] - a.z) * a.dz);
      groups.set(id, Math.min(first, groups.get(id) ?? Infinity));
    }
    let best = null;
    for (const first of groups.values()) {
      const shift = first - CROSSING_SETBACK;
      if (shift > -REACH && shift < 8 && (best === null || Math.abs(shift) < Math.abs(best))) best = shift;
    }
    if (best !== null) move(a, best);
  }
  kept.forEach((a, id) => { a.id = id; });
  return kept;
}

// One wide junction can be two clusters of OSM signal nodes, each with a stop line of its own. The second line then
// lies in the middle of the box, where traffic stopped and blocked everyone. Keep the line on the way in, let both
// halves run on one cycle, and note how far it is to the far side so that nobody enters without room to leave.
const SAME_JUNCTION = 40, BOX = 24;
export function joinSplitJunctions(approaches) {
  const past = (a, b) => (b.x - a.x) * a.dx + (b.z - a.z) * a.dz, beside = (a, b) => Math.abs((b.x - a.x) * a.dz - (b.z - a.z) * a.dx);
  const inner = new Set();
  for (const a of approaches) for (const b of approaches) {
    if (!a.painted || b.painted || a.dx * b.dx + a.dz * b.dz < .9 || beside(a, b) > a.width / 2 + 2) continue;
    const along = past(a, b);
    if (along > 1 && along < SAME_JUNCTION && a.street === b.street) inner.add(b), join(b.junction, a.junction);
  }
  function join(from, to) { if (from !== to) for (const a of approaches) if (a.junction === from) a.junction = to; }
  const kept = approaches.filter(a => !inner.has(a));
  kept.forEach((a, id) => {
    a.id = id; a.box = BOX;
    for (const b of kept) if (b.junction === a.junction && a.dx * b.dx + a.dz * b.dz < -.9 && beside(a, b) < a.width + b.width + 6) a.box = Math.max(a.box, Math.min(45, past(a, b) - 6));
  });
  return kept;
}

export async function createSignals(data, clear = roadClearance(data), paint = {}) {
  let points = [];
  try {
    const r = await fetch('./data/signals.json');
    if (r.ok) {
      const raw = await r.json();
      if (Array.isArray(raw)) points = raw.filter(p => Number.isFinite(p?.x) && Number.isFinite(p?.z));
    }
  } catch { /* Missing optional data disables only signals and the red-light rule. */ }
  const parent = points.map((_, i) => i);
  const root = i => { while (parent[i] !== i) i = parent[i]; return i; };
  for (let i = 0; i < points.length; i++) for (let j = 0; j < i; j++) {
    if (Math.hypot(points[i].x - points[j].x, points[i].z - points[j].z) <= 30) parent[root(i)] = root(j);
  }
  const clusters = new Map();
  points.forEach((p, i) => {
    const key = root(i);
    if (!clusters.has(key)) clusters.set(key, []);
    clusters.get(key).push(p);
  });
  const junctions = [...clusters.values()].map((members, id) => {
    const x = members.reduce((sum, p) => sum + p.x, 0) / members.length;
    const z = members.reduce((sum, p) => sum + p.z, 0) / members.length;
    const hash = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
    return { id, x, z, offset: (hash - Math.floor(hash)) * 58 };
  });
  let approaches = [];
  for (const junction of junctions) {
    for (const road of data.roads) {
      if (isSceneryRoad(road) || road.deck || ['pedestrian', 'service', 'living_street'].includes(road.k)) continue;
      for (let i = 1; i < road.p.length; i++) {
        for (const direction of road.o ? [1] : [1, -1]) {
          const a = road.p[direction === 1 ? i - 1 : i], b = road.p[direction === 1 ? i : i - 1];
          const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
          if (!length) continue;
          const dx = (b[0] - a[0]) / length, dz = (b[1] - a[1]) / length;
          const along = (junction.x - a[0]) * dx + (junction.z - a[1]) * dz - 12;
          const lateral = (junction.x - a[0]) * dz - (junction.z - a[1]) * dx;
          if (along < 0 || along > length || Math.abs(lateral) > road.w / 2 + 7) continue;
          const offset = road.o ? 0 : road.w / 4, width = road.o ? road.w : road.w / 2;
          const x = a[0] + dx * along + dz * offset, z = a[1] + dz * along - dx * offset;
          if (approaches.some(p => p.junction === junction && p.dx * dx + p.dz * dz > .94 && Math.hypot(p.x - x, p.z - z) < width + 3)) continue;
          approaches.push({ id: approaches.length, junction, x, z, dx, dz, width, street: road.zh, road, sign: direction, seg: i, along,
            phase: Math.abs(dz) >= Math.abs(dx) ? 0 : 1, shown: '', slot: -1 });
        }
      }
    }
  }
  approaches = joinSplitJunctions(alignApproaches(approaches, paint.lines, paint.stripes));
  coordinate(junctions, approaches);
  const group = new THREE.Group(), n = approaches.length;
  const poles = new THREE.InstancedMesh(new THREE.CylinderGeometry(.065, .065, 3, 6), new THREE.MeshStandardMaterial({ color: 0x858b8e, roughness: .5, metalness: .35 }), n);
  const boards = new THREE.InstancedMesh(new THREE.BoxGeometry(.55, 1.35, .18), new THREE.MeshBasicMaterial({ color: 0x111216 }), n);
  const lamps = new THREE.InstancedMesh(new THREE.SphereGeometry(.15, 8, 6), new THREE.MeshBasicMaterial({ color: 0xffffff }), n * 3);
  const matrix = new THREE.Matrix4(), rotation = new THREE.Quaternion(), position = new THREE.Vector3(), size = new THREE.Vector3(1, 1, 1);
  const vertices = [], poleSites = [];
  for (const a of approaches) {
    const left = a.width / 2 + .6;
    const right = left + (a.road.o ? 0 : a.width);
    const site = roadsideSite(a.x + a.dz * left, a.z - a.dx * left, a.dz, -a.dx, clear) ??
      roadsideSite(a.x - a.dz * right, a.z + a.dx * right, -a.dz, a.dx, clear) ??
      roadsideSite(a.x + a.dz * left, a.z - a.dx * left, a.dz, -a.dx, clear, true) ??
      // Wide junction mouths: stand the light past the line, then out to 14 m from the road edge, before giving up.
      roadsideSite(a.x + a.dz * left + a.dx * 14, a.z - a.dx * left + a.dz * 14, a.dz, -a.dx, clear, true) ??
      roadsideSite(a.x - a.dz * right + a.dx * 14, a.z + a.dx * right + a.dz * 14, -a.dz, a.dx, clear, true) ??
      roadsideSite(a.x + a.dz * (left + 7), a.z - a.dx * (left + 7), a.dz, -a.dx, clear, true);
    poleSites.push(site);
    if (site) {
      const [x, z] = site;
      poles.setMatrixAt(a.id, matrix.makeTranslation(x, 1.5, z));
      rotation.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, Math.atan2(-a.dx, -a.dz));
      boards.setMatrixAt(a.id, matrix.compose(position.set(x, 3, z), rotation, size));
      for (let c = 0; c < 3; c++) lamps.setMatrixAt(a.id * 3 + c, matrix.makeTranslation(x - a.dx * .14, 3.42 - c * .42, z - a.dz * .14));
    } else {
      matrix.makeScale(0, 0, 0);
      poles.setMatrixAt(a.id, matrix); boards.setMatrixAt(a.id, matrix);
      for (let c = 0; c < 3; c++) lamps.setMatrixAt(a.id * 3 + c, matrix);
    }
    if (a.painted) continue; // roadmarks.js already draws the surveyed line
    const lx = a.dz * a.width / 2, lz = -a.dx * a.width / 2, tx = a.dx * .1, tz = a.dz * .1; // RM 1011 stop line is 200 mm wide (TPDM V3 5.3.2.32)
    const p = [[a.x-lx-tx,.065,a.z-lz-tz],[a.x+lx-tx,.065,a.z+lz-tz],[a.x+lx+tx,.065,a.z+lz+tz],[a.x-lx+tx,.065,a.z-lz+tz]];
    for (const i of [0, 2, 1, 0, 3, 2]) vertices.push(...p[i]);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geometry.computeVertexNormals();
  group.add(poles, boards, lamps, new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide })));
  const bright = [new THREE.Color(0xff352b), new THREE.Color(0xffb624), new THREE.Color(0x35ffa0)];
  const dim = [new THREE.Color(0x34110f), new THREE.Color(0x30230c), new THREE.Color(0x0b2c1b)];
  let time = 0;
  const stateAt = (a, at = time) => signalState(at, a.junction.offset, a.phase);
  function light(a) {
    const lit = a.shown === 'red' ? 0 : a.shown === 'amber' ? 1 : 2;
    for (let c = 0; c < 3; c++) lamps.setColorAt(a.slot * 3 + c, (a.shown === 'redamber' ? c < 2 : c === lit) ? bright[c] : dim[c]);
  }
  // Only the lights near the eye are drawn: theirs move to the front of each buffer. As in near-instances.js, the
  // mesh count stays put (r172 keys the pipeline by it) and only the geometry's instance count changes.
  const meshes = [poles, boards, lamps];
  for (const mesh of meshes) {
    const geometry = new THREE.InstancedBufferGeometry();
    for (const [name, attribute] of Object.entries(mesh.geometry.attributes)) geometry.setAttribute(name, attribute);
    geometry.setIndex(mesh.geometry.index);
    geometry.instanceCount = mesh.count;
    mesh.geometry = geometry;
    mesh.frustumCulled = false; // the set changes as the eye moves; an instance bounding sphere would go stale
  }
  const homes = meshes.map(mesh => mesh.instanceMatrix.array.slice());
  let lastX = Infinity, lastZ = Infinity;
  function cull(x, z) {
    if (Math.hypot(x - lastX, z - lastZ) < REFRESH) return;
    lastX = x; lastZ = z;
    let n = 0;
    for (const a of approaches) {
      const m = a.id * 16, dx = homes[0][m + 12] - x, dz = homes[0][m + 14] - z;
      a.slot = -1;
      if (!poleSites[a.id] || dx * dx + dz * dz > DRAW * DRAW) continue;
      a.slot = n;
      for (let k = 0; k < 3; k++) {
        const per = k === 2 ? 48 : 16;
        for (let i = 0; i < per; i++) meshes[k].instanceMatrix.array[n * per + i] = homes[k][a.id * per + i];
      }
      light(a); n++;
    }
    for (let k = 0; k < 3; k++) {
      meshes[k].geometry.instanceCount = k === 2 ? n * 3 : n; meshes[k].visible = n > 0;
      meshes[k].instanceMatrix.needsUpdate = true;
    }
    lamps.instanceColor.needsUpdate = true;
  }
  function update(dt) {
    time += dt;
    let changed = false;
    for (const a of approaches) {
      const state = stateAt(a);
      if (state === a.shown) continue;
      a.shown = state; changed = true;
      if (a.slot >= 0) light(a);
    }
    if (changed) lamps.instanceColor.needsUpdate = true;
  }
  function approachFor(x, z, dx, dz, y = 0) {
    if (y > 2) return null;
    let best = null, distance = Infinity;
    for (const a of approaches) {
      if (dx * a.dx + dz * a.dz < .65) continue;
      const along = (x - a.x) * a.dx + (z - a.z) * a.dz;
      const across = Math.abs((x - a.x) * a.dz - (z - a.z) * a.dx);
      if (along < -80 || along > 12 || across > a.width / 2 + 1) continue;
      if (Math.abs(along) < distance) { best = a; distance = Math.abs(along); }
    }
    return best;
  }
  for (const a of approaches) a.slot = a.id; // all drawn until the first cull
  update(0);
  return { group, junctions, approaches, poleSites, update, cull, stateAt, approachFor, get time() { return time; },
    countdownFor(x, z, dx, dz, y = 0) {
      const a = approachFor(x, z, dx, dz, y);
      if (!a || (x - a.x) * a.dx + (z - a.z) * a.dz > 0) return null;
      return signalCountdown(time, a.junction.offset, a.phase);
    },
    stateFor(x, z, dx, dz, y = 0) { const a = approachFor(x, z, dx, dz, y); return a ? stateAt(a) : null; } };
}
