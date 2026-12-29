// Solid space for the drone. The photo models give their CPU geometry back once they are on the GPU, so each cell is
// copied the moment it joins the scene and sampled into one-metre voxels by a worker. Voxels are kept: a cell that
// streams out and comes back fills the same ones.
import * as THREE from 'three';
import { voxelise } from './voxel-worker.js';

const SIDE = 32;

export function createVoxels() {
  const chunks = new Map(), a = new THREE.Vector3();
  const key = (x, y, z) => (x + 512) * 1048576 + (z + 512) * 1024 + y;
  // Answers come back in the order the cells were sent, so a queue is enough to match them.
  const sent = [], summaries = new WeakMap();
  let waiting = 0, worker = null;
  const merge = ({ chunks: made, seen }) => {
    summaries.set(sent.shift(), seen);
    for (const [k, bits] of made) {
      const old = chunks.get(k);
      if (old) for (let i = 0; i < bits.length; i++) old[i] |= bits[i]; else chunks.set(k, bits);
    }
    waiting--;
  };
  try {
    worker = new Worker(new URL('./voxel-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = e => merge(e.data);
  } catch { /* no module workers: the drawing thread does it, with a short stall per cell */ }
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
    const parts = [], copies = new Map(), copy = array => copies.get(array) || copies.set(array, array.slice()).get(array);
    object.traverse(mesh => {
      if (!mesh.isMesh) return;
      const { index, attributes: { position } } = mesh.geometry, source = position.isInterleavedBufferAttribute ? position.data : position;
      const full = { Int8Array: 127, Uint8Array: 255, Int16Array: 32767, Uint16Array: 65535 }[source.array.constructor.name];
      parts.push({ array: copy(source.array), stride: source.stride || 3, offset: position.offset || 0, scale: position.normalized && full ? 1 / full : 1,
        index: index && copy(index.array), matrix: mesh.matrixWorld.elements.slice() });
    });
    waiting++; sent.push(object);
    if (worker) worker.postMessage(parts, [...copies.values()].map(c => c.buffer)); else merge(voxelise(parts));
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
  return { add, solid, clearance, summary: object => summaries.get(object), get size() { return chunks.size; }, get waiting() { return waiting; } };
}
