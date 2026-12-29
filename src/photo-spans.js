// Footbridges in the survey photo model are solid down to the road. Their walls over a road are listed in
// data/photo-spans.json (tools/build-photo-spans.mjs): each is cut along a level underside, keeping the photo above it.
// Any other face the road mask drops keeps what is above HEADROOM, so no ragged triangle is left in a wall or a ramp.
import * as THREE from 'three';
import { undersideTone } from './underside.js';

export const UNDERSIDE = 'photo-span-underside';
// As the deck undersides in src/realcity.js, so both share one shader. One for each cell, so the renderer lets go of it
// with the cell; made afresh because clone() drops the colour of a node material.
function undersideMaterial() {
  const material = new THREE.MeshStandardNodeMaterial({ color: new THREE.Color(.42, .42, .43), roughness: .95 });
  material.name = UNDERSIDE; material.colorNode = undersideTone();
  return material;
}
const HEADROOM = 5.1; // metres, as in tools/build-photo-spans.mjs

// Keeps the part of a polygon where distance(point) >= 0. Points carry their weights in the source triangle.
function clip(polygon, distance) {
  const out = [];
  polygon.forEach((a, i) => {
    const b = polygon[(i + 1) % polygon.length], da = distance(a), db = distance(b);
    if (da >= 0) out.push(a);
    if (da >= 0 !== db >= 0) { const t = da / (da - db); out.push(a.map((value, k) => value + (b[k] - value) * t)); }
  });
  return out;
}

// Signed distance to the vertical plane through two corners, positive on the side away from `inside`.
function beyond(a, b, inside) {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, nx = (b[1] - a[1]) / length, nz = -(b[0] - a[0]) / length;
  const sign = (inside[0] - a[0]) * nx + (inside[1] - a[1]) * nz > 0 ? -1 : 1;
  return p => sign * ((p[0] - a[0]) * nx + (p[2] - a[1]) * nz);
}

// Returns the faces to take out of the cell (primitive ordinal -> faces) and the meshes to put in their place.
export function cutSpans(object, spans, drawMasks) {
  const wanted = new Map(), faces = new Map(), meshes = [], v = new THREE.Vector3(), under = [];
  for (const { y, floor, solid, faces: list } of spans) {
    const start = beyond(floor[0], floor[3], floor[1]), end = beyond(floor[1], floor[2], floor[0]);
    // Above the underside, or below it past an end where the solid block carries on.
    const keep = [p => [clip(p, q => q[1] - y)], p => { const low = clip(p, q => y - q[1]); return [solid[0] ? clip(low, start) : [], solid[1] ? clip(low, end) : []]; }];
    for (const [ordinal, ids] of list) for (const id of ids) {
      if (!wanted.has(ordinal)) { wanted.set(ordinal, new Map()); faces.set(ordinal, new Set()); }
      wanted.get(ordinal).set(id, keep); faces.get(ordinal).add(id);
    }
    const at = (i, height) => [floor[i][0], height, floor[i][1]], quad = (a, b, c, d) => under.push(...a, ...b, ...c, ...a, ...c, ...d);
    quad(at(0, y), at(1, y), at(2, y), at(3, y));
    if (solid[0]) quad(at(0, 0), at(0, y), at(3, y), at(3, 0));
    if (solid[1]) quad(at(1, 0), at(1, y), at(2, y), at(2, 0));
  }
  const above = [p => [clip(p, q => q[1] - HEADROOM)]];
  for (const [ordinal, ids] of drawMasks) {
    if (!wanted.has(ordinal)) { wanted.set(ordinal, new Map()); faces.set(ordinal, new Set()); }
    for (const id of ids) if (!wanted.get(ordinal).has(id)) wanted.get(ordinal).set(id, above);
  }
  object.updateMatrixWorld(true);
  let primitive = 0;
  object.traverse(mesh => {
    if (!mesh.isMesh) return;
    const cuts = wanted.get(primitive++);
    if (!cuts) return;
    const { index, attributes } = mesh.geometry, { position } = attributes, points = [];
    for (const [face, keep] of cuts) {
      const ids = [0, 1, 2].map(k => index ? index.getX(face * 3 + k) : face * 3 + k);
      const corners = ids.map((id, k) => [...v.fromBufferAttribute(position, id).applyMatrix4(mesh.matrixWorld).toArray(), +(k === 0), +(k === 1), +(k === 2)]);
      for (const polygon of keep.flatMap(part => part(corners))) for (let i = 2; i < polygon.length; i++) {
        for (const p of [polygon[0], polygon[i - 1], polygon[i]]) points.push([ids, p.slice(3)]);
      }
    }
    if (!points.length) return;
    const geometry = new THREE.BufferGeometry();
    for (const name in attributes) geometry.setAttribute(name, mixed(attributes[name], points));
    geometry.setIndex([...points.keys()]);
    const piece = new THREE.Mesh(geometry, mesh.material);
    piece.applyMatrix4(mesh.matrixWorld); meshes.push(piece);
  });
  if (!under.length) return { faces, meshes };
  const geometry = new THREE.BufferGeometry(), corner = i => under.slice(i * 3, i * 3 + 3), both = [];
  for (let i = 0; i < under.length / 3; i += 3) both.push(...corner(i), ...corner(i + 1), ...corner(i + 2), ...corner(i), ...corner(i + 2), ...corner(i + 1)); // seen from either side
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(both, 3));
  geometry.computeVertexNormals();
  meshes.push(new THREE.Mesh(geometry, undersideMaterial()));
  return { faces, meshes };
}

// The same vertex layout as the wall it was cut from. Any other layout makes the renderer compile the wall shader a
// second time, a 50 ms stall when the first bridge comes into view.
function mixed(source, points) {
  const { itemSize, normalized } = source, stride = source.data?.stride ?? itemSize, array = new source.array.constructor(points.length * stride);
  const out = source.data ? new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(array, stride), itemSize, source.offset, normalized) : new THREE.BufferAttribute(array, itemSize, normalized);
  points.forEach(([ids, weights], i) => {
    for (let k = 0; k < itemSize; k++) out.setComponent(i, k, ids.reduce((sum, id, n) => sum + source.getComponent(id, k) * weights[n], 0));
  });
  return out;
}
