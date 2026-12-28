// Where junction paint goes: each signal approach, its lanes and the turns each lane permits.
// Pure data (no rendering) so tools/roadmark-check.mjs can run it under Node.

const DRIVABLE = new Set(['primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'trunk']);
const GRAPH = new Set([...DRIVABLE, 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link']);
// TPDM V3 Table 5.6.3.1: arrow height and distances back from the stop line, by speed limit.
const URBAN = { height: 4, distances: [15, 30] }, FAST = { height: 6, distances: [25, 50] };
// Only the arrows TPDM 5.3.2.39 illustrates (and their mirror images) are painted.
const PAINTED = new Set(['S', 'L', 'R', 'SL', 'SR']);
// TPDM V3 Tables 5.4.2.1-5.4.2.3: [mark, gap] in metres; every line is 100 mm wide. Warning lines run
// for seven marks before a stop line (Diagram 5.6.3.1 ends the lane lines there).
const LINES = { lane: [1, 5], centre: [3, 5], warning: [4, 2] }, FAST_LINES = { lane: [2, 7], centre: [3, 5], warning: [6, 3] };
const WARNING_MARKS = 7, STOP_SETBACK = 12; // signals.js paints its stop lines 12 m before the junction centre
const TURN = { through: 'S', left: 'L', slight_left: 'L', sharp_left: 'L', right: 'R', slight_right: 'R', sharp_right: 'R' };

const key = p => p[0] + ',' + p[1];
export const lanesEachWay = road => road.o ? road.l : Math.max(1, Math.floor(road.l / 2));

export function layoutJunctionMarks(data, approaches = [], turns = null, speedLimits = [], stopMarks = [], tdArrows = []) {
  const lengths = new Map();
  const cumulative = road => {
    let c = lengths.get(road);
    if (!c) {
      c = [0];
      for (let i = 1; i < road.p.length; i++) c.push(c[i - 1] + Math.hypot(road.p[i][0] - road.p[i - 1][0], road.p[i][1] - road.p[i - 1][1]));
      lengths.set(road, c);
    }
    return c;
  };
  // Position and index-order direction at arc length s along a road.
  const pointAt = (road, s) => {
    const c = cumulative(road);
    let i = 1;
    while (i < c.length - 1 && c[i] < s) i++;
    const a = road.p[i - 1], b = road.p[i], length = c[i] - c[i - 1] || 1, t = (s - c[i - 1]) / length;
    return { x: a[0] + (b[0] - a[0]) * t, z: a[1] + (b[1] - a[1]) * t, dx: (b[0] - a[0]) / length, dz: (b[1] - a[1]) / length };
  };

  const roadId = new Map(data.roads.map((road, i) => [road, i]));
  const legs = new Map();
  for (const road of data.roads) {
    if (!GRAPH.has(road.k)) continue;
    road.p.forEach((p, i) => { const k = key(p); (legs.get(k) || legs.set(k, []).get(k)).push({ road, i }); });
  }
  const degree = k => (legs.get(k) || []).reduce((n, leg) => n + (leg.i > 0 && leg.i < leg.road.p.length - 1 ? 2 : 1), 0);

  // Follow a road backwards against travel, through plain joins but never through a junction.
  const walkBack = (road, sign, s, distance) => {
    for (let hop = 0; hop < 6; hop++) {
      const c = cumulative(road), target = s - sign * distance, lo = Math.min(s, target) + .5, hi = Math.max(s, target) - .5;
      for (let i = 0; i < c.length; i++) if (c[i] > lo && c[i] < hi && degree(key(road.p[i])) >= 3) return null;
      if (target >= 0 && target <= c[c.length - 1]) return { road, sign, s: target };
      const start = road.p[sign > 0 ? 0 : road.p.length - 1], k = key(start);
      const others = (legs.get(k) || []).filter(leg => leg.road !== road);
      if (degree(k) !== 2 || others.length !== 1) return null;
      const next = others[0].road, last = others[0].i === next.p.length - 1;
      if ((!last && next.o) || next.o !== road.o || lanesEachWay(next) !== lanesEachWay(road)) return null;
      distance = sign > 0 ? -target : target - c[c.length - 1];
      road = next; sign = last ? 1 : -1; s = last ? cumulative(next)[next.p.length - 1] : 0;
    }
    return null;
  };

  const limits = [];
  for (const section of speedLimits) {
    if (!Number.isFinite(section.limit) || !Array.isArray(section.p)) continue;
    for (let i = 1; i < section.p.length; i++) {
      const a = section.p[i - 1], b = section.p[i];
      limits.push({ x: a[0], z: a[1], dx: b[0] - a[0], dz: b[1] - a[1], name: section.en?.toUpperCase(), limit: section.limit });
    }
  }
  // Same street-and-geometry match as the speeding rule in rules.js.
  const limitAt = (road, x, z) => {
    const name = road.n?.toUpperCase();
    let value = 50, distance = (road.w / 2 + 6) ** 2;
    if (name) for (const l of limits) {
      if (l.name !== name) continue;
      const t = Math.max(0, Math.min(1, ((x - l.x) * l.dx + (z - l.z) * l.dz) / (l.dx * l.dx + l.dz * l.dz || 1)));
      const d = (x - l.x - t * l.dx) ** 2 + (z - l.z - t * l.dz) ** 2;
      if (d < distance) { distance = d; value = l.limit; }
    }
    return value;
  };

  const ways = (turns?.ways || []).filter(w => w.forward || w.backward).map(w => {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const [x, z] of w.p) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
    return { way: w, x0: x0 - 3, x1: x1 + 3, z0: z0 - 3, z1: z1 + 3 };
  });
  // OSM turn:lanes of the way that covers this spot in this direction, lanes left to right.
  const sourcedLanes = (x, z, dx, dz, road) => {
    let best = null, distance = 3;
    for (const { way, x0, x1, z0, z1 } of ways) {
      if (x < x0 || x > x1 || z < z0 || z > z1) continue;
      if (road.n && way.name && road.n.toLowerCase() !== way.name.toLowerCase()) continue;
      for (let i = 1; i < way.p.length; i++) {
        const a = way.p[i - 1], b = way.p[i], sx = b[0] - a[0], sz = b[1] - a[1], length = Math.hypot(sx, sz);
        if (length < .01) continue;
        const t = Math.max(0, Math.min(1, ((x - a[0]) * sx + (z - a[1]) * sz) / (length * length)));
        const d = Math.hypot(x - a[0] - t * sx, z - a[1] - t * sz), dot = (sx * dx + sz * dz) / length;
        const lanes = dot > .9 ? way.forward : dot < -.9 ? way.backward : null;
        if (lanes && d < distance) { distance = d; best = lanes; }
      }
    }
    return best;
  };

  // Legal exits from a single-lane approach, found by driving the directed road graph out of the junction.
  const derivedTurns = (road, sign, s, dx, dz, junction) => {
    const c = cumulative(road), found = new Set(), seen = new Set(), radius = 24;
    const first = sign > 0 ? c.findIndex(v => v > s) : c.findLastIndex(v => v < s);
    if (first < 0) return found;
    const queue = [{ road, i: first, sign, depth: 0 }];
    while (queue.length) {
      const state = queue.pop(), p = state.road.p[state.i], from = state.road.p[state.i - state.sign];
      const id = roadId.get(state.road) + ':' + state.i + ':' + state.sign;
      if (seen.has(id)) continue;
      seen.add(id);
      if (Math.hypot(p[0] - junction.x, p[1] - junction.z) > radius) {
        const length = Math.hypot(p[0] - from[0], p[1] - from[1]) || 1, ex = (p[0] - from[0]) / length, ez = (p[1] - from[1]) / length;
        const ahead = ex * dx + ez * dz, left = ex * dz - ez * dx;
        if (ahead > .77) found.add('S'); else if (ahead > -.5) found.add(left > 0 ? 'L' : 'R');
        continue;
      }
      if (state.depth > 14) continue;
      for (const leg of legs.get(key(p)) || []) {
        for (const turn of leg.road.o ? [1] : [1, -1]) {
          const i = leg.i + turn;
          if (i < 0 || i >= leg.road.p.length) continue;
          if (key(leg.road.p[i]) === key(from)) continue; // no U-turn on the spot
          queue.push({ road: leg.road, i, sign: turn, depth: state.depth + 1 });
        }
      }
    }
    return found;
  };

  const kindOf = values => {
    const set = new Set(values.map(v => TURN[v] || v).filter(v => v === 'S' || v === 'L' || v === 'R'));
    return ['S', 'L', 'R'].filter(v => set.has(v)).join('');
  };

  // TD points use degrees counterclockwise from east. Match within a lane's centre corridor
  // and walk the actual approach so a nearby road or the far side of a junction cannot supply its arrows.
  const tdCells = new Map();
  for (const [x, z, angle, kind] of tdArrows) {
    const r = angle * Math.PI / 180, cell = `${Math.floor(x / 8)},${Math.floor(z / 8)}`;
    const row = { x, z, dx: Math.cos(r), dz: -Math.sin(r), kind };
    (tdCells.get(cell) || tdCells.set(cell, []).get(cell)).push(row);
  }
  function tdLaneKinds(road, sign, s, count, laneWidth) {
    if (!tdCells.size || laneWidth < 1.8) return null;
    const lanes = Array.from({ length: count }, () => new Set());
    for (let distance = 5; distance <= 45; distance++) {
      const at = walkBack(road, sign, s, distance);
      if (!at) break;
      const p = pointAt(at.road, at.s), dx = p.dx * at.sign, dz = p.dz * at.sign;
      for (let i = 0; i < count; i++) {
        const offset = at.road.w / 2 - laneWidth * (i + .5), x = p.x + dz * offset, z = p.z - dx * offset;
        for (let gx = Math.floor((x - 1) / 8); gx <= Math.floor((x + 1) / 8); gx++) {
          for (let gz = Math.floor((z - 1) / 8); gz <= Math.floor((z + 1) / 8); gz++) {
            for (const mark of tdCells.get(`${gx},${gz}`) || []) {
              const rx = mark.x - x, rz = mark.z - z;
              if (mark.dx * dx + mark.dz * dz >= .97 && Math.abs(rx * dx + rz * dz) <= .58 &&
                  Math.abs(rx * dz - rz * dx) <= Math.min(.8, laneWidth * .26)) lanes[i].add(mark.kind);
            }
          }
        }
      }
    }
    const kinds = lanes.map(kinds => kinds.size === 1 ? [...kinds][0] : '');
    return kinds.some(Boolean) ? kinds : null;
  }

  const arrows = [], stats = { approaches: 0, sourced: 0, derived: 0, tdSourced: 0, recoveredSource: 0, shortFirst: 0,
    laneMismatch: 0, noData: 0, unrestricted: 0, unpainted: 0, short: 0 };
  for (const a of approaches) {
    const road = a.road;
    if (!road || !DRIVABLE.has(road.k) || !(road.l >= 1)) continue;
    stats.approaches++;
    const each = lanesEachWay(road), span = road.o ? road.w : road.w / 2, laneWidth = span / each;
    const c = cumulative(road), s = a.sign > 0 ? c[a.seg - 1] + a.along : c[a.seg] - a.along;
    const probe = pointAt(road, Math.max(0, Math.min(c[c.length - 1], s - a.sign * 5)));
    let sourced = sourcedLanes(probe.x, probe.z, a.dx, a.dz, road);
    if (sourced?.length !== each) {
      // Turn tags can start on the adjacent OSM way at a non-junction split.
      // Do not borrow lane assignments across a junction or from a different street.
      for (const distance of [0, 8, 11, 15, 19]) {
        const at = walkBack(road, a.sign, s, distance);
        if (!at || (at.road !== road && (!road.n || road.n !== at.road.n))) continue;
        const p = pointAt(at.road, at.s);
        const candidate = sourcedLanes(p.x, p.z, p.dx * at.sign, p.dz * at.sign, at.road);
        sourced ??= candidate;
        if (candidate?.length !== each) continue;
        sourced = candidate; stats.recoveredSource++;
        break;
      }
    }
    let kinds;
    const official = sourced?.length !== each ? tdLaneKinds(road, a.sign, s, each, laneWidth) : null;
    if (official) { kinds = official; stats.tdSourced++; }
    else if (sourced) {
      if (sourced.length !== each) { stats.laneMismatch++; continue; }
      kinds = sourced.map(kindOf); stats.sourced++;
    } else if (each === 1) {
      const kind = kindOf([...derivedTurns(road, a.sign, s, a.dx, a.dz, a.junction)]);
      // One lane that may go everywhere needs no arrow (TPDM 5.3.2.39: arrows limit a lane to particular turns).
      if (!kind || kind.length === 3 || kind === 'LR') { stats.unrestricted++; continue; }
      kinds = [kind]; stats.derived++;
    } else { stats.noData++; continue; }
    const rule = limitAt(road, a.x, a.z) >= 70 ? FAST : URBAN;
    for (const nominal of rule.distances) {
      let distance = nominal, at = walkBack(road, a.sign, s, distance);
      // Use the manual's 5 m tolerance on a tight approach for the first mark.
      if (!at && nominal === rule.distances[0]) {
        for (let delta = 1; delta <= 5 && !at; delta++) {
          distance = nominal - delta;
          at = walkBack(road, a.sign, s, distance);
        }
        if (at) stats.shortFirst++;
      }
      if (!at) { stats.short++; continue; }
      const p = pointAt(at.road, at.s), dx = p.dx * at.sign, dz = p.dz * at.sign;
      // Two-way roads keep each direction on its left half; lanes are counted from the kerb.
      kinds.forEach((kind, lane) => {
        if (!kind) return;
        if (!PAINTED.has(kind)) { stats.unpainted++; return; }
        const offset = at.road.w / 2 - laneWidth * (lane + .5);
        arrows.push({ kind, x: p.x + dz * offset, z: p.z - dx * offset, dx, dz, road: at.road, height: rule.height, laneWidth, approach: a.id, distance, official: !!official });
      });
    }
  }

  // Longitudinal lines, laid as separate marks so they can change type and stop at junctions.
  const lines = [], signalCentres = [...new Set(approaches.map(a => a.junction))];
  const nodeRadius = new Map();
  for (const [k, list] of legs) {
    if (degree(k) < 3) continue;
    const [x, z] = k.split(',').map(Number);
    if (signalCentres.some(j => Math.hypot(j.x - x, j.z - z) < 25)) continue; // the stop lines bound these
    nodeRadius.set(k, list);
  }
  const edges = [], oneWays = new Map();
  for (const road of data.roads) if (road.o && road.zh) (oneWays.get(road.zh) || oneWays.set(road.zh, []).get(road.zh)).push(road);
  // A one-way road whose offside faces the opposite carriageway of the same street has a median there, not a kerb.
  const facesMedian = (road, p) => {
    for (const other of oneWays.get(road.zh) || []) {
      if (other === road) continue;
      for (let i = 1; i < other.p.length; i++) {
        const a = other.p[i - 1], b = other.p[i], sx = b[0] - a[0], sz = b[1] - a[1], length = Math.hypot(sx, sz);
        if (length < .01 || (sx * p.dx + sz * p.dz) / length > -.8) continue;
        const t = Math.max(0, Math.min(1, ((p.x - a[0]) * sx + (p.z - a[1]) * sz) / (length * length)));
        const rx = a[0] + sx * t - p.x, rz = a[1] + sz * t - p.z, right = -rx * p.dz + rz * p.dx;
        if (right > 0 && right < road.w / 2 + other.w / 2 + 20 && Math.abs(rx * p.dx + rz * p.dz) < 3) return true;
      }
    }
    return false;
  };
  for (const road of data.roads) {
    const n = road.k === 'service' ? 1 : road.l;
    if (!(n >= 1) || road.k === 'pedestrian' || (road.y && Math.max(...road.y) >= 2.5 && !road.deck)) continue;
    const c = cumulative(road), total = c[c.length - 1];
    if (total < 2) continue;
    const blocked = []; // [from, to] arc ranges inside a junction
    road.p.forEach((p, i) => {
      // A side road outside the junction graph still ends where it meets a through road.
      const end = !GRAPH.has(road.k) && (i === 0 || i === road.p.length - 1);
      const list = nodeRadius.get(key(p)) || (end && legs.get(key(p)));
      if (!list) return;
      const reach = Math.max(0, ...list.filter(leg => leg.road !== road).map(leg => leg.road.w / 2)) + 1.5;
      if (reach > 1.5) blocked.push([c[i] - reach, c[i] + reach, false]);
    });
    // Nothing is painted for 4 m beyond a stop or give-way line: that is the mouth of the junction.
    for (const m of stopMarks) {
      if (m.road !== road) continue;
      let best = Infinity, at = 0, forward = 1;
      for (let i = 1; i < road.p.length; i++) {
        const a = road.p[i - 1], b = road.p[i], length = c[i] - c[i - 1] || 1, sx = (b[0] - a[0]) / length, sz = (b[1] - a[1]) / length;
        const t = Math.max(0, Math.min(length, (m.x - a[0]) * sx + (m.z - a[1]) * sz)), d = Math.hypot(m.x - a[0] - sx * t, m.z - a[1] - sz * t);
        if (d < best) { best = d; at = c[i - 1] + t; forward = Math.sign(sx * m.dx + sz * m.dz) || 1; }
      }
      blocked.push(forward > 0 ? [at, at + 4, false] : [at - 4, at, false]);
    }
    const near = road.deck ? [] : signalCentres.filter(j => road.p.some(p => Math.hypot(p[0] - j.x, p[1] - j.z) < total + 40));
    if (near.length) {
      let open = null;
      for (let s = 0; s <= total + .5; s += .5) {
        const p = pointAt(road, Math.min(s, total));
        const inside = near.some(j => Math.abs((j.x - p.x) * p.dx + (j.z - p.z) * p.dz) < STOP_SETBACK
          && Math.abs((j.x - p.x) * p.dz - (j.z - p.z) * p.dx) <= road.w / 2 + 7);
        if (inside && open === null) open = s;
        if (!inside && open !== null) { blocked.push([open, s - .5, true]); open = null; }
      }
      if (open !== null) blocked.push([open, total, true]);
    }
    blocked.sort((a, b) => a[0] - b[0]);
    const mid = pointAt(road, total / 2), spec = limitAt(road, mid.x, mid.z) >= 70 ? FAST_LINES : LINES;
    const warningLength = WARNING_MARKS * (spec.warning[0] + spec.warning[1]);
    const runs = [];
    let from = 0, stopBefore = false;
    for (const [a, b, signal] of [...blocked, [total, total, false]]) {
      if (a > from + .5) runs.push({ from, to: Math.min(a, total), stopAtStart: stopBefore && !road.o, stopAtEnd: signal });
      if (b >= from) { from = b; stopBefore = signal; }
    }
    // Kerb-side runs for the no-stopping lines: both sides, except a side that faces a median.
    for (const run of runs) {
      if (run.to - run.from < 1) continue;
      const stations = [run.from, ...c.filter(v => v > run.from + .3 && v < run.to - .3), run.to];
      const points = stations.map(s => {
        const i = c.findIndex(v => Math.abs(v - s) < .01), p = pointAt(road, s);
        if (i > 0 && i < c.length - 1) { // mitre the corner at a polyline vertex
          const a = road.p[i - 1], b = road.p[i + 1], length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
          p.dx = (b[0] - a[0]) / length; p.dz = (b[1] - a[1]) / length;
        }
        return p;
      });
      const median = !road.deck && road.o && facesMedian(road, pointAt(road, (run.from + run.to) / 2));
      edges.push({ road, side: 1, points });
      if (!median) edges.push({ road, side: -1, points });
    }
    if (n < 2 || road.k === 'service') continue;
    const centre = road.o ? -1 : Math.floor(n / 2);
    for (let j = 1; j < n; j++) {
      const offset = road.w / 2 - j * road.w / n; // metres to the left of the centre line
      const mark = (s, length) => {
        const p = pointAt(road, s + length / 2);
        lines.push({ x: p.x + p.dz * offset - p.dx * length / 2, z: p.z - p.dx * offset - p.dz * length / 2, dx: p.dx, dz: p.dz, length, road });
      };
      const [on, gap] = j === centre ? spec.centre : spec.lane, [warnOn, warnGap] = spec.warning;
      for (const run of runs) {
        let a = run.from, b = run.to;
        // Warning marks are anchored to the stop line they lead up to.
        if (run.stopAtEnd) {
          const limit = Math.max(a, b - warningLength);
          for (let s = b; s - warnOn >= limit - .01; s -= warnOn + warnGap) mark(s - warnOn, warnOn);
          b = limit;
        }
        if (run.stopAtStart) {
          const limit = Math.min(b, a + warningLength);
          for (let s = a; s + warnOn <= limit + .01; s += warnOn + warnGap) mark(s, warnOn);
          a = limit;
        }
        for (let s = a + gap / 2; s + on <= b; s += on + gap) mark(s, on);
      }
    }
  }
  return { arrows, lines, edges, stats };
}
