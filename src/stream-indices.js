// Keep immutable photo indices in their original GPU width on the pinned Three.js backend.
import { REVISION } from 'three';
export const INDEX_BACKEND_REVISION = '172';
export function keepPhotoIndices16Bit(object, renderer) {
  if (!renderer?.backend?.isWebGPUBackend || REVISION !== INDEX_BACKEND_REVISION) return;
  object.traverse(mesh => {
    if (!mesh.isMesh) return;
    const geometry = mesh.geometry, index = geometry.index;
    if (geometry.attributes.position?.count < 65536 && index?.array instanceof Uint16Array) {
      // r172 widens non-normalized Uint16 attributes, including indices, to Uint32.
      // GPU index fetch ignores normalization. This metadata flag bypasses that vertex
      // workaround without changing bytes/order/count; masks and collision ran earlier.
      // These photo CPU arrays are released after upload, so they are not CPU raycast inputs.
      index.normalized = true;
    }
  });
}
