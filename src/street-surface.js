// A signed distance to the visible ground-road ribbons, used only to shade the existing ground plane.
export const VERGE_METRES = 6.25;
export const INSIDE_METRES = 2;
const DISTANCE_RANGE = VERGE_METRES + INSIDE_METRES;
const TEXEL_METRES = 1.2;
const MAX_SIZE = 4096;

function side(ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az;
  return { ax, az, dx, dz, inverseLength2: 1 / (dx * dx + dz * dz || 1) };
}

const cross = (s, x, z) => s.dx * (z - s.az) - s.dz * (x - s.ax);
const inside = (a, b, c) => Math.min(a, b, c) >= 0 || Math.max(a, b, c) <= 0;
function distance2(s, x, z) {
  const rx = x - s.ax, rz = z - s.az;
  const t = Math.max(0, Math.min(1, (rx * s.dx + rz * s.dz) * s.inverseLength2));
  return (rx - s.dx * t) ** 2 + (rz - s.dz * t) ** 2;
}

export function buildStreetSurfaceField(positions, ribbons) {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const a of ribbons) for (let k = a; k < a + 12; k += 3) {
    x0 = Math.min(x0, positions[k]); x1 = Math.max(x1, positions[k]);
    z0 = Math.min(z0, positions[k + 2]); z1 = Math.max(z1, positions[k + 2]);
  }
  if (!ribbons.length) return { pixels: new Uint8Array([255]), x0: 0, z0: 0, width: 1, height: 1, metres: TEXEL_METRES };
  const padding = VERGE_METRES + TEXEL_METRES;
  x0 -= padding; z0 -= padding; x1 += padding; z1 += padding;
  const metres = Math.max(TEXEL_METRES, (x1 - x0) / MAX_SIZE, (z1 - z0) / MAX_SIZE);
  const width = Math.min(MAX_SIZE, Math.ceil((x1 - x0) / metres));
  const height = Math.min(MAX_SIZE, Math.ceil((z1 - z0) / metres));
  const pixels = new Uint8Array(width * height).fill(255);

  for (const start of ribbons) {
    // The two mesh triangles share B–D. Keep that diagonal out of the kerb distance.
    const ax = positions[start], az = positions[start + 2];
    const bx = positions[start + 3], bz = positions[start + 5];
    const dx = positions[start + 6], dz = positions[start + 8];
    const cx = positions[start + 9], cz = positions[start + 11];
    const ab = side(ax, az, bx, bz), bc = side(bx, bz, cx, cz);
    const cd = side(cx, cz, dx, dz), da = side(dx, dz, ax, az), bd = side(bx, bz, dx, dz);
    const first = Math.abs(cross(ab, dx, dz)) > 1e-6, second = Math.abs(cross(bc, dx, dz)) > 1e-6;
    if (!first && !second) continue;
    const left = Math.max(0, Math.floor((Math.min(ax, bx, cx, dx) - padding - x0) / metres));
    const right = Math.min(width - 1, Math.floor((Math.max(ax, bx, cx, dx) + padding - x0) / metres));
    const top = Math.max(0, Math.floor((Math.min(az, bz, cz, dz) - padding - z0) / metres));
    const bottom = Math.min(height - 1, Math.floor((Math.max(az, bz, cz, dz) + padding - z0) / metres));
    for (let row = top; row <= bottom; row++) {
      const z = z0 + (row + .5) * metres, stride = row * width;
      for (let col = left; col <= right; col++) {
        const idx = stride + col;
        if (pixels[idx] === 0) continue;
        const x = x0 + (col + .5) * metres, diagonal = cross(bd, x, z);
        const covered = (first && inside(cross(ab, x, z), diagonal, cross(da, x, z))) ||
          (second && inside(cross(bc, x, z), cross(cd, x, z), -diagonal));
        const d = Math.sqrt(Math.min(distance2(ab, x, z), distance2(bc, x, z), distance2(cd, x, z), distance2(da, x, z)));
        const encoded = Math.round(((covered ? -d : d) + INSIDE_METRES) * 255 / DISTANCE_RANGE);
        // The union prevents a kerb line inside overlapping road ribbons at intersections.
        if (encoded < pixels[idx]) pixels[idx] = Math.max(0, encoded);
      }
    }
  }
  return { pixels, x0, z0, width, height, metres };
}
