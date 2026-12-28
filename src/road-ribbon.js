// Rendered road edges also define clearance for fixtures at ground level.
export function ribbonPoint(road, i) {
  const p = road.p[i], a = road.p[Math.max(i - 1, 0)], b = road.p[Math.min(i + 1, road.p.length - 1)];
  const dx = b[0] - a[0], dz = b[1] - a[1], length = Math.hypot(dx, dz) || 1, half = road.w / 2;
  const lx = dz / length * half, lz = -dx / length * half;
  return [p[0] + lx, p[1] + lz, p[0] - lx, p[1] - lz];
}

const RADIUS = .24;
const cross = (a, b, x, z) => (b[0] - a[0]) * (z - a[1]) - (b[1] - a[1]) * (x - a[0]);
function inTriangle(a, b, c, x, z) {
  if (Math.abs(cross(a, b, c[0], c[1])) < 1e-7) return false;
  const u = cross(a, b, x, z), v = cross(b, c, x, z), w = cross(c, a, x, z);
  return (u >= 0 && v >= 0 && w >= 0) || (u <= 0 && v <= 0 && w <= 0);
}

export function inRoadRibbon(road, x, z) {
  let [ax, az, bx, bz] = ribbonPoint(road, 0);
  for (let i = 1; i < road.p.length; i++) {
    const [cx, cz, dx, dz] = ribbonPoint(road, i);
    const a = [ax, az], b = [bx, bz], c = [cx, cz], d = [dx, dz];
    if (inRibbonQuad(a, b, c, d, x, z)) return true;
    [ax, az, bx, bz] = [cx, cz, dx, dz];
  }
  return false;
}

function inRibbonQuad(a, b, c, d, x, z) {
  return inTriangle(a, b, c, x, z) || inTriangle(b, d, c, x, z);
}

function closeTo(a, b, x, z) {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz || 1)));
  return (x - a[0] - t * dx) ** 2 + (z - a[1] - t * dz) ** 2 < RADIUS ** 2;
}

// In plan view an overpass can occupy the same spot as a safe ground fixture.
// Compare against the height of the actual rendered triangles at that spot.
export function createBridgeFixtureClearance(roads, grid) {
  const triangles = [];
  for (const road of roads) {
    let [ax, az, bx, bz] = ribbonPoint(road, 0);
    for (let i = 1; i < road.p.length; i++) {
      const [cx, cz, dx, dz] = ribbonPoint(road, i);
      const y0 = road.y[i - 1] + .03, y1 = road.y[i] + .03;
      const a = [ax, az, y0], b = [bx, bz, y0], c = [cx, cz, y1], d = [dx, dz, y1];
      for (const points of [[a, b, c], [b, d, c]]) {
        const xs = points.map(p => p[0]), zs = points.map(p => p[1]);
        triangles.push({ points, minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) });
      }
      [ax, az, bx, bz] = [cx, cz, dx, dz];
    }
  }
  const index = grid(triangles, triangle => triangle);
  return (x, z, bottom, top, radius = RADIUS) =>
    !index.range(x - radius, z - radius, x + radius, z + radius)
      .some(i => overlapsFixture(triangles[i].points, x, z, bottom, top, radius));
}

function overlapsFixture([a, b, c], x, z, bottom, top, radius) {
  const reaches = y => y <= top && y + 3.5 >= bottom;
  const area = cross(a, b, c[0], c[1]);
  if (Math.abs(area) < 1e-7) return false;
  if (inTriangle(a, b, c, x, z)) {
    const u = cross(b, c, x, z) / area, v = cross(c, a, x, z) / area;
    if (reaches(u * a[2] + v * b[2] + (1 - u - v) * c[2])) return true;
  }
  return [[a, b], [b, c], [c, a]].some(([p, q]) => {
    const dx = q[0] - p[0], dz = q[1] - p[1], dy = q[2] - p[2];
    let lo = 0, hi = 1;
    // Restrict the edge to heights that would actually intersect the lane clearance.
    if (dy) {
      const t0 = (bottom - 3.5 - p[2]) / dy, t1 = (top - p[2]) / dy;
      lo = Math.max(lo, Math.min(t0, t1)); hi = Math.min(hi, Math.max(t0, t1));
    } else if (!reaches(p[2])) return false;
    if (lo > hi) return false;
    const t = Math.max(lo, Math.min(hi, ((x - p[0]) * dx + (z - p[1]) * dz) / (dx * dx + dz * dz || 1)));
    return (x - p[0] - t * dx) ** 2 + (z - p[1] - t * dz) ** 2 <= radius ** 2;
  });
}

export function createRoadsideClearance(data, grid, isSceneryRoad) {
  const strips = [];
  for (const road of data.roads) {
    if (road.k === 'pedestrian' || isSceneryRoad(road)) continue;
    let previous = ribbonPoint(road, 0);
    for (let i = 1; i < road.p.length; i++) {
      const next = ribbonPoint(road, i);
      const [ax, az, bx, bz] = previous, [cx, cz, dx, dz] = next;
      strips.push({ a: [ax, az], b: [bx, bz], c: [cx, cz], d: [dx, dz],
        minX: Math.min(ax, bx, cx, dx), maxX: Math.max(ax, bx, cx, dx),
        minZ: Math.min(az, bz, cz, dz), maxZ: Math.max(az, bz, cz, dz) });
      previous = next;
    }
  }
  const index = grid(strips, s => s);
  return (x, z) => !index.range(x - RADIUS, z - RADIUS, x + RADIUS, z + RADIUS).some(id => {
    const { a, b, c, d } = strips[id];
    return inRibbonQuad(a, b, c, d, x, z) ||
      closeTo(a, b, x, z) || closeTo(b, d, x, z) || closeTo(d, c, x, z) || closeTo(c, a, x, z);
  });
}

// Slide along the same kerb before moving farther away from the approach. A missing visual
// fixture is preferable to placing one in a lane or too far from its stop line.
const offsets = [0, -1, 1, -2, 2, -3.5, 3.5, -5, 5, -7, 7];
export function roadsideSite(x, z, outX, outZ, clear, extended = false) {
  const longitudinal = extended ? [...offsets, -9, 9, -11, 11] : offsets;
  const outwardSteps = extended ? [0, .65, 1.4, 2.3, 3.4, 4.5, 5.5] : [0, .65, 1.4, 2.3, 3.4];
  for (const outward of outwardSteps) for (const along of longitudinal) {
    const px = x + outX * outward - outZ * along, pz = z + outZ * outward + outX * along;
    if (clear(px, pz)) return [px, pz];
  }
  return null;
}
