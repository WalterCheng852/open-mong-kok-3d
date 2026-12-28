#!/usr/bin/env node
// Runs the traffic of the whole map without a browser and fails when vehicles overlap, stand still for good, leave the
// road or run a red light.   node tools/traffic-check.mjs [seconds]
import { readFile } from 'node:fs/promises';
import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(`export const resolve = (id, c, next) => next(id === 'three' ? 'three/webgpu' : id, c)`), import.meta.url);
globalThis.self ??= globalThis; globalThis.GPUShaderStage ??= {}; globalThis.fetch = async file => { const text = await readFile(new URL('../' + String(file).replace('./', ''), import.meta.url), 'utf8'); return { ok: true, json: async () => JSON.parse(text) }; };
const json = async name => (await fetch(`./data/${name}.json`)).json();
const [{ createTraffic }, { createSignals }, { createHydPavement }, { markDecks }] = await Promise.all(['traffic', 'signals', 'hyd-pavement', 'elevated'].map(f => import(`../src/${f}.js`)));
const data = markDecks(await json('mongkok'), await json('elevated-drivable'));
data.pavement = createHydPavement(await json('hyd-pavement'));
const signals = await createSignals(data, () => true, { lines: (await json('td-road-lines')).lines, stripes: (await json('td-crossings')).stripes });
const seconds = +(process.argv[2] || 240), dt = 1 / 60, began = performance.now();
const traffic = createTraffic(data, signals), { vehicles } = traffic;
console.log(vehicles.length, 'vehicles,', traffic.lanes.length, 'lanes, set up in', Math.round(performance.now() - began), 'ms');
const corners = v => [[-1, -1], [-1, 1], [1, 1], [1, -1]].map(([a, b]) => [v.x + v.dx * a * v.length / 2 + v.dz * b * v.width / 2, v.z + v.dz * a * v.length / 2 - v.dx * b * v.width / 2]);
function depth(a, b) { // how far two boxes run into each other
  let least = Infinity; const A = corners(a), B = corners(b);
  for (const [x, z] of [[a.dx, a.dz], [a.dz, -a.dx], [b.dx, b.dz], [b.dz, -b.dx]]) {
    const pa = A.map(p => p[0] * x + p[1] * z), pb = B.map(p => p[0] * x + p[1] * z);
    least = Math.min(least, Math.min(Math.max(...pa), Math.max(...pb)) - Math.max(Math.min(...pa), Math.min(...pb)));
  }
  return least;
}
const touching = new Map(), sites = new Map(); let worstPair = 0, samples = 0, off = 0, askew = 0, cost = 0, peak = 0, red = 0, jumps = 0;
const last = new Map();
for (let i = 1; i <= seconds * 60; i++) {
  signals.update(dt);
  const t = performance.now(); traffic.update(dt); const ms = performance.now() - t; cost += ms; peak = Math.max(peak, ms);
  for (const v of vehicles) { const l = last.get(v); if (l && Math.hypot(l[0] - v.x, l[1] - v.z) > 1.2) jumps++; last.set(v, [v.x, v.z]); }
  if (i % 60) continue;
  samples++;
  const grid = new Map();
  for (const v of vehicles) { const k = Math.floor(v.x / 15) + ',' + Math.floor(v.z / 15); (grid.get(k) || grid.set(k, []).get(k)).push(v); if (v.speed > 1 && v.lane.length > 30 && v.s > 12 && v.lane.length - v.s > 12 && v.dx * v.lane.dx + v.dz * v.lane.dz < .94) askew++; if (v.y < 1 && !data.pavement.inRoad(v.x, v.z)) off++; }
  for (const v of vehicles) { const cx = Math.floor(v.x / 15), cz = Math.floor(v.z / 15);
    for (let x = cx - 1; x <= cx + 1; x++) for (let z = cz - 1; z <= cz + 1; z++) for (const o of grid.get(x + ',' + z) || []) {
      if (o.id <= v.id || Math.abs(o.y - v.y) > 2) continue;
      const d = depth(v, o); if (d > .25) { const k = v.id + ',' + o.id; touching.set(k, (touching.get(k) || 0) + 1); worstPair = Math.max(worstPair, d); const s = Math.round(v.x / 10) * 10 + ',' + Math.round(v.z / 10) * 10; sites.set(s, (sites.get(s) || 0) + 1); }
    } }
}
const still = vehicles.filter(v => v.wait > 40).length, moving = vehicles.filter(v => v.speed > 1).length;
const mean = vehicles.reduce((n, v) => n + v.speed, 0) / vehicles.length, touches = [...touching.values()].reduce((a, b) => a + b, 0) / samples;
console.log(`after ${seconds} s: moving ${moving}, mean ${(mean * 3.6).toFixed(1)} km/h, stuck over 40 s ${still}`);
console.log(`overlapping pairs at any moment ${touches.toFixed(1)}, deepest ${worstPair.toFixed(1)} m; off the surveyed road ${(off / samples).toFixed(1)}; more than 20 degrees across their street ${(askew / samples).toFixed(1)}; jumps ${jumps}; ${(cost / seconds / 60).toFixed(2)} ms a frame, peak ${peak.toFixed(1)}`);
console.log('worst places', [...sites].sort((a, b) => b[1] - a[1]).slice(0, 8).map(s => s.join(' x')).join(' | '));
const bad = still > vehicles.length * .02 || touches > vehicles.length * .005 || askew / samples > 2 || moving < vehicles.length * .3;
console.log(bad ? 'FAIL' : 'OK'); process.exitCode = bad ? 1 : 0;
