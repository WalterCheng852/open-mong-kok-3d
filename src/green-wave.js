// Junction offsets that let steady driving along a street meet several greens in a row. The cycle itself is still
// the game's simulation; this only decides when each junction starts it, so nothing here claims real timings.
import { roadSpeed } from './road-speed.js';

const CYCLE = 58, GREEN = 24, REACH = 400, STARTS = 6, PACE = .9; // a careful driver averages a little under the street's speed
const WEIGHT = { trunk: 4, primary: 4, secondary: 3, tertiary: 2 };

// Average seconds lost when vehicles leaving during one green reach the next light `late` seconds into its cycle.
// Most leave as it turns green, because they were stopped there; a stop costs braking and pulling away as well.
const STOP = 10, LOSS = Array.from({ length: CYCLE }, (_, late) => {
  let total = 0, count = 0;
  for (let t = 0; t < GREEN; t++) {
    const at = (late + t) % CYCLE, share = t < 6 ? 4 : 1;
    if (at >= GREEN) total += share * (CYCLE - at + STOP);
    count += share;
  }
  return total / count;
});
const wrap = value => ((Math.round(value) % CYCLE) + CYCLE) % CYCLE;

export function coordinate(junctions, approaches) {
  const links = junctions.map(() => []), index = new Map(junctions.map((junction, i) => [junction, i]));
  for (const from of approaches) {
    // The next light straight ahead; street names change along one road, so the name is not compared.
    let next = null, nearest = REACH;
    for (const to of approaches) {
      if (to.junction === from.junction || to.dx * from.dx + to.dz * from.dz < .8) continue;
      const x = to.x - from.x, z = to.z - from.z, ahead = x * from.dx + z * from.dz;
      if (ahead <= 0 || Math.abs(x * from.dz - z * from.dx) > Math.max(12, ahead * .4)) continue;
      const metres = Math.hypot(x, z);
      if (metres < nearest) { nearest = metres; next = to; }
    }
    if (!next) continue;
    const seconds = nearest / (roadSpeed(from.road) * PACE), i = index.get(from.junction), j = index.get(next.junction);
    const link = { i, j, shift: seconds + (next.phase - from.phase) * CYCLE / 2, weight: WEIGHT[from.road.k] || 1 };
    links[i].push(link); links[j].push(link);
  }
  // Settle one junction at a time on the offset that costs its neighbours least. Each start ends in a different
  // compromise between crossing streets, so keep the best of several.
  const cost = (offsets, list) => list.reduce((sum, { i, j, shift, weight }) => sum + weight * LOSS[wrap(offsets[j] - offsets[i] + shift)], 0);
  const all = [...new Set(links.flat())];
  let offsets = null, total = Infinity;
  for (let start = 0; start < STARTS; start++) {
    const trial = junctions.map((junction, i) => wrap(junction.offset + start * (i % 7) * 11));
    for (let round = 0, changed = true; changed && round < 12; round++) {
      changed = false;
      for (let k = 0; k < trial.length; k++) {
        const current = trial[k];
        let best = current, least = cost(trial, links[k]);
        for (let step = 1; step < CYCLE; step++) {
          trial[k] = (current + step) % CYCLE;
          const loss = cost(trial, links[k]);
          if (loss < least - 1e-9) { least = loss; best = trial[k]; }
        }
        trial[k] = best;
        changed ||= best !== current;
      }
    }
    const loss = cost(trial, all);
    if (loss < total) { total = loss; offsets = trial; }
  }
  junctions.forEach((junction, i) => { junction.offset = offsets[i]; });
  return all.length;
}
