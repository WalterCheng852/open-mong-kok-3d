// Draws only the instances near the car from a city-wide InstancedMesh (bollards, bins, road-end barriers).
// Thousands of small props spread over the whole map cannot be frustum culled as one mesh, so every frame paid for
// all of them; this keeps the in-range ones at the front of the buffer and draws just those, as landcover.js does.
import * as THREE from 'three';

const REFRESH = 15; // metres of travel between rebuilds

export function nearInstances(meshes, radius) {
  const sets = meshes.filter(Boolean).map(mesh => {
    // r172 keys an instanced mesh's pipeline by its count; vary only the geometry's draw count, never mesh.count.
    const geometry = new THREE.InstancedBufferGeometry();
    for (const [name, attribute] of Object.entries(mesh.geometry.attributes)) geometry.setAttribute(name, attribute);
    geometry.setIndex(mesh.geometry.index);
    geometry.instanceCount = mesh.count;
    mesh.geometry = geometry;
    return { mesh, matrices: mesh.instanceMatrix.array.slice(), colors: mesh.instanceColor?.array.slice() };
  });
  let lastX = Infinity, lastZ = Infinity;
  function update(x, z) {
    if (Math.hypot(x - lastX, z - lastZ) < REFRESH) return;
    lastX = x; lastZ = z;
    const r2 = radius * radius;
    for (const { mesh, matrices, colors } of sets) {
      const out = mesh.instanceMatrix.array, tint = mesh.instanceColor?.array;
      let n = 0;
      for (let i = 0, total = matrices.length / 16; i < total; i++) {
        const dx = matrices[i * 16 + 12] - x, dz = matrices[i * 16 + 14] - z;
        if (dx * dx + dz * dz > r2) continue;
        out.set(matrices.subarray(i * 16, i * 16 + 16), n * 16);
        if (tint) tint.set(colors.subarray(i * 3, i * 3 + 3), n * 3);
        n++;
      }
      mesh.geometry.instanceCount = n; mesh.visible = n > 0;
      mesh.instanceMatrix.needsUpdate = true;
      if (tint) mesh.instanceColor.needsUpdate = true;
    }
  }
  return { update };
}
