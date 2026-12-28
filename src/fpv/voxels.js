// Solid space for the drone. The photo models give their CPU geometry back once they are on the GPU, so each cell is
// sampled into one-metre voxels at the moment it joins the scene. Voxels are kept: a cell that streams out and comes
// back fills the same ones.
import * as THREE from 'three';

const SIDE = 32, STEP = .8;

export function createVoxels() {
  const chunks = new Map(), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const key = (x, y, z) => (x + 512) * 1048576 + (z + 512) * 1024 + y;
  function mark(x, y, z) {
    x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
    if (y < 0) return;
    const k = key(x >> 5, y >> 5, z >> 5);
    let chunk = chunks.get(k);
    if (!chunk) chunks.set(k, chunk = new Uint8Array(SIDE ** 3 / 8));
    const i = (x & 31) + (z & 31) * SIDE + (y & 31) * SIDE * SIDE;
    chunk[i >> 3] |= 1 << (i & 7);
  }
  function solid(x, y, z) {
    x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
    if (y < 0) return true;
    const chunk = chunks.get(key(x >> 5, y >> 5, z >> 5));
    if (!chunk) return false;
    const i = (x & 31) + (z & 31) * SIDE + (y & 31) * SIDE * SIDE;
    return !!(chunk[i >> 3] & (1 << (i & 7)));
  }
  function add(object) {
    object.updateMatrixWorld(true);
    object.traverse(mesh => {
      if (!mesh.isMesh) return;
      const { index, attributes: { position } } = mesh.geometry, count = index?.count ?? position.count;
      for (let i = 0; i < count; i += 3) {
        [a, b, c].forEach((v, k) => v.fromBufferAttribute(position, index ? index.getX(i + k) : i + k).applyMatrix4(mesh.matrixWorld));
        const n = Math.max(1, Math.ceil(Math.max(a.distanceTo(b), a.distanceTo(c), b.distanceTo(c)) / STEP));
        for (let u = 0; u <= n; u++) for (let v = 0; v <= n - u; v++) {
          const s = u / n, t = v / n, r = 1 - s - t;
          mark(a.x * r + b.x * s + c.x * t, a.y * r + b.y * s + c.y * t, a.z * r + b.z * s + c.z * t);
        }
      }
    });
  }
  // Distance to the nearest solid voxel centre within `reach`, and the way out of it.
  function clearance(p, reach, away) {
    let best = reach;
    away?.set(0, 0, 0);
    const n = Math.ceil(reach);
    for (let y = -n; y <= n; y++) for (let z = -n; z <= n; z++) for (let x = -n; x <= n; x++) {
      const vx = Math.floor(p.x) + x, vy = Math.floor(p.y) + y, vz = Math.floor(p.z) + z;
      if (!solid(vx, vy, vz)) continue;
      const dx = p.x - vx - .5, dy = p.y - vy - .5, dz = p.z - vz - .5, d = Math.hypot(dx, dy, dz);
      if (d >= reach) continue;
      best = Math.min(best, d);
      away?.add(a.set(dx, dy, dz).multiplyScalar((reach - d) / (d || 1)));
    }
    return best;
  }
  return { add, solid, clearance, get size() { return chunks.size; } };
}
