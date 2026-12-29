// Packs a merged static mesh in place: normals and 0..1 colours at 8 bits, small indices at 16. Positions stay Float32,
// because road paint sits millimetres above the road. The mesh stays whole on purpose: cut into tiles for the camera to
// cull, the city drew fewer triangles but took longer, because each extra draw call costs more than the triangles saved.
import * as THREE from 'three';

// WebGPU wants a vertex stride in multiples of 4, so three components are padded to four inside an interleaved buffer.
function packed(name, attribute) {
  if ((name !== 'normal' && name !== 'color') || attribute.itemSize !== 3) return attribute;
  const [Type, low] = name === 'normal' ? [Int8Array, -1] : [Uint8Array, 0], { count } = attribute;
  for (let i = 0; i < count; i++) for (let c = 0; c < 3; c++) {
    const v = attribute.getComponent(i, c);
    if (!(v >= low - 1e-4 && v <= 1 + 1e-4)) return attribute;
  }
  const out = new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(new Type(count * 4), 4), 3, 0, true);
  for (let i = 0; i < count; i++) out.setXYZ(i, attribute.getX(i), attribute.getY(i), attribute.getZ(i));
  return out;
}

export function packMesh(mesh) {
  const source = mesh.geometry, geometry = new THREE.BufferGeometry();
  for (const [name, attribute] of Object.entries(source.attributes)) geometry.setAttribute(name, packed(name, attribute));
  if (source.index) {
    const small = source.attributes.position.count <= 65535;
    const index = small ? new THREE.BufferAttribute(new Uint16Array(source.index.array), 1) : source.index;
    // r172's WebGPU backend widens a Uint16 buffer to 32 bits unless it is flagged normalised, which means nothing else here.
    if (small) index.normalized = true;
    geometry.setIndex(index);
  }
  geometry.computeBoundingSphere();
  mesh.geometry = geometry; mesh.frustumCulled = true;
  source.dispose();
  return mesh;
}
