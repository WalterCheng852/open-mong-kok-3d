// Moving traffic for the whole map: left-hand lanes from the road map, real one-way streets, the map's signals, safe
// gaps, one vehicle at a time through a conflicting turn. How many vehicles there are, their kinds and their routes
// are made up. Every vehicle in the district is simulated, so a street seen from any height is already running; the
// same seed and the same time steps always give the same traffic, which the film depends on.
import { isSceneryRoad } from './world.js';
import { roadSpeed } from './road-speed.js';

const DRIVABLE = new Set(['primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'primary_link', 'secondary_link', 'tertiary_link', 'trunk', 'trunk_link']);
// Metres of lane per vehicle. Main streets carry the traffic; lanes behind them see a car now and then.
const SPACING = { trunk: 60, trunk_link: 75, primary: 28, primary_link: 50, secondary: 34, secondary_link: 56, tertiary: 42, tertiary_link: 62 };
const RANK = { trunk: 5, primary: 4, secondary: 3, tertiary: 2 };
export const KINDS = [ // taxi, minibus, bus, private car
  { length: 4.4, width: 1.75, height: 1.6, base: 2.7, share: .3 }, { length: 6.4, width: 2, height: 2.7, base: 3.6, share: .14 },
  { length: 10.3, width: 2.45, height: 4.4, base: 5.8, share: .09 }, { length: 4.2, width: 1.8, height: 1.6, base: 2.6, share: 1 },
];
const GAP = 1.9, HEADWAY = 1.15, PULL = 1.7, BRAKE = 2.4, LOOK = 75; // metres, seconds, m/s2, m/s2, metres
const TICKS = 6; // each vehicle thinks every sixth frame and rolls on in between
const STILL = 75; // seconds, longer than any red light
const PATIENCE = 14, GIVE_UP = 45, SHARP = 900; // seconds: then it goes anyway; then, unseen, it starts again elsewhere. Metres.

export function random(seed) { return () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

export function buildLanes(data) {
  const lanes = [], exits = new Map();
  for (const road of data.roads) {
    if (!DRIVABLE.has(road.k) || (isSceneryRoad(road) && !road.deck)) continue;
    for (let i = 1; i < road.p.length; i++) for (const direction of road.o ? [1] : [1, -1]) {
      const from = direction === 1 ? i - 1 : i, to = direction === 1 ? i : i - 1, a = road.p[from], b = road.p[to], length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (length < .001) continue;
      const dx = (b[0] - a[0]) / length, dz = (b[1] - a[1]) / length, offset = road.w * (road.o ? .22 : .25);
      const lane = { id: lanes.length, from: a.join(','), to: b.join(','), road, length, dx, dz, ay: road.y?.[from] || 0, by: road.y?.[to] || 0, heading: Math.atan2(dx, dz),
        ax: a[0] + dz * offset, az: a[1] - dx * offset, bx: b[0] + dz * offset, bz: b[1] - dx * offset, next: [], here: [], stops: [], speed: roadSpeed(road) };
      lanes.push(lane);
      if (!exits.has(lane.from)) exits.set(lane.from, []);
      exits.get(lane.from).push(lane);
    }
  }
  for (const lane of lanes) lane.next = (exits.get(lane.to) || []).filter(n => n.to !== lane.from || n.road !== lane.road);
  // Map-cut stubs are not destinations; prune chains that cannot continue.
  for (const lane of lanes) lane.live = true;
  for (let changed = true; changed;) { changed = false; for (const lane of lanes) if (lane.live && !lane.next.some(n => n.live)) { lane.live = false; changed = true; } }
  for (const lane of lanes) lane.next = lane.next.filter(n => n.live);
  return lanes;
}

// Wide roads carry traffic side by side. Shifts are metres to the left of the lane line, kerb side first; a road
// without room for a second vehicle on surveyed carriageway keeps the one line.
export function laneSlots(lane, pavement) {
  const { w, l, o } = lane.road, one = [0], outer = 1.6 - .72 * w;
  const slots = o ? (l >= 3 && w >= 9.6 ? [0, outer / 2, outer] : l >= 2 && w >= 6.4 ? [0, -.44 * w] : one) : l >= 4 && w >= 12 ? [.125 * w, -.125 * w] : one;
  if (slots.length < 2 || !pavement) return slots;
  for (const shift of slots) for (const edge of [-1, 1]) for (const t of [0, .5, 1]) {
    const out = shift + edge, x = lane.ax + (lane.bx - lane.ax) * t + lane.dz * out, z = lane.az + (lane.bz - lane.az) * t - lane.dx * out;
    if (!pavement.inRoad(x, z)) return one;
  }
  return slots;
}

export function createTraffic(data, signals, { density = 1, seed = 852 } = {}) {
  const roll = random(seed), lanes = buildLanes(data), vehicles = [];
  for (const lane of lanes) lane.slots = laneSlots(lane, data.pavement);
  const shift = (lane, slot) => lane.slots[Math.min(slot, lane.slots.length - 1)];
  // Stop lines, found once. A line can stand on any of the short pieces a street is mapped in.
  for (const a of signals.approaches) for (const lane of lanes) {
    if (lane.ay > 2 || a.dx * lane.dx + a.dz * lane.dz < .75) continue;
    const s = (a.x - lane.ax) * lane.dx + (a.z - lane.az) * lane.dz, off = Math.abs((a.x - lane.ax) * a.dz - (a.z - lane.az) * a.dx - (lane.dx * a.dz - lane.dz * a.dx) * s);
    if (s > 0 && s <= lane.length && off < a.width / 2 + .6) lane.stops.push({ s, a });
  }

  // --- the line through a turn: rounded off between the two lanes, so nobody pivots on the spot.
  const trim = (a, b, slot) => { const bend = 1 - (a.dx * b.dx + a.dz * b.dz); return Math.min(1.5 + 7 * Math.min(1, bend) + Math.min(12, 3 * Math.abs(shift(b, slot) - shift(a, slot))), a.length * .45, b.length * .45); };
  const at = (lane, s, slot, out) => { const k = shift(lane, slot); out.x = lane.ax + lane.dx * s + lane.dz * k; out.z = lane.az + lane.dz * s - lane.dx * k; out.y = lane.ay + (lane.by - lane.ay) * s / lane.length; return out; };
  const p = {}, q = {}, e = {}, f = {};
  function corner(a, b, slotA, slotB, u, t, out) {
    at(a, a.length - t, slotA, p); at(b, t, slotB, q);
    // The bend runs round the point where the two lines meet; for nearly straight lanes halfway between their ends.
    const cross = a.dx * b.dz - a.dz * b.dx;
    let cx, cz;
    if (Math.abs(cross) > .3) { const k = ((q.x - p.x) * b.dz - (q.z - p.z) * b.dx) / cross; cx = p.x + a.dx * Math.max(0, Math.min(20, k)); cz = p.z + a.dz * Math.max(0, Math.min(20, k)); }
    else { cx = (p.x + q.x) / 2; cz = (p.z + q.z) / 2; }
    const v = 1 - u;
    out.x = p.x * v * v + 2 * cx * u * v + q.x * u * u; out.z = p.z * v * v + 2 * cz * u * v + q.z * u * u; out.y = p.y * v + q.y * u;
    return out;
  }
  function front(v, out) {
    const lane = v.lane, next = v.route[0], t = next ? trim(lane, next, v.slot) : 0;
    if (next && v.s > lane.length - t) return corner(lane, next, v.slot, v.slot, (v.s - lane.length + t) / (2 * t), t, out);
    const before = v.from, r = before ? trim(before, lane, v.slot) : 0;
    if (before && v.s < r) return corner(before, lane, v.slot, v.slot, .5 + v.s / (2 * r), r, out);
    return at(lane, v.s, v.slot, out);
  }

  // --- turns that cannot be made at the same time
  const met = new Map(), nodes = new Map();
  const path = (a, b, slot) => { const t = 6, out = []; for (let i = 0; i <= 8; i++) { const s = i / 4 - 1, o = {}; if (s <= 0) at(a, Math.max(0, a.length + s * t), slot, o); else at(b, Math.min(b.length, s * t), slot, o); out.push(o); } return out; };
  function conflict(a, b, j, c, d, k) {
    if (a === c) return false; // same lane: they follow each other
    const key = [a.id, b.id, j, c.id, d.id, k].join();
    let is = met.get(key);
    if (is === undefined) { const one = path(a, b, j), two = path(c, d, k); is = one.some(m => two.some(n => Math.hypot(m.x - n.x, m.z - n.z) < 2.3)); met.set(key, is); }
    return is;
  }
  const inbound = new Map();
  for (const lane of lanes) inbound.set(lane.to, (inbound.get(lane.to) || 0) + 1);
  function release(v, all) {
    while (v.claims.length && (all || v.claims[0].past)) { const c = v.claims.shift(), list = nodes.get(c.node); list.splice(list.indexOf(c), 1); }
  }
  // A vehicle takes a node with its turn through it; one coming along the bigger street is given way to.
  function claim(v, a, b, away) {
    const mine = v.claims.find(c => c.a === a && c.b === b && !c.past);
    if (mine) return true;
    let list = nodes.get(a.to); if (!list) nodes.set(a.to, list = []);
    // After a long wait the next gap is its own: only those already in the way still count.
    if (!v.pass) for (const c of list) if (c.v !== v && (v.wait < PATIENCE || c.past || c.v.lane === c.a && c.a.length - c.v.s < 7 && c.v.speed > .3) && conflict(a, b, v.slot, c.a, c.b, c.v.slot)) { v.block = c.v; return false; }
    const turning = a.dx * b.dx + a.dz * b.dz < .7, rank = (RANK[a.road.k] || 1) - (turning ? .5 : 0);
    if (!v.pass && v.wait < 6 && !a.stops.length) for (const other of incoming.get(a.to) || []) {
      if (other === a || (RANK[other.road.k] || 1) <= rank || other.dx * a.dx + other.dz * a.dz < -.9 && !turning) continue;
      for (const o of other.here) if (o.route[0] && other.length - o.s < 4 + o.speed * 2.6 && o.speed > 1.5 && conflict(a, b, v.slot, other, o.route[0], o.slot)) { v.block = o; return false; }
    }
    if (away > 26) return true; // too early to hold it
    const c = { v, a, b, node: a.to, past: false }; list.push(c); v.claims.push(c);
    return true;
  }
  const incoming = new Map();
  for (const lane of lanes) (incoming.get(lane.to) || incoming.set(lane.to, []).get(lane.to)).push(lane);

  function plan(v) {
    let ahead = v.lane.length - v.s, last = v.route.at(-1) || v.lane;
    for (const lane of v.route) ahead += lane.length;
    while (ahead < LOOK + 40) {
      const before = v.route.at(-2) || (v.route.length ? v.lane : v.from);
      let ways = last.next.filter(n => n.to !== last.from);
      if (!ways.length) ways = last.next;
      if (ways.length > 1) {
        // Buses and most others keep to the main street; the outer lane does not turn across the kerb lane, nor the kerb lane right.
        const outer = last.slots.length > 1 && v.slot > 0, fits = ways.filter(n => { const left = n.dx * last.dz - n.dz * last.dx; return last.slots.length < 2 || (outer ? left < .5 : left > -.5); });
        if (fits.length) ways = fits;
        const lights = near(last); // at signals nobody turns right across oncoming traffic when there is another way on
        const calm = lights ? ways.filter(n => n.dx * last.dz - n.dz * last.dx > -.5) : ways;
        if (calm.length) ways = calm;
        // Drivers know where it is stuck: a street full of standing cars is passed by if there is another.
        const full = n => { let cars = 0, room = 0; for (let k = 0; n && k < 4 && room < 90; k++, n = n.next.length === 1 || k < 1 ? n.next[0] : null) { cars += n.here.reduce((sum, o) => sum + (o.speed < 2 ? o.length + 2 : 2), 0); room += n.length * n.slots.length; } return Math.min(1, cars / room); };
        const weigh = n => (RANK[n.road.k] || (v.kind === 2 ? .05 : .8)) * (n.road.zh === last.road.zh ? 2.5 : 1) * (n === before ? .1 : 1) * (1.03 - full(n)) ** 3;
        let pick = roll() * ways.reduce((sum, n) => sum + weigh(n), 0), i = 0;
        while (i < ways.length - 1 && (pick -= weigh(ways[i])) > 0) i++;
        last = ways[i];
      } else last = ways[0];
      if (!last) return;
      v.route.push(last); ahead += last.length;
    }
  }
  const nearLights = new Map();
  function near(lane) { let is = nearLights.get(lane); if (is === undefined) nearLights.set(lane, is = signals.junctions.some(j => Math.hypot(j.x - lane.bx, j.z - lane.bz) < 32)); return is; }

  // What the driver sees ahead: speed wanted and room, whichever holds back the most.
  function think(v, dt) {
    plan(v);
    const reach = v.length / 2, look = Math.min(LOOK, 14 + v.speed * 3.6);
    let pull = PULL * (1 - (v.speed / Math.min(v.top, v.lane.speed * v.pace)) ** 4), red = false;
    v.who = null; v.yields = false;
    const hold = (gap, speed, who = null, yields = false) => {
      const before = pull;
      const wish = GAP + Math.max(0, v.speed * HEADWAY + v.speed * (v.speed - speed) / (2 * Math.sqrt(PULL * BRAKE)));
      pull = Math.min(pull, gap <= .05 ? -9 : PULL * (1 - (v.speed / 15) ** 4 - (wish / gap) ** 2));
      if (pull < before) { v.who = who; v.yields = yields; }
    };
    let lane = v.lane, before = v.from, start = -v.s, leader = Infinity, leaderSpeed = 0;
    for (let i = -1; i < v.route.length; i++) {
      if (i >= 0) { start += lane.length; before = lane; lane = v.route[i]; }
      if (start > look) break;
      if (i >= 0) {
        // Slow for a bend, and give way where the lines cross.
        const bend = 1 - (before.dx * lane.dx + before.dz * lane.dz);
        if (bend > .12 && start > -1) { const slow = bend > .6 ? 4.6 : 7; pull = Math.min(pull, (slow * slow - v.speed * v.speed) / (2 * Math.max(1, start - 4))); }
        if (inbound.get(before.to) > 1 && leader > start && !claim(v, before, lane, start)) { hold(Math.max(.01, start - reach - 5), 0, v.block, true); break; }
      }
      let narrow = false; // two lines run into one a little further on: fall in behind each other here
      for (let k = i + 1, room = start + lane.length; k < v.route.length && room < 32 && !narrow; room += v.route[k++].length) narrow = v.route[k].slots.length < lane.slots.length;
      for (const o of lane.here) {
        if (o === v) continue;
        const d = start + o.s;
        if (d < 0 || d === 0 && o.id > v.id || d >= leader) continue;
        if (!narrow && lane.slots.length > 1 && Math.min(o.slot, lane.slots.length - 1) !== Math.min(v.slot, lane.slots.length - 1)) continue;
        leader = d; leaderSpeed = o.speed; v.behind = o;
      }
      // Somebody whose nose is already round the corner may still have its tail in this lane.
      for (const stop of lane.stops) {
        const d = start + stop.s - reach;
        if (d < -.6 || d > look) continue;
        const colour = signals.stateAt(stop.a);
        if (colour === 'red' || colour === 'redamber' || colour === 'amber' && d > v.speed * v.speed / 5) { hold(Math.max(.01, d - .4 + GAP), 0); red = true; }
        else if (colour === 'green' && d < 12) v.box = { from: start + stop.s, room: Math.min(40, (stop.a.box || 22)) };
      }
      if (leader < Infinity) break;
    }
    if (leader < Infinity) {
      const o = v.behind, gap = leader - reach - o.length / 2;
      hold(gap, leaderSpeed, o);
      // Room to leave the junction again, or it waits at the line although it is green.
      if (v.box && leaderSpeed < 1 && leader > v.box.from && leader - o.length / 2 < v.box.from + v.box.room + v.length && v.wait < PATIENCE) { hold(Math.max(.01, v.box.from - reach - .4 + GAP), 0, o); red ||= o.red; }
      red ||= o.red && gap < 8;
    }
    // Eyes: whatever stands across the bonnet counts, whichever line it is on. Long waits end the politeness.
    if (!v.pass && !v.distant) {
      const cx = Math.floor(v.x / CELL), cz = Math.floor(v.z / CELL);
      for (let gx = cx - 1; gx <= cx + 1; gx++) for (let gz = cz - 1; gz <= cz + 1; gz++) for (const o of grid.get(gx * 4096 + gz | 0) || NOBODY) {
        if (o === v || Math.abs(o.y - v.y) > 2) continue;
        const x = o.x - v.x, z = o.z - v.z, ahead = x * v.dx + z * v.dz, along = v.dx * o.dx + v.dz * o.dz;
        if (ahead <= .2 || along < -.5) continue;
        const cross = Math.abs(v.dx * o.dz - v.dz * o.dx), room = ahead - reach - (Math.abs(along) * o.length + cross * o.width) / 2;
        if (room > 9 || Math.abs(x * v.dz - z * v.dx) > (v.width + cross * o.length + Math.abs(along) * o.width) / 2 + .1) continue;
        if (along > .9 && o.speed > v.speed) continue; // pulling away
        hold(Math.max(.01, room + 1), Math.max(0, o.speed * along), o, true); red ||= o.red;
      }
    }
    v.box = null; v.red = red;
    v.pull = Math.max(-7, pull);
    v.wait = v.speed > .4 || red ? 0 : v.wait + dt; v.still = v.speed > .4 ? 0 : v.still + dt;
    // Vehicles that wait for each other in a ring would wait for ever: one of those giving way is waved through.
    v.pass = Math.max(0, v.pass - dt);
    if (v.yields && v.still > 2.5 && !v.pass) {
      let o = v.who, first = true;
      for (let n = 0; o && o !== v && n < 24 && o.speed < .4; n++) { if (o.yields && o.id < v.id) first = false; o = o.who; }
      if (o === v && first) v.pass = 4;
    }
  }

  const CELL = 14, NOBODY = [], grid = new Map();
  function sort() {
    for (const list of grid.values()) list.length = 0;
    // `| 0`: the key stays a small integer, so looking it up allocates nothing.
    for (const v of vehicles) { const k = Math.floor(v.x / CELL) * 4096 + Math.floor(v.z / CELL) | 0; (grid.get(k) || grid.set(k, []).get(k)).push(v); }
  }
  function enter(v, lane) { lane.here.push(v); v.lane = lane; }
  function leave(v) { const list = v.lane.here, i = list.indexOf(v); list[i] = list.at(-1); list.pop(); }
  function roll_(v, dt) {
    v.speed = Math.max(0, v.speed + v.pull * dt);
    v.s += v.speed * dt;
    while (v.s >= v.lane.length && v.route.length) {
      v.s -= v.lane.length; leave(v); v.from = v.lane; enter(v, v.route.shift());
      for (const c of v.claims) if (c.b === v.lane) c.past = true;
      if (!v.route.length) plan(v);
    }
    // The node is free again once the tail is through it.
    if (v.claims.length && v.claims[0].past && (v.s > v.length / 2 + 3 || v.claims[0].b !== v.lane)) release(v);
    settle(v);
  }
  // The rear axle is towed by the front one, which is how a vehicle takes a corner.
  function settle(v) {
    front(v, e);
    // Streets change width between two mapped pieces, which moves the line sideways at once. Nobody drives like that:
    // the front wheels drift across to it, and only a real bend lets them turn further.
    if (!Number.isNaN(v.fx)) { // NaN, not undefined: a field that once held a non-number allocates on every store
      const next = v.route[0], turning = next && v.lane.dx * next.dx + v.lane.dz * next.dz < .9 && v.lane.length - v.s < 14 || v.from && v.lane.dx * v.from.dx + v.lane.dz * v.from.dz < .9 && v.s < 14;
      const lx = e.x - v.fx, lz = e.z - v.fz, on = lx * v.lane.dx + lz * v.lane.dz, side = lx * v.lane.dz - lz * v.lane.dx, most = Math.abs(on) * (v.kind === 2 ? .14 : .2);
      if (!turning && Math.abs(side) > most && Math.abs(side) < 9) { const back = side - Math.sign(side) * most; e.x -= v.lane.dz * back; e.z += v.lane.dx * back; }
    }
    v.fx = e.x; v.fz = e.z;
    const x = e.x - v.rx, z = e.z - v.rz, d = Math.hypot(x, z);
    if (d > .01) { v.dx = x / d; v.dz = z / d; }
    v.rx = e.x - v.dx * v.base; v.rz = e.z - v.dz * v.base;
    v.x = e.x - v.dx * v.base / 2; v.z = e.z - v.dz * v.base / 2; v.y = e.y;
    v.heading = Math.atan2(v.dx, v.dz);
  }

  const places = lanes.filter(l => l.live && l.length > 12);
  function put(v, lane, slot, s) {
    v.slot = slot; v.s = s; v.from = null; v.route = []; v.speed = v.pull = v.wait = v.still = v.pass = 0; v.who = v.block = null; v.yields = false; v.claims = []; v.red = false;
    enter(v, lane); plan(v);
    at(lane, s, slot, f); v.rx = f.x - lane.dx * v.base; v.rz = f.z - lane.dz * v.base; v.fx = NaN; settle(v);
  }
  for (const lane of places) {
    const spacing = (SPACING[lane.road.k] || 78) / density;
    for (let slot = 0; slot < lane.slots.length; slot++) for (let s = 6 + roll() * spacing; s < lane.length - 6; s += Math.max(14, spacing * (.4 + 1.2 * roll()))) {
      if (lane.here.some(o => Math.abs(o.s - s) < 13 && o.slot === slot)) continue;
      let kind = 0, pick = roll();
      while (pick > KINDS[kind].share && kind < 3) pick -= KINDS[kind++].share;
      if (kind === 2 && (slot || !(RANK[lane.road.k] >= 3))) kind = 3; // double-deckers stay on the main streets, along the kerb
      // Every field a vehicle will ever carry, here: an object grown property by property turns into a dictionary, and
      // then each number stored into it (dozens a frame for thousands of vehicles) is a new allocation.
      const { length, width, height, base, share } = KINDS[kind];
      const v = { id: vehicles.length, active: true, kind, length, width, height, base, share, pick: roll(), paint: roll(), top: 9 + roll() * 6, pace: .85 + roll() * .3,
        slot: 0, s: 0, speed: 0, pull: 0, wait: 0, still: 0, pass: 0, since: 0, x: 0, y: 0, z: 0, dx: 0, dz: 0, rx: 0, rz: 0, fx: NaN, fz: 0, heading: 0, away: 0, lod: 0,
        lane: null, from: null, route: null, claims: null, who: null, block: null, behind: null, box: null, yields: false, red: false, distant: false };
      put(v, lane, slot, s); vehicles.push(v);
    }
  }

  let beat = 0;
  // `seen(x, z)` keeps a vehicle that has to start again from doing so in view.
  function update(dt, seen = () => false, eye = null) {
    if (!dt) return;
    beat = (beat + 1) % TICKS;
    if (beat % 3 === 0) sort();
    for (const v of vehicles) {
      v.since = (v.since || 0) + dt;
      if (v.id % TICKS === beat) {
        v.distant = eye !== null && Math.abs(v.x - eye.x) + Math.abs(v.z - eye.z) > SHARP; // nobody can tell from there
        think(v, v.since); v.since = 0;
        if ((v.wait > GIVE_UP || v.still > STILL) && !seen(v.x, v.z)) {
          const lane = places[Math.floor(roll() * places.length)];
          const s = lane.length / 2, spot = at(lane, s, 0, f);
          if (!lane.here.length && lane.length > 25 && !seen(spot.x, spot.z)) { release(v, true); leave(v); put(v, lane, 0, s); }
        }
      }
      roll_(v, dt);
    }
  }
  for (const v of vehicles) v.speed = Math.min(6, v.lane.speed);
  for (let i = 0; i < 240; i++) update(.05); // a quarter of a minute, so queues and gaps have formed before anybody looks
  return { lanes, vehicles, update };
}
