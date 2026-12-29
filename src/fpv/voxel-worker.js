// Fills one-metre voxels from triangles, away from the drawing thread: one city cell takes a tenth of a second or more.
const SIDE = 32, STEP = .8;
const key = (x, y, z) => (x + 512) * 1048576 + (z + 512) * 1024 + y;

// The same samples also give each four-metre square its highest surface, and the height every one of its sixteen
// one-metre columns reaches: what occlusion.js sees, and what it may hide behind.
function squares() {
  const found = new Map();
  return {
    add(x, y, z) {
      const mx = Math.floor(x), mz = Math.floor(z), sx = mx >> 2, sz = mz >> 2, k = (sx + 4096) * 8192 + sz + 4096;
      let tops = found.get(k);
      if (!tops) found.set(k, tops = new Float32Array(16).fill(-Infinity));
      const i = (mx & 3) + (mz & 3) * 4;
      if (y > tops[i]) tops[i] = y;
    },
    pack() {
      const n = found.size, at = new Int16Array(n * 2), hi = new Float32Array(n), lo = new Float32Array(n);
      let j = 0;
      for (const [k, tops] of found) {
        at[j * 2] = Math.floor(k / 8192) - 4096; at[j * 2 + 1] = k % 8192 - 4096;
        hi[j] = Math.max(...tops); lo[j] = Math.min(...tops); j++;
      }
      return { at, hi, lo };
    },
  };
}

export function voxelise(parts) {
  const chunks = new Map(), seen = squares();
  let last = -1, chunk = null;
  const mark = (x, y, z) => {
    seen.add(x, y, z);
    x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
    if (y < 0) return;
    const k = key(x >> 5, y >> 5, z >> 5);
    if (k !== last) { last = k; chunk = chunks.get(k); if (!chunk) chunks.set(k, chunk = new Uint8Array(SIDE ** 3 / 8)); }
    const i = (x & 31) + (z & 31) * SIDE + (y & 31) * SIDE * SIDE;
    chunk[i >> 3] |= 1 << (i & 7);
  };
  for (const { array, stride, offset, scale, index, matrix: m } of parts) {
    const at = i => {
      const p = i * stride + offset, x = array[p] * scale, y = array[p + 1] * scale, z = array[p + 2] * scale;
      return [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
    };
    const count = index ? index.length : (array.length - offset) / stride;
    for (let i = 0; i + 2 < count; i += 3) {
      const a = at(index ? index[i] : i), b = at(index ? index[i + 1] : i + 1), c = at(index ? index[i + 2] : i + 2);
      const far = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
      const n = Math.max(1, Math.ceil(Math.max(far(a, b), far(a, c), far(b, c)) / STEP));
      for (let u = 0; u <= n; u++) for (let v = 0; v <= n - u; v++) {
        const s = u / n, t = v / n, r = 1 - s - t;
        mark(a[0] * r + b[0] * s + c[0] * t, a[1] * r + b[1] * s + c[1] * t, a[2] * r + b[2] * s + c[2] * t);
      }
    }
  }
  return { chunks: [...chunks], seen: seen.pack() };
}

if (typeof WorkerGlobalScope !== 'undefined') onmessage = ({ data }) => {
  const made = voxelise(data), { at, hi, lo } = made.seen;
  postMessage(made, [...made.chunks.map(([, bits]) => bits.buffer), at.buffer, hi.buffer, lo.buffer]);
};
