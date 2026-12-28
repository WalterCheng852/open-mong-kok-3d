// Measure the actual transcoded mip payload; these are game budgets, not device VRAM claims.
import { releaseBuffer } from './stream-memory.js';
const uploadedSizes = new WeakMap();
export function releaseUploadedMips(texture) {
  if (!texture.isCompressedTexture || uploadedSizes.has(texture)) return 0;
  uploadedSizes.set(texture, textureBytes(texture));
  const buffers = new Set();
  for (const mip of texture.mipmaps) { if (mip.data) buffers.add(mip.data.buffer); mip.data = null; }
  let released = 0;
  for (const buffer of buffers) released += releaseBuffer(buffer);
  return released;
}
export function textureBytes(texture) {
  if (uploadedSizes.has(texture)) return uploadedSizes.get(texture);
  return texture.mipmaps?.reduce((sum, mip) => sum + (mip.data?.byteLength || 0), 0) || (texture.image?.width || 0) * (texture.image?.height || 0) * 4 * 4 / 3;
}
export function textureFootprint(object) {
  const textures = new Set(), formats = new Map();
  object?.traverse(mesh => { if (mesh.isMesh && mesh.material.map) textures.add(mesh.material.map); });
  let bytes = 0;
  for (const texture of textures) {
    const size = textureBytes(texture);
    bytes += size; formats.set(texture.format, (formats.get(texture.format) || 0) + size);
  }
  return { bytes, formats: Object.fromEntries(formats), textures: textures.size };
}
