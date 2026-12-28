// People at the signal crossings: they gather at the kerb while the traffic has green, walk over the surveyed yellow
// bars once it has red, and go on along the footway. Only crossings over one-way approaches: there the red light stops
// every vehicle that could meet them. Like the strollers, each one is a pure function of the signal clock.
const CYCLE = 58, RED = 27, LEAD = 9; // seconds, seconds, metres walked along the footway before and after crossing

const hash = (a, b) => { let h = Math.imul(a + 1, 374761393) ^ Math.imul(b + 1, 668265263); h = Math.imul(h ^ h >>> 13, 1274126177); return ((h ^ h >>> 16) >>> 0) / 4294967296; };

export function createCrossers(signals, stripes = [], inFoot) {
  const crossings = [];
  for (const a of signals.approaches) {
    if (!a.road.o) continue;
    let from = Infinity, to = -Infinity, left = -Infinity, right = Infinity;
    for (const [, kind, r] of stripes) {
      if (kind !== 'signal') continue;
      const cx = (r[0] + r[4]) / 2 - a.x, cz = (r[1] + r[5]) / 2 - a.z, along = cx * a.dx + cz * a.dz, across = cx * a.dz - cz * a.dx;
      if (along < 0 || along > 9 || Math.abs(across) > a.width / 2 + 1.5) continue;
      for (let i = 0; i < r.length; i += 2) { const s = (r[i] - a.x) * a.dx + (r[i + 1] - a.z) * a.dz; from = Math.min(from, s); to = Math.max(to, s); }
      left = Math.max(left, across); right = Math.min(right, across);
    }
    if (to - from < 1.5 || left - right < 2) continue;
    // Out from the outermost bars to the footway on both sides; without one on either side nobody crosses here.
    const mid = (from + to) / 2, foot = off => inFoot(a.x + a.dx * mid + a.dz * off, a.z + a.dz * mid - a.dx * off);
    let l = left, r = right;
    while (l < left + 6 && !foot(l)) l += .4;
    while (r > right - 6 && !foot(r)) r -= .4;
    if (!foot(l) || !foot(r)) continue;
    crossings.push({ a, from: from + .4, to: to - .4, left: l + .7, right: r - .7, people: 5 + Math.floor(hash(a.id, 1) * 9) });
  }
  // Where the footway goes on from the kerb: along the street, away from the junction or towards it.
  for (const c of crossings) for (const side of ['left', 'right']) {
    const { a } = c, off = c[side] + (side === 'left' ? .6 : -.6), mid = (c.from + c.to) / 2;
    c[side + 'Way'] = [-1, 1].find(way => [3, 6, LEAD].every(d => inFoot(a.x + a.dx * (mid + way * d) + a.dz * off, a.z + a.dz * (mid + way * d) - a.dx * off))) || 0;
  }
  function each(x, z, radius, time, draw) {
    for (const c of crossings) {
      const { a } = c;
      if (Math.hypot(a.x - x, a.z - z) > radius) continue;
      const clock = time + a.junction.offset + (a.phase === 0 ? 0 : CYCLE / 2), round = Math.floor(clock / CYCLE), t = clock - round * CYCLE;
      for (let lap = 0; lap < 2; lap++) for (let n = 0; n < c.people; n++) { // those of the last cycle may still be walking on
        const roll = k => hash(a.id * 31 + n * 7 + k, round - lap), pace = 1.15 + roll(0) * .45, start = RED + .8 + roll(1) * 3.2, out = roll(2) < .5;
        const now = t + lap * CYCLE - start, width = c.left - c.right, walk = LEAD / pace, over = width / pace;
        const comes = -(4 + roll(3) * 20); // when it reaches the kerb and waits there
        if (now < comes - walk || now > over + walk) continue;
        const at = c.from + (c.to - c.from) * roll(4), row = roll(5) * 1.3, first = out ? c.left + row : c.right - row, second = out ? c.right - row * .6 : c.left + row * .6;
        const way0 = c[out ? 'leftWay' : 'rightWay'], way1 = c[out ? 'rightWay' : 'leftWay'], sign = out ? -1 : 1;
        let s = at, off = first, dirS = 0, dirO = sign, moving = true;
        if (now < comes) { if (!way0) continue; s = at + way0 * -(now - comes) * pace; dirS = -way0; dirO = 0; }
        else if (now < 0) moving = false;
        else if (now < over) off = first + (second - first) * now / over;
        else { if (!way1) continue; off = second; s = at + way1 * (now - over) * pace; dirS = way1; dirO = 0; }
        const onRoad = off < c.left - .5 && off > c.right + .5;
        draw(a.id * 17 + n * 5 + round % 7, a.x + a.dx * s + a.dz * off, a.z + a.dz * s - a.dx * off, Math.atan2(a.dx * dirS + a.dz * dirO, a.dz * dirS - a.dx * dirO), moving, onRoad ? .02 : .12);
      }
    }
  }
  return { crossings, each };
}
