// Keep surveyed alignments; defer road/structure conflicts instead of moving walls or guessing closures.
const CELL = 80;
function interval(lo, hi, origin, delta) {
  if (Math.abs(delta) < 1e-10) return origin >= lo && origin <= hi ? [0, 1] : null;
  const a = (lo - origin) / delta, b = (hi - origin) / delta;
  const start = Math.max(0, Math.min(a, b)), end = Math.min(1, Math.max(a, b));
  return start <= end ? [start, end] : null;
}
function overlap(a, b) {
  if (!a || !b) return null;
  const lo = Math.max(a[0], b[0]), hi = Math.min(a[1], b[1]);
  return lo <= hi ? [lo, hi] : null;
}
// Parameter intervals where source AB lies inside a road segment's full capsule, including end caps.
export function capsuleIntervals(a, b, c, d, radius) {
  const dx = b[0] - a[0], dz = b[1] - a[1], sx = d[0] - c[0], sz = d[1] - c[1];
  const length = Math.hypot(sx, sz), out = [];
  if (length > 1e-8) {
    const ux = sx / length, uz = sz / length;
    const rect = overlap(interval(0, length, (a[0] - c[0]) * ux + (a[1] - c[1]) * uz, dx * ux + dz * uz),
      interval(-radius, radius, -(a[0] - c[0]) * uz + (a[1] - c[1]) * ux, -dx * uz + dz * ux));
    if (rect) out.push(rect);
  }
  const aa = dx * dx + dz * dz;
  if (aa > 1e-12) for (const p of [c, d]) {
    const px = a[0] - p[0], pz = a[1] - p[1], bb = 2 * (px * dx + pz * dz), cc = px * px + pz * pz - radius * radius;
    const disc = bb * bb - 4 * aa * cc;
    if (disc < 0) continue;
    const lo = Math.max(0, (-bb - Math.sqrt(disc)) / (2 * aa)), hi = Math.min(1, (-bb + Math.sqrt(disc)) / (2 * aa));
    if (lo <= hi) out.push([lo, hi]);
  }
  return out;
}
// margin: clearance beyond the mapped road edge; visual-only railings may stand nearer than collidable walls.
export function buildBarrierLayout(city, sources, margin = .4) {
  const gaps = city.crossingGaps || null;
  const grid = new Map(), segments = [];
  const keys = (a, b, pad, fn) => {
    for (let x = Math.floor((Math.min(a[0], b[0]) - pad) / CELL); x <= Math.floor((Math.max(a[0], b[0]) + pad) / CELL); x++)
      for (let z = Math.floor((Math.min(a[1], b[1]) - pad) / CELL); z <= Math.floor((Math.max(a[1], b[1]) + pad) / CELL); z++) fn(x + ',' + z);
  };
  for (const road of city.roads) {
    if (road.k === 'pedestrian') continue;
    const elevated = !!road.y && Math.max(...road.y) >= 2.5;
    for (let i = 1; i < road.p.length; i++) {
      const seg = { a: road.p[i - 1], b: road.p[i], radius: road.w / 2 + (elevated ? 1 : margin), elevated };
      const id = segments.push(seg) - 1;
      keys(seg.a, seg.b, seg.radius, key => { if (!grid.has(key)) grid.set(key, []); grid.get(key).push(id); });
    }
  }
  const [s, w, n, e] = city.bbox, { lat, lon } = city.origin, scale = Math.cos(lat * Math.PI / 180) * 111320;
  const xs = [(w - lon) * scale, (e - lon) * scale], zs = [-(n - lat) * 110540, -(s - lat) * 110540];
  const output = [], metrics = { sourceRecords: sources.length, sourceMetres: 0, keptMetres: 0, deferredMetres: 0, segments: 0, bySource: [] };
  for (const wall of sources) {
    let sourceLength = 0, kept = 0;
    for (const line of wall.lines) for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i], dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz);
      if (len < .01) continue;
      const bounds = overlap(interval(xs[0], xs[1], a[0], dx), interval(zs[0], zs[1], a[1], dz));
      if (!bounds) continue;
      sourceLength += len * (bounds[1] - bounds[0]);
      const ids = new Set(); keys(a, b, 0, key => { for (const id of grid.get(key) || []) ids.add(id); });
      const cuts = [];
      for (const id of ids) { const seg = segments[id]; cuts.push(...capsuleIntervals(a, b, seg.a, seg.b, seg.radius)); }
      cuts.sort((a, b) => a[0] - b[0]);
      let cursor = bounds[0];
      const add = (start, end) => {
        if ((end - start) * len < .3) return;
        const pa = [a[0] + dx * start, a[1] + dz * start], pb = [a[0] + dx * end, a[1] + dz * end];
        const pieces = gaps ? gaps.cut(pa, pb) : [[pa, pb]];
        for (const [qa, qb] of pieces) {
          const qdx = qb[0] - qa[0], qdz = qb[1] - qa[1], qlen = Math.hypot(qdx, qdz);
          if (qlen < .3) continue;
          // Spatial batches and nearby collision share exactly the same endpoints.
          const count = Math.ceil(qlen / 40);
          for (let k = 0; k < count; k++) {
            const t0 = k / count, t1 = (k + 1) / count;
            output.push({ id: wall.id, kind: wall.kind || 'planter', a: [qa[0] + qdx * t0, qa[1] + qdz * t0], b: [qa[0] + qdx * t1, qa[1] + qdz * t1] });
          }
          kept += qlen;
        }
      };
      for (const cut of cuts) { const lo = Math.max(bounds[0], cut[0]), hi = Math.min(bounds[1], cut[1]); if (hi <= cursor) continue; if (lo > cursor) add(cursor, lo); cursor = Math.max(cursor, hi); }
      if (cursor < bounds[1]) add(cursor, bounds[1]);
    }
    metrics.sourceMetres += sourceLength; metrics.keptMetres += kept;
    metrics.bySource.push({ id: wall.id, keptMetres: +kept.toFixed(2), deferredMetres: +(sourceLength - kept).toFixed(2) });
  }
  metrics.deferredMetres = metrics.sourceMetres - metrics.keptMetres; metrics.segments = output.length;
  return { segments: output, metrics };
}
