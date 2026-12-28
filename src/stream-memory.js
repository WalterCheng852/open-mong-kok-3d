// Admission estimates include decoded atlases and geometry, not just compressed download size.
const MIB = 1024 * 1024;

export function cellWorkingBytes(source, compressedTextures = true) {
  // All current atlases are at most 2048 square. Include mipmaps, GLB copies and masked geometry.
  const atlas = 2048 * 2048 * 4 / 3 * (compressedTextures ? 1 : 4);
  return (source.bytes || 0) * 2 + (source.pages || 0) * atlas + (source.triangles || 0) * 96 * 2;
}

export function canStartCell(loading, maxParallel, reserved, estimate, heap) {
  // An oversized cell must still make progress, alone. Never evict resident full cells for this budget.
  if (!loading) return true;
  if (loading >= maxParallel || reserved + estimate > 96 * MIB) return false;
  return !heap || heap.usedJSHeapSize + reserved + estimate < Math.min(heap.jsHeapSizeLimit * 0.7, 768 * MIB);
}

export function releaseBuffer(buffer) {
  // Only call for exclusively owned, finished buffers. Shrinking detaches every old view immediately.
  // Older engines still release their references normally and let GC reclaim the backing store.
  if (!buffer?.byteLength || typeof buffer.transfer !== 'function') return 0;
  const bytes = buffer.byteLength;
  buffer.transfer(0);
  return bytes;
}
