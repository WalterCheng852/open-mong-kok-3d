// Oriented openings kept clear across painted pedestrian crossings (data/td-crossings.json).
// Pure module (no THREE, no fetch) so Node checks and layout builders share the exact same geometry.
const END_PAD = 2.5;
const SIDE_PAD = 0.3;
const JOIN_COS = Math.cos(15 * Math.PI / 180);
const JOIN_OVERLAP = 0.5;
const JOIN_GAP = 8;
const MIN_PIECE = 0.4;
const CELL = 40;

function ringPoints(ring) {
  const pts = [];
  for (let i = 0; i < ring.length; i += 2) pts.push([ring[i], ring[i + 1]]);
  return pts;
}

// Find a bar's long (traffic) direction and short (walking) direction.
// Using the short edge instead of centre PCA handles both skewed parallelogram bars (where the
// short edge tracks the walking line) and staggered/tapered kerbs (where bar centres drift sideways).
// Ignoring edges nearly parallel to the longest edge avoids split intermediate vertices on 5-6 vertex rings.
function barAxes(pts) {
  let lx = 1, lz = 0, maxL = -1;
  const edges = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz);
    edges.push([dx, dz, l]);
    if (l > maxL) { maxL = l; lx = dx / (l || 1); lz = dz / (l || 1); }
  }
  let sx = 0, sz = 0, rx = 0, rz = 0;
  for (const [dx, dz, l] of edges) {
    if (l < 0.05) continue;
    const ux = dx / l, uz = dz / l;
    if (Math.abs(ux * lx + uz * lz) > 0.96) continue;
    let ex = ux, ez = uz;
    if (!rx && !rz) { rx = ex; rz = ez; }
    else if (ex * rx + ez * rz < 0) { ex = -ex; ez = -ez; }
    sx += ex * l; sz += ez * l;
  }
  if (Math.hypot(sx, sz) < 1e-4) { sx = -lz; sz = lx; }
  const sl = Math.hypot(sx, sz) || 1;
  return { maxL, sx: sx / sl, sz: sz / sl };
}

function makeRect(id, list) {
  const allPts = [], axes = [];
  let best = null;
  for (const [, , ring] of list) {
    const pts = ringPoints(ring);
    if (pts.length < 3) continue;
    allPts.push(...pts);
    const axis = barAxes(pts);
    axes.push(axis);
    if (!best || axis.maxL > best.maxL) best = axis;
  }
  if (!best) return null;
  // Align to the longest bar so mixed-orientation crossing IDs do not average into a diagonal.
  let sumX = 0, sumZ = 0;
  for (const a of axes) {
    const dot = a.sx * best.sx + a.sz * best.sz;
    if (Math.abs(dot) < 0.7) continue;
    const sign = dot < 0 ? -1 : 1;
    sumX += a.sx * sign; sumZ += a.sz * sign;
  }
  const len = Math.hypot(sumX, sumZ) || 1;
  const ux = sumX / len, uz = sumZ / len, vx = -uz, vz = ux;
  let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  for (const [x, z] of allPts) {
    const u = x * ux + z * uz, v = x * vx + z * vz;
    if (u < uMin) uMin = u; if (u > uMax) uMax = u;
    if (v < vMin) vMin = v; if (v > vMax) vMax = v;
  }
  uMin -= END_PAD; uMax += END_PAD;
  vMin -= SIDE_PAD; vMax += SIDE_PAD;
  const cu = (uMin + uMax) / 2, cv = (vMin + vMax) / 2;
  return {
    cx: cu * ux + cv * vx,
    cz: cu * uz + cv * vz,
    ux, uz, vx, vz,
    halfU: (uMax - uMin) / 2,
    halfV: (vMax - vMin) / 2,
    ids: [id],
  };
}

function canJoin(a, b) {
  if (Math.abs(a.ux * b.ux + a.uz * b.uz) < JOIN_COS) return false;
  const du = (b.cx - a.cx) * a.ux + (b.cz - a.cz) * a.uz;
  const dv = (b.cx - a.cx) * a.vx + (b.cz - a.cz) * a.vz;
  const bU = Math.abs(b.ux * a.ux + b.uz * a.uz) * b.halfU + Math.abs(b.vx * a.ux + b.vz * a.uz) * b.halfV;
  const bV = Math.abs(b.ux * a.vx + b.uz * a.vz) * b.halfU + Math.abs(b.vx * a.vx + b.vz * a.vz) * b.halfV;
  const gap = Math.max(-a.halfU, du - bU) - Math.min(a.halfU, du + bU);
  if (gap >= JOIN_GAP) return false;
  const overlapV = Math.min(a.halfV, dv + bV) - Math.max(-a.halfV, dv - bV);
  return overlapV >= JOIN_OVERLAP * Math.min(a.halfV, b.halfV) * 2;
}

function joinInto(a, b) {
  const { ux, uz, vx, vz } = a;
  let uMin = a.cx * ux + a.cz * uz - a.halfU, uMax = uMin + a.halfU * 2;
  let vMin = a.cx * vx + a.cz * vz - a.halfV, vMax = vMin + a.halfV * 2;
  for (const su of [-1, 1]) for (const sv of [-1, 1]) {
    const px = b.cx + b.ux * b.halfU * su + b.vx * b.halfV * sv;
    const pz = b.cz + b.uz * b.halfU * su + b.vz * b.halfV * sv;
    const u = px * ux + pz * uz, v = px * vx + pz * vz;
    if (u < uMin) uMin = u; if (u > uMax) uMax = u;
    if (v < vMin) vMin = v; if (v > vMax) vMax = v;
  }
  const cu = (uMin + uMax) / 2, cv = (vMin + vMax) / 2;
  a.cx = cu * ux + cv * vx; a.cz = cu * uz + cv * vz;
  a.halfU = (uMax - uMin) / 2; a.halfV = (vMax - vMin) / 2;
  a.ids.push(...b.ids);
}

function slab(lo, hi, origin, delta) {
  if (Math.abs(delta) < 1e-10) return origin >= lo && origin <= hi ? [0, 1] : null;
  const t0 = (lo - origin) / delta, t1 = (hi - origin) / delta;
  const start = Math.max(0, Math.min(t0, t1)), end = Math.min(1, Math.max(t0, t1));
  return start <= end ? [start, end] : null;
}

function clipRect(a, b, r) {
  const ax = a[0] - r.cx, az = a[1] - r.cz;
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const uInt = slab(-r.halfU, r.halfU, ax * r.ux + az * r.uz, dx * r.ux + dz * r.uz);
  if (!uInt) return null;
  const vInt = slab(-r.halfV, r.halfV, ax * r.vx + az * r.vz, dx * r.vx + dz * r.vz);
  if (!vInt) return null;
  const lo = Math.max(uInt[0], vInt[0]), hi = Math.min(uInt[1], vInt[1]);
  return lo <= hi ? [lo, hi] : null;
}

function pointInRect(x, z, r, margin) {
  const dx = x - r.cx, dz = z - r.cz;
  return Math.abs(dx * r.ux + dz * r.uz) <= r.halfU + margin &&
    Math.abs(dx * r.vx + dz * r.vz) <= r.halfV + margin;
}

export function createCrossingGaps(stripes) {
  if (!stripes?.length) {
    return {
      rects: [],
      inside: () => false,
      cut: (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]) < MIN_PIECE ? [] : [[a, b]],
    };
  }
  const byId = new Map();
  for (const stripe of stripes) {
    const id = stripe[0];
    if (!byId.has(id)) byId.set(id, []);
    byId.get(id).push(stripe);
  }
  const rects = [];
  for (const [id, list] of byId) {
    const rect = makeRect(id, list);
    if (rect) rects.push(rect);
  }
  // Keep larger crossings first so their orientation anchors any joined pair deterministically.
  rects.sort((a, b) => b.halfU * b.halfV - a.halfU * a.halfV);
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        if (!canJoin(rects[i], rects[j])) continue;
        joinInto(rects[i], rects[j]);
        rects.splice(j, 1);
        changed = true;
        j--;
      }
    }
  }
  const grid = new Map();
  const bounds = rects.map((r, id) => {
    const extX = Math.abs(r.ux) * r.halfU + Math.abs(r.vx) * r.halfV;
    const extZ = Math.abs(r.uz) * r.halfU + Math.abs(r.vz) * r.halfV;
    const minX = r.cx - extX, maxX = r.cx + extX;
    const minZ = r.cz - extZ, maxZ = r.cz + extZ;
    for (let gx = Math.floor(minX / CELL); gx <= Math.floor(maxX / CELL); gx++) {
      for (let gz = Math.floor(minZ / CELL); gz <= Math.floor(maxZ / CELL); gz++) {
        const key = `${gx},${gz}`;
        if (!grid.has(key)) grid.set(key, []);
        grid.get(key).push(id);
      }
    }
    return [minX, maxX, minZ, maxZ];
  });

  function inside(x, z, margin = 0) {
    const pad = Math.max(0, margin);
    for (let gx = Math.floor((x - pad) / CELL); gx <= Math.floor((x + pad) / CELL); gx++) {
      for (let gz = Math.floor((z - pad) / CELL); gz <= Math.floor((z + pad) / CELL); gz++) {
        const list = grid.get(`${gx},${gz}`);
        if (!list) continue;
        for (const id of list) {
          const [minX, maxX, minZ, maxZ] = bounds[id];
          if (x < minX - pad || x > maxX + pad || z < minZ - pad || z > maxZ + pad) continue;
          if (pointInRect(x, z, rects[id], margin)) return true;
        }
      }
    }
    return false;
  }

  function cut(a, b) {
    const dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz);
    if (len < MIN_PIECE) return [];
    const minX = Math.min(a[0], b[0]), maxX = Math.max(a[0], b[0]);
    const minZ = Math.min(a[1], b[1]), maxZ = Math.max(a[1], b[1]);
    const seen = new Set(), cuts = [];
    for (let gx = Math.floor(minX / CELL); gx <= Math.floor(maxX / CELL); gx++) {
      for (let gz = Math.floor(minZ / CELL); gz <= Math.floor(maxZ / CELL); gz++) {
        const list = grid.get(`${gx},${gz}`);
        if (!list) continue;
        for (const id of list) {
          if (seen.has(id)) continue;
          seen.add(id);
          const [rx0, rx1, rz0, rz1] = bounds[id];
          if (maxX < rx0 || minX > rx1 || maxZ < rz0 || minZ > rz1) continue;
          const hit = clipRect(a, b, rects[id]);
          if (hit) cuts.push(hit);
        }
      }
    }
    if (!cuts.length) return [[a, b]];
    cuts.sort((p, q) => p[0] - q[0]);
    const out = [];
    let cursor = 0;
    const emit = (t0, t1) => {
      if ((t1 - t0) * len < MIN_PIECE) return;
      out.push([[a[0] + dx * t0, a[1] + dz * t0], [a[0] + dx * t1, a[1] + dz * t1]]);
    };
    for (const [lo, hi] of cuts) {
      if (hi <= cursor) continue;
      if (lo > cursor) emit(cursor, lo);
      cursor = Math.max(cursor, hi);
    }
    if (cursor < 1) emit(cursor, 1);
    return out;
  }

  return { rects, inside, cut };
}
