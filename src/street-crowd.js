// People on the footways. Every walker follows a surveyed footway as a pure function of the clock, so the street
// ahead is already busy when the car turns into it: nobody has to be placed out of sight first.
// The footway is HyD's survey; how many people walk on it, and how, is a game look.
const STEP = 4; // metres between samples along a road
const REACH = 16, NARROWEST = 1.6, WIDEST = 5; // metres: how far from the road centre edge to look, and the walkable strip
const FROM_KERB = .6, FROM_WALL = 1; // photographed shopfronts stand a little in front of the surveyed building line
const JOIN = 9; // metres: strips closer than this are one walk
const AREA = 12, CLOSEST = 2.6, SPARSEST = 5.5; // square metres of footway per person at full density, and limits in metres between them
const STANDING = .16; // share of people who stand (phone, waiting, window) instead of walking
const TURN = .8; // seconds of standing still before walking back

// Strips of walkable footway: rows of [kerb x, kerb z, wall x, wall z], one every few metres.
export function createFootways(roads, { inRoad, inFoot }) {
  const strips = [];
  for (const road of roads) {
    if (/^(trunk|motorway)/.test(road.k)) continue;
    const plaza = road.k === 'pedestrian', half = road.w / 2;
    for (const side of plaza ? [1] : [-1, 1]) {
      let row = null;
      const end = () => { if (row?.length > 1) strips.push(row); row = null; };
      let carry = 0;
      for (let i = 1; i < road.p.length; i++) {
        const [ax, az] = road.p[i - 1], [bx, bz] = road.p[i], length = Math.hypot(bx - ax, bz - az);
        if (!length) continue;
        const dx = (bx - ax) / length, dz = (bz - az) / length, nx = dz * side, nz = -dx * side;
        const h0 = road.y?.[i - 1] || 0, h1 = road.y?.[i] || 0;
        for (let at = carry; at < length; at += STEP) {
          const x = ax + dx * at, z = az + dz * at;
          if (h0 + (h1 - h0) * at / length > 1) { end(); continue; }
          let from = -1, to = -1;
          if (plaza) {
            if (!inRoad(x, z)) { from = -Math.min(half, 3); to = -from; }
          } else {
            // Outwards from the carriageway to the first footway, then across it.
            const foot = d => inFoot(x + nx * d, z + nz * d);
            for (let d = Math.max(0, half - 3); d < half + REACH; d++) {
              if (from < 0) { if (foot(d)) from = foot(d - .5) ? d - .5 : d; }
              else if (!foot(d)) { to = foot(d - .5) ? d - .5 : d - 1; break; } else if (d - from >= WIDEST) { to = d; break; }
            }
            // A strip with traffic on its far side is an island, not a place to stroll.
            if (to >= 0 && [1, 2.5, 4].some(more => inRoad(x + nx * (to + more), z + nz * (to + more)))) to = -1;
          }
          if (to - from < NARROWEST) { end(); continue; }
          const point = [x + nx * from, z + nz * from, x + nx * to, z + nz * to], last = row?.at(-1);
          // A sudden step sideways is a different piece of footway.
          if (last && Math.hypot(point[0] - last[0], point[1] - last[1]) > STEP * 1.6) end();
          (row ||= []).push(point);
        }
        carry = (carry - length) % STEP; if (carry < 0) carry += STEP;
      }
      end();
    }
  }
  return join(strips, inRoad);
}

// Streets are mapped in short pieces. Walks continue across them, but never over a carriageway.
function join(strips, inRoad) {
  const mid = p => [(p[0] + p[2]) / 2, (p[1] + p[3]) / 2], cell = p => Math.round(p[0] / JOIN) + ',' + Math.round(p[1] / JOIN);
  const ends = new Map(), gone = new Set();
  const list = (row, add) => { for (const p of [row[0], row.at(-1)]) { const k = cell(mid(p)); if (add) (ends.get(k) || ends.set(k, new Set()).get(k)).add(row); else ends.get(k)?.delete(row); } };
  for (const row of strips) list(row, true);
  const out = [];
  for (let row of strips) {
    if (gone.has(row)) continue;
    list(row, false); gone.add(row);
    for (let flips = 0; flips < 2;) {
      const tail = mid(row.at(-1)), before = mid(row.at(-2)), hx = tail[0] - before[0], hz = tail[1] - before[1];
      let best = null, bestAway = JOIN;
      const [cx, cz] = cell(tail).split(',').map(Number);
      for (let gx = cx - 1; gx <= cx + 1; gx++) for (let gz = cz - 1; gz <= cz + 1; gz++) for (const other of ends.get(gx + ',' + gz) || []) for (const back of [false, true]) {
        const a = mid(back ? other.at(-1) : other[0]), b = mid(back ? other.at(-2) : other[1]), away = Math.hypot(a[0] - tail[0], a[1] - tail[1]);
        const turn = hx * (b[0] - a[0]) + hz * (b[1] - a[1]);
        if (away >= bestAway || turn <= .7 * Math.hypot(hx, hz) * Math.hypot(b[0] - a[0], b[1] - a[1])) continue;
        if ([.25, .5, .75].some(t => inRoad(tail[0] + (a[0] - tail[0]) * t, tail[1] + (a[1] - tail[1]) * t))) continue;
        best = [other, back]; bestAway = away;
      }
      if (best) {
        const [other, back] = best; list(other, false); gone.add(other);
        // Read backwards, the kerb side stays the kerb side.
        row = row.concat(back ? other.slice().reverse() : other);
      } else { row = row.slice().reverse(); flips++; }
    }
    out.push(row);
  }
  return out;
}

const hash = (a, b) => { let h = Math.imul(a + 1, 374761393) ^ Math.imul(b + 1, 668265263); h = Math.imul(h ^ h >>> 13, 1274126177); return ((h ^ h >>> 16) >>> 0) / 4294967296; };

// Fixed cast for each footway: the same person is found on the same street every time the car comes by.
export function createStrollers(footways, busyAt = () => 1) {
  const walks = [];
  let serial = 0;
  footways.forEach((row, id) => {
    const at = new Float32Array(row.length);
    for (let i = 1; i < row.length; i++) at[i] = at[i - 1] + Math.hypot((row[i][0] + row[i][2] - row[i - 1][0] - row[i - 1][2]) / 2, (row[i][1] + row[i][3] - row[i - 1][1] - row[i - 1][3]) / 2);
    const length = at[row.length - 1];
    if (length < 10) return;
    const walk = { row, at, length, people: [], minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
    for (const p of row) { walk.minX = Math.min(walk.minX, p[0]); walk.maxX = Math.max(walk.maxX, p[0]); walk.minZ = Math.min(walk.minZ, p[1]); walk.maxZ = Math.max(walk.maxZ, p[1]); }
    const width = row.reduce((sum, p) => sum + Math.hypot(p[0] - p[2], p[1] - p[3]), 0) / row.length;
    const spacing = Math.max(CLOSEST, Math.min(SPARSEST, AREA / width)); // wide footways are the main ones, and carry the crowds
    for (let n = 0; n < length / spacing; n++) {
      const roll = k => hash(id * 7 + k, n), start = (n + roll(1)) * spacing % length;
      const near = row[Math.min(row.length - 1, Math.round(start / length * (row.length - 1)))];
      // `rank` against the street's busyness decides who is out; rain lowers it for everyone alike.
      const person = { walk, start, back: roll(2) < .5, across: roll(3), speed: 1 + roll(4) * .5, stands: roll(5) < STANDING, face: Math.floor(roll(6) * 3),
        rank: roll(7) / Math.max(.01, busyAt(near[0], near[1])), look: serial++, away: 0, slot: null, hint: 0 };
      walk.people.push(person);
      if (!person.stands && roll(8) < .22) walk.people.push({ ...person, across: person.across < .5 ? person.across + .5 : person.across - .5, start: Math.max(0, start - .4), look: serial++ });
    }
    walks.push(walk);
  });

  // Where a person is at a moment: up the footway, a short stop, and back again.
  function place(person, clock, out, aside = 0) {
    const { walk, speed } = person, { row, at, length } = walk;
    let s = person.start, direction = person.back ? -1 : 1;
    out.moving = !person.stands;
    if (!person.stands) {
      const leg = length / speed + TURN, first = (person.back ? length - s : s) / speed;
      const t = (first + clock) % (2 * leg), on = t % leg, forth = (t < leg) !== person.back;
      const gone = Math.min(length, on * speed);
      s = forth ? gone : length - gone; direction = forth ? 1 : -1; out.moving = on * speed < length;
    }
    let i = person.hint;
    if (i >= row.length - 1 || at[i] > s) i = 0;
    while (i < row.length - 2 && at[i + 1] < s) i++;
    person.hint = i;
    const a = row[i], b = row[i + 1], t = Math.max(0, Math.min(1, (s - at[i]) / (at[i + 1] - at[i] || 1)));
    const kx = a[0] + (b[0] - a[0]) * t, kz = a[1] + (b[1] - a[1]) * t, wx = a[2] + (b[2] - a[2]) * t, wz = a[3] + (b[3] - a[3]) * t;
    const width = Math.hypot(wx - kx, wz - kz) || 1;
    // Those who stand keep out of the way, by the wall or at the kerb.
    const lane = person.stands ? (person.face === 0 ? 0 : 1) : person.across;
    const wall = Math.min(FROM_WALL, width * .35), across = Math.min(1 - wall / width, (FROM_KERB + (width - FROM_KERB - wall) * lane + aside) / width);
    out.x = kx + (wx - kx) * across; out.z = kz + (wz - kz) * across;
    const toRoad = person.stands && person.face !== 2;
    if (person.stands) out.heading = toRoad ? Math.atan2(kx - wx, kz - wz) : Math.atan2(wx - kx, wz - kz);
    else {
      const f = across, ex = b[0] + (b[2] - b[0]) * f - a[0] - (a[2] - a[0]) * f, ez = b[1] + (b[3] - b[1]) * f - a[1] - (a[3] - a[1]) * f;
      out.heading = Math.atan2(ex * direction, ez * direction);
    }
    return out;
  }

  const at = { x: 0, z: 0, heading: 0, moving: true }, found = [], byAway = (a, b) => a.away < b.away ? -1 : a.away > b.away ? 1 : 0; // a difference would allocate a number per call
  // The nearest people within `radius`, nearest first.
  function nearest(x, z, clock, radius, turnout = 1) {
    found.length = 0;
    for (const walk of walks) {
      if (walk.minX > x + radius || walk.maxX < x - radius || walk.minZ > z + radius || walk.maxZ < z - radius) continue;
      for (const person of walk.people) {
        if (person.rank > turnout) continue;
        place(person, clock - (person.slot?.lag || 0), at);
        const ax = at.x - x, az = at.z - z; person.away = Math.sqrt(ax * ax + az * az); // Math.hypot allocates
        if (person.away < radius) found.push(person);
      }
    }
    return found.sort(byAway);
  }
  return { walks, place, nearest };
}
