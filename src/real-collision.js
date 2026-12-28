// Load the compact collision surfaces that match each streamed photo-city representation.
import { fetchStreamBuffer } from './stream-fetch.js';
const COLLISION_ROOT = './assets/real-collision/';
export const CARRIAGEWAY_CUTS = { '0,0': [[31, 60, 40, 54, 12]] };

export function collisionVariant(cell, level) {
  if (cell.supplemental) return { root: 'additions', key: cell.sourceKey || cell.k };
  return { root: level === 'lite' ? 'lite' : 'full', key: cell.k };
}

export function decodeRealCollision(buffer) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 16) throw new Error('Invalid real-city collision sidecar');
  const view = new DataView(buffer);
  if (view.getUint32(0, false) !== 0x4d524332) throw new Error('Unknown real-city collision sidecar');
  const vertexCount = view.getUint32(4, true), triangleCount = view.getUint32(8, true);
  const vertexEnd = 16 + vertexCount * 12, maskBytes = view.getUint32(12, true);
  const maskStart = vertexEnd + triangleCount * 12, end = maskStart + maskBytes;
  if (end !== buffer.byteLength) throw new Error('Truncated real-city collision sidecar');
  let drawMasks = [], primitiveSignatures = [];
  if (maskBytes) {
    const payload = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, maskStart, maskBytes)));
    drawMasks = payload.masks; primitiveSignatures = payload.signatures;
  }
  if (!Array.isArray(drawMasks) || !Array.isArray(primitiveSignatures)) throw new Error('Invalid real-city draw mask');
  return { vertices: new Float32Array(buffer, 16, vertexCount * 3), indices: new Uint32Array(buffer, vertexEnd, triangleCount * 3), drawMasks, primitiveSignatures };
}

export function clipTriangleToBand(triangle, minY, maxY) {
  const clip = (polygon, y, above) => {
    const out = [];
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i], b = polygon[(i + 1) % polygon.length];
      const ai = above ? a[1] >= y : a[1] <= y, bi = above ? b[1] >= y : b[1] <= y;
      if (ai) out.push(a);
      if (ai !== bi) {
        const t = (y - a[1]) / (b[1] - a[1]);
        out.push([a[0] + (b[0] - a[0]) * t, y, a[2] + (b[2] - a[2]) * t]);
      }
    }
    return out;
  };
  let polygon = clip(triangle, minY, true);
  polygon = clip(polygon, maxY, false);
  if (polygon.length < 3) return [];
  const result = [];
  for (let i = 1; i + 1 < polygon.length; i++) result.push([polygon[0], polygon[i], polygon[i + 1]]);
  return result;
}

export async function loadRealCollision(file, signal, expectedHash) {
  if (!file) return null;
  const compressed = await fetchStreamBuffer(COLLISION_ROOT + file, signal);
  if (typeof DecompressionStream !== 'function') return null;
  if (expectedHash) {
    if (!globalThis.crypto?.subtle) throw new Error('Cannot verify real-city collision sidecar');
    const digest = await crypto.subtle.digest('SHA-256', compressed);
    const actualHash = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
    if (actualHash !== expectedHash) throw new Error('Stale real-city collision sidecar');
  }
  const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip'));
  const plain = await new Response(stream).arrayBuffer();
  return { ...decodeRealCollision(plain), bytes: compressed.byteLength };
}
