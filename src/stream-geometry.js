// Photo cells have independent collision sidecars; only their uploaded render arrays are disposable.
import { StaticDrawUsage } from 'three';

export function releasePhotoGeometryAfterUpload(object, renderer) {
  // r172 cannot recover a lost WebGPU device without a page reload. Keep WebGL fallback sources.
  if (!renderer?.backend?.isWebGPUBackend) return;
  object.traverse(mesh => {
    if (!mesh.isMesh) return;
    const geometry = mesh.geometry;
    const attributes = [...Object.values(geometry.attributes), geometry.index].filter(Boolean);
    const pending = [...new Set(attributes.map(a => a.isInterleavedBufferAttribute ? a.data : a))];
    if (pending.some(a => a.usage !== StaticDrawUsage)) return;
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    if (!geometry.boundingSphere) geometry.computeBoundingSphere();
    const previous = mesh.onAfterRender;
    mesh.onAfterRender = function (activeRenderer, scene, camera, drawnGeometry, material, group) {
      previous.call(this, activeRenderer, scene, camera, drawnGeometry, material, group);
      for (let i = pending.length - 1; i >= 0; i--) {
        const attribute = pending[i];
        if (!renderer.backend.get(attribute).buffer) continue;
        // Keep constructor/BYTES_PER_ELEMENT and cached count for later material/layout changes.
        // Replacing the view, rather than detaching its buffer, preserves any not-yet-uploaded siblings.
        attribute.array = new attribute.array.constructor(0);
        pending.splice(i, 1);
      }
      if (!pending.length) mesh.onAfterRender = previous;
    };
  });
}
