// Scenery-only bridges must not cover playable ground roads; omit conflicts instead of inventing heights.
export function clearBridgeScenery(roads) {
  const cell = 80, grid = new Map();
  const scenery = r => !!r.y && Math.max(...r.y) >= 2.5;
  for (const r of roads) {
    if (scenery(r) || ['pedestrian', 'footway', 'path', 'steps', 'cycleway'].includes(r.k)) continue;
    for (let i = 1; i < r.p.length; i++) {
      const a = r.p[i - 1], b = r.p[i], margin = r.w / 2 + 1;
      const segment = { a, b, margin };
      for (let x = Math.floor((Math.min(a[0], b[0]) - margin) / cell); x <= Math.floor((Math.max(a[0], b[0]) + margin) / cell); x++) {
        for (let z = Math.floor((Math.min(a[1], b[1]) - margin) / cell); z <= Math.floor((Math.max(a[1], b[1]) + margin) / cell); z++) {
          const key = `${x},${z}`;
          if (!grid.has(key)) grid.set(key, []);
          grid.get(key).push(segment);
        }
      }
    }
  }
  const output = []; let omittedMetres = 0;
  function overlaps(x, z, radius) {
    for (let ix = Math.floor((x - radius) / cell); ix <= Math.floor((x + radius) / cell); ix++) {
      for (let iz = Math.floor((z - radius) / cell); iz <= Math.floor((z + radius) / cell); iz++) for (const s of grid.get(`${ix},${iz}`) || []) {
        const dx = s.b[0] - s.a[0], dz = s.b[1] - s.a[1];
        const t = Math.max(0, Math.min(1, ((x - s.a[0]) * dx + (z - s.a[1]) * dz) / (dx * dx + dz * dz || 1)));
        if (Math.hypot(x - s.a[0] - dx * t, z - s.a[1] - dz * t) < s.margin + radius) return true;
      }
    }
    return false;
  }
  for (const r of roads.filter(scenery)) {
    // A drivable deck passed the allow-list test (no low span over a ground road), so it is drawn whole.
    if (r.deck) { output.push(r); continue; }
    let run = null, runEdge = -1;
    for (let i = 1; i < r.p.length; i++) {
      const a = r.p[i - 1], b = r.p[i], dx = b[0] - a[0], dz = b[1] - a[1], length = Math.hypot(dx, dz);
      if (length < .001) continue;
      const count = Math.ceil(length / 2);
      for (let j = 0; j < count; j++) {
        const t0 = j / count, t1 = (j + 1) / count;
        const p0 = [a[0] + dx * t0, a[1] + dz * t0], p1 = [a[0] + dx * t1, a[1] + dz * t1];
        const y0 = r.y[i - 1] + (r.y[i] - r.y[i - 1]) * t0, y1 = r.y[i - 1] + (r.y[i] - r.y[i - 1]) * t1;
        // 3.5 m is a game camera clearance envelope, not a surveyed bridge-clearance claim.
        const blocked = Math.min(y0, y1) - 1.2 < 3.5 && overlaps((p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2, r.w / 2 + 1.5);
        if (blocked) { run = null; runEdge = -1; omittedMetres += length / count; continue; }
        if (!run) { run = { ...r, p: [p0], y: [y0] }; output.push(run); }
        if (runEdge === i) { run.p[run.p.length - 1] = p1; run.y[run.y.length - 1] = y1; }
        else { run.p.push(p1); run.y.push(y1); }
        runEdge = i;
      }
    }
  }
  return { roads: output, omittedMetres };
}
