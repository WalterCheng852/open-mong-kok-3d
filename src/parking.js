// Where vehicles stand at the kerb. Marked bays are Transport Department survey lines (data.roadLines, RM 1052) at their
// real places; the cars stopped along ordinary side-street kerbs, and how full both are, are a game look.
import { createSpatialGrid } from './world.js';

const BAY_FULL = .85;
// Share of kerb places in use. Main roads are kept clear, as they are in life.
const KERB_FULL = { residential: .5, unclassified: .5, tertiary: .42, secondary: .2 };
const CAR = [1.8, 4.2], TAXI = [1.75, 4.4], HEIGHT = 1.45, TAXIS = .15;
const FROM_KERB = .25, STEP = 6.6; // metres: gap to the kerb stone, and one car plus the room to pull out
const NODE_CLEAR = 13, SIGNAL_CLEAR = 24, APPROACH_CLEAR = 15, STOP_CLEAR = 18, STRIPE_CLEAR = 9; // metres
const LANE_CLEAR = 2.25; // metres between a standing car's middle and any line traffic drives on

const chance = (x, z, salt) => {
  let h = Math.imul(Math.round(x * 10) + salt * 7919, 374761393) ^ Math.imul(Math.round(z * 10) + 31, 668265263);
  h = Math.imul(h ^ h >>> 13, 1274126177);
  return ((h ^ h >>> 16) >>> 0) / 4294967296;
};
const points = items => { const grid = createSpatialGrid(items, p => ({ minX: p.x, maxX: p.x, minZ: p.z, maxZ: p.z }));
  return (x, z, r) => { for (const id of grid.range(x - r, z - r, x + r, z + r)) if (Math.hypot(items[id].x - x, items[id].z - z) < r) return true; return false; }; };

// A bay row is drawn as long strokes with 2 to 3.6 m strokes square to them; every pair of neighbours frames one bay.
export function surveyedBays(lines) {
  const long = [], short = [];
  for (const [, code, p] of lines) if (code === 'RM1052') for (let i = 0; i + 3 < p.length; i += 2) {
    const length = Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]);
    const s = { ax: p[i], az: p[i + 1], bx: p[i + 2], bz: p[i + 3], length, dx: (p[i + 2] - p[i]) / length, dz: (p[i + 3] - p[i + 1]) / length };
    if (length >= 4.4) long.push(s); else if (length >= 2 && length <= 3.6) short.push(s);
  }
  if (!long.length) return [];
  const grid = createSpatialGrid(short, s => ({ minX: Math.min(s.ax, s.bx), maxX: Math.max(s.ax, s.bx), minZ: Math.min(s.az, s.bz), maxZ: Math.max(s.az, s.bz) }));
  const bays = [];
  for (const l of long) {
    const marks = { left: [], right: [] };
    for (const id of grid.range(Math.min(l.ax, l.bx) - .5, Math.min(l.az, l.bz) - .5, Math.max(l.ax, l.bx) + .5, Math.max(l.az, l.bz) + .5)) {
      const s = short[id];
      if (Math.abs(s.dx * l.dx + s.dz * l.dz) > .75) continue; // slanted bays are still bays
      for (const [x, z, fx, fz] of [[s.ax, s.az, s.bx, s.bz], [s.bx, s.bz, s.ax, s.az]]) {
        const along = (x - l.ax) * l.dx + (z - l.az) * l.dz, off = (x - l.ax) * l.dz - (z - l.az) * l.dx;
        if (Math.abs(off) > .4 || along < -.5 || along > l.length + .5) continue;
        const depth = (fx - l.ax) * l.dz - (fz - l.az) * l.dx;
        marks[depth > 0 ? 'left' : 'right'].push([along, Math.abs(depth)]);
      }
    }
    for (const side of ['left', 'right']) {
      const found = marks[side].sort((a, b) => a[0] - b[0]);
      if (!found.length) continue;
      const depth = found.reduce((n, m) => n + m[1], 0) / found.length, stops = [0, ...found.map(m => m[0]).filter(at => at > 1 && at < l.length - 1), l.length];
      for (let i = 1; i < stops.length; i++) {
        const room = stops[i] - stops[i - 1], count = Math.floor(room / 4.7);
        for (let n = 0; n < count; n++) {
          const at = stops[i - 1] + room * (n + .5) / count, off = depth / 2 * (side === 'left' ? 1 : -1);
          bays.push({ x: l.ax + l.dx * at + l.dz * off, z: l.az + l.dz * at - l.dx * off, dx: l.dx, dz: l.dz });
        }
      }
    }
  }
  return bays;
}

export function parkingPositions(data, lanes, signals) {
  const { pavement } = data, positions = [];
  if (!lanes.length) return positions;
  const nodes = new Map();
  for (const road of data.roads) for (let i = 1; i < road.p.length; i++) for (const [p, q] of [[road.p[i - 1], road.p[i]], [road.p[i], road.p[i - 1]]]) {
    const key = p.join(',');
    if (!nodes.has(key)) nodes.set(key, { x: p[0], z: p[1], neighbours: new Set() });
    nodes.get(key).neighbours.add(q.join(','));
  }
  const byNode = points([...nodes.values()].filter(n => n.neighbours.size > 2)), byJunction = points(signals.junctions), byApproach = points(signals.approaches);
  const byStop = points(data.busStops || []), byStripe = points((data.crossingStripes || []).map(([, , r]) => ({ x: r[0], z: r[1] })));
  const reach = 12, laneGrid = createSpatialGrid(lanes, l => ({ minX: Math.min(l.ax, l.bx) - reach, maxX: Math.max(l.ax, l.bx) + reach, minZ: Math.min(l.az, l.bz) - reach, maxZ: Math.max(l.az, l.bz) + reach }));
  const taken = new Map(), cell = (x, z) => Math.floor(x / 8) + ',' + Math.floor(z / 8);

  // Distance from (x, z) to the nearest line that traffic drives on, and the lane it belongs to.
  function nearestLine(x, z) {
    let clearance = Infinity, lane = null;
    for (const id of laneGrid.range(x, z, x, z)) {
      const other = lanes[id], t = Math.max(0, Math.min(other.length, (x - other.ax) * other.dx + (z - other.az) * other.dz));
      const beyond = Math.hypot(x - other.ax - other.dx * t, z - other.az - other.dz * t);
      const left = (x - other.ax) * other.dz - (z - other.az) * other.dx, along = Math.sqrt(Math.max(0, beyond * beyond - left * left));
      for (const slot of other.slots) { const away = Math.hypot(along, left - slot); if (away < clearance) { clearance = away; lane = other; } }
    }
    return { clearance, lane };
  }
  function add(x, z, dx, dz, bay) {
    const { clearance, lane } = nearestLine(x, z);
    if (!lane || clearance < LANE_CLEAR || lane.road.y) return;
    const [cx, cz] = cell(x, z).split(',').map(Number);
    for (let gx = cx - 1; gx <= cx + 1; gx++) for (let gz = cz - 1; gz <= cz + 1; gz++) for (const p of taken.get(gx + ',' + gz) || []) {
      const px = x - p.x, pz = z - p.z, along = Math.abs(px * p.dx + pz * p.dz), across = Math.abs(px * p.dz - pz * p.dx);
      if (along < 4.7 && across < 2.1) return;
    }
    if (lane.dx * dx + lane.dz * dz < 0) { dx = -dx; dz = -dz; }
    const taxi = chance(x, z, 2) < TAXIS, [width, length] = taxi ? TAXI : CAR, kind = taxi ? 0 : 3;
    const position = { x, z, heading: Math.atan2(dx, dz), dx, dz, width, length, height: HEIGHT, kind, pick: chance(x, z, 3), paint: chance(x, z, 4),
      edge: -1, speed: 0, road: lane.road.n, lane: lane.id, clearance, bay };
    positions.push(position);
    const key = cell(x, z); (taken.get(key) || taken.set(key, []).get(key)).push(position);
  }

  for (const bay of surveyedBays(data.roadLines || [])) {
    if (chance(bay.x, bay.z, 1) < BAY_FULL && (!pavement || pavement.inRoad(bay.x, bay.z))) add(bay.x, bay.z, bay.dx, bay.dz, true);
  }
  if (!pavement) return positions;
  const half = CAR[0] / 2, long = CAR[1] / 2;
  for (const lane of lanes) {
    const full = KERB_FULL[lane.road.k];
    if (!full || lane.road.y || lane.length < 24) continue;
    for (const side of lane.road.o ? [1, -1] : [1]) for (let at = NODE_CLEAR; at <= lane.length - NODE_CLEAR; at += STEP) {
      const x = lane.ax + lane.dx * at, z = lane.az + lane.dz * at, nx = lane.dz * side, nz = -lane.dx * side;
      if (chance(x, z, side + 5) > full || !pavement.inRoad(x, z)) continue;
      let edge = 1;
      while (edge < 12 && pavement.inRoad(x + nx * edge, z + nz * edge)) edge += .25;
      const off = edge - .25 - FROM_KERB - half, px = x + nx * off, pz = z + nz * off;
      // The far side has to be a footway: nobody parks against a central reservation.
      if (edge >= 12 || off < 1 || ![.6, 1.5].every(d => pavement.inFoot(x + nx * (edge + d), z + nz * (edge + d)))) continue;
      if (![-long, long].every(a => [-half, half].every(b => pavement.inRoad(px + lane.dx * a + nx * b, pz + lane.dz * a + nz * b)))) continue;
      if (byNode(px, pz, NODE_CLEAR) || byJunction(px, pz, SIGNAL_CLEAR) || byApproach(px, pz, APPROACH_CLEAR) || byStop(px, pz, STOP_CLEAR) || byStripe(px, pz, STRIPE_CLEAR)) continue;
      add(px, pz, lane.dx, lane.dz, false);
    }
  }
  return positions;
}
