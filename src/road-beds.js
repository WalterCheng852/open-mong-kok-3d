// Unpaved islands between carriageways. HyD surveyed their outlines (`bed` in data/hyd-pavement.json, see
// tools/import-hyd-pavement.py); the concrete top and the clipped hedge are a game look, because no source says what
// grows on each one. Their kerb stones come from the same survey through src/kerbs.js. Visual only, like the kerbs.
import * as THREE from 'three';
import { attribute, mix, mx_noise_float, positionWorld, smoothstep, vec3 } from 'three/tsl';
import { triangulate } from './hyd-pavement.js';

const CELL = 150, VISIBLE = 300;
const TOP = .13, HEDGE = .62, LEAN = .1; // metres: island surface, hedge height, how far the hedge sides lean in

export function createRoadBeds(pavement) {
  const group = new THREE.Group(), cells = new Map();
  group.name = 'road-beds';
  if (!pavement) return { group, update() {} };
  const cellOf = ring => {
    const key = Math.floor(ring[0] / CELL) + ',' + Math.floor(ring[1] / CELL);
    if (!cells.has(key)) cells.set(key, { x: ring[0], z: ring[1], position: [], normal: [], leaf: [] });
    return cells.get(key);
  };
  const push = (cell, x, y, z, nx, ny, nz, leaf) => {
    cell.position.push(x - cell.x, y, z - cell.z); cell.normal.push(nx, ny, nz); cell.leaf.push(leaf);
  };
  const cap = (cell, rings, y, leaf) => triangulate([rings], (a, b, c) => { for (const p of [a, b, c]) push(cell, p.x, y, p.y, 0, 1, 0, leaf); });
  for (const bed of pavement.bed) cap(cellOf(bed[0]), bed, TOP, 0);
  for (const rings of pavement.hedge) {
    const cell = cellOf(rings[0]);
    const crown = rings.map((ring, r) => {
      const n = ring.length / 2, out = [];
      let area = 0;
      for (let i = 0; i < n; i++) { const j = (i + 1) % n; area += ring[i * 2] * ring[j * 2 + 1] - ring[j * 2] * ring[i * 2 + 1]; }
      // (dz, -dx) points away from the leaves for a positive outer ring; holes and reversed rings flip it.
      const side = (area > 0) === (r === 0) ? 1 : -1;
      const normals = Array.from({ length: n }, (_, i) => {
        const j = (i + 1) % n, dx = ring[j * 2] - ring[i * 2], dz = ring[j * 2 + 1] - ring[i * 2 + 1], len = Math.hypot(dx, dz) || 1;
        return [dz / len * side, -dx / len * side];
      });
      for (let i = 0; i < n; i++) {
        const a = normals[(i + n - 1) % n], b = normals[i], len = Math.hypot(a[0] + b[0], a[1] + b[1]) || 1;
        out.push(ring[i * 2] - (a[0] + b[0]) / len * LEAN, ring[i * 2 + 1] - (a[1] + b[1]) / len * LEAN);
      }
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n, [nx, nz] = normals[i];
        const foot = [[ring[i * 2], ring[i * 2 + 1]], [ring[j * 2], ring[j * 2 + 1]]], head = [[out[i * 2], out[i * 2 + 1]], [out[j * 2], out[j * 2 + 1]]];
        const quad = [[foot[0], TOP, .35], [foot[1], TOP, .35], [head[1], HEDGE, 1], [foot[0], TOP, .35], [head[1], HEDGE, 1], [head[0], HEDGE, 1]];
        if (side > 0) quad.reverse();
        for (const [p, y, leaf] of quad) push(cell, p[0], y, p[1], nx * .9, .43, nz * .9, leaf);
      }
      return out;
    });
    cap(cell, crown, HEDGE, 1);
  }
  const material = new THREE.MeshStandardNodeMaterial({ roughness: .95 });
  material.name = 'road-beds';
  const leaf = attribute('leaf', 'float');
  // Two sizes of clump, so a hedge reads as leaves up close and as uneven planting from the driver's seat.
  const clump = mx_noise_float(positionWorld.mul(9)).mul(.5).add(.5), stand = mx_noise_float(positionWorld.mul(.55)).mul(.5).add(.5);
  const green = mix(vec3(.018, .035, .012), vec3(.075, .115, .035), clump).mul(stand.mul(.6).add(.65)).mul(leaf);
  const concrete = vec3(.2, .197, .185).mul(mx_noise_float(positionWorld.mul(3)).mul(.12).add(.94));
  material.colorNode = mix(concrete, green, smoothstep(.1, .3, leaf));
  let triangles = 0;
  for (const [key, cell] of cells) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(cell.position, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(cell.normal, 3));
    geometry.setAttribute('leaf', new THREE.Float32BufferAttribute(cell.leaf, 1));
    geometry.computeBoundingSphere(); triangles += cell.position.length / 9;
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'road-beds-' + key; mesh.position.set(cell.x, 0, cell.z);
    group.add(mesh);
  }
  group.userData.metrics = { islands: pavement.bed.length, hedges: pavement.hedge.length, cells: cells.size, triangles };
  return { group, update(x, z) {
    for (const cell of group.children) cell.visible = Math.hypot(cell.position.x - x, cell.position.z - z) < VISIBLE;
  } };
}
