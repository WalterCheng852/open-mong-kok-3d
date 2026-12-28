// HyD's surveyed ground pavement (data/hyd-pavement.json): carriageway and footway outlines cut into 100 m cells,
// plus the kerb lines where carriageway meets footway. Drawing uses the outlines; placement asks inRoad().
import * as THREE from 'three';

const CELL = 100;
const toPoints = ring => Array.from({ length: ring.length / 2 }, (_, i) => new THREE.Vector2(ring[i * 2], ring[i * 2 + 1]));

function insideRing(ring, x, z) {
  let inside = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const xi = ring[i], zi = ring[i + 1], xj = ring[j], zj = ring[j + 1];
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

function index(polygons) {
  const grid = new Map();
  for (const rings of polygons) {
    const outer = rings[0];
    let x0 = Infinity, z0 = Infinity;
    for (let i = 0; i < outer.length; i += 2) { x0 = Math.min(x0, outer[i]); z0 = Math.min(z0, outer[i + 1]); }
    // Pieces were cut on the same 100 m grid, so the corner nearest the origin names the cell (nudged inside).
    const key = Math.floor((x0 + .01) / CELL) + ',' + Math.floor((z0 + .01) / CELL);
    (grid.get(key) || grid.set(key, []).get(key)).push(rings);
  }
  return (x, z) => {
    for (const rings of grid.get(Math.floor(x / CELL) + ',' + Math.floor(z / CELL)) || [])
      if (insideRing(rings[0], x, z) && !rings.slice(1).some(hole => insideRing(hole, x, z))) return true;
    return false;
  };
}

// Islands are not cut to the cells, so each is listed under every cell its box touches.
function islandIndex(polygons) {
  const grid = new Map();
  for (const rings of polygons) {
    const xs = rings[0].filter((_, i) => i % 2 === 0), zs = rings[0].filter((_, i) => i % 2);
    for (let gx = Math.floor(Math.min(...xs) / CELL); gx <= Math.floor(Math.max(...xs) / CELL); gx++)
      for (let gz = Math.floor(Math.min(...zs) / CELL); gz <= Math.floor(Math.max(...zs) / CELL); gz++) {
        const key = gx + ',' + gz;
        (grid.get(key) || grid.set(key, []).get(key)).push(rings);
      }
  }
  return (x, z) => (grid.get(Math.floor(x / CELL) + ',' + Math.floor(z / CELL)) || [])
    .some(rings => insideRing(rings[0], x, z) && !rings.slice(1).some(hole => insideRing(hole, x, z)));
}

// Calls fn(a, b, c) for each triangle, wound like the road ribbons (negative x/z cross) so it faces up.
export function triangulate(polygons, fn) {
  for (const rings of polygons) {
    const outer = toPoints(rings[0]), holes = rings.slice(1).map(toPoints);
    const all = [outer, ...holes].flat();
    for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(outer, holes)) {
      const A = all[a], B = all[b], C = all[c];
      if ((B.x - A.x) * (C.y - A.y) - (B.y - A.y) * (C.x - A.x) > 0) fn(A, C, B); else fn(A, B, C);
    }
  }
}

export function createHydPavement(json) {
  if (!json?.road?.length) return null;
  // bed / hedge: unpaved islands between carriageways (surveyed outline) and the part of each wide enough to plant.
  return { road: json.road, foot: json.foot || [], kerb: json.kerb || [], bed: json.bed || [], hedge: json.hedge || [], inRoad: index(json.road), inFoot: index(json.foot || []),
    inBed: islandIndex(json.bed || []) };
}
