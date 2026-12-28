// Bound network stalls and retry only transient failures; callers still validate asset hashes.
export async function fetchStreamResponse(url, signal, consume, { timeout = 60000, attempts = 3, delay = 1000 } = {}) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    signal?.throwIfAborted();
    const controller = new AbortController();
    const abort = () => controller.abort(signal.reason);
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => controller.abort(new DOMException('Asset download timed out', 'TimeoutError')), timeout);
    let failure;
    try {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) {
        const error = new Error(`HTTP ${response.status}: ${url}`);
        error.status = response.status;
        await response.body?.cancel();
        throw error;
      }
      return await consume(response);
    } catch (error) {
      failure = error;
      signal?.throwIfAborted();
      if (error.name === 'QuotaExceededError') throw error;
      if (error.status && error.status !== 408 && error.status !== 429 && error.status < 500) throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
    if (attempt === attempts - 1) throw failure;
    await new Promise((resolve, reject) => {
      const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(signal.reason); };
      const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, delay * 2 ** attempt);
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
    });
  }
}

// CacheStorage.match is read-only: ordinary streaming never creates a cache.
export const MAP_CACHE = 'mk-map-download-v1';
export const cachedMapURLs = new Set();
let active = 0;
const listeners = new Set();
export const streamActivity = {
  get active() { return active; },
  subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
};
export async function fetchStreamBuffer(url, signal, options) {
  signal?.throwIfAborted();
  let cached;
  try { cached = await globalThis.caches?.match(url, { cacheName: MAP_CACHE }); } catch { /* Storage unavailable: keep driving. */ }
  if (cached) { options?.onCacheHit?.(); return cached.arrayBuffer(); }
  active++; listeners.forEach(fn => fn());
  try { return await fetchStreamResponse(url, signal, response => response.arrayBuffer(), options); }
  finally { active--; listeners.forEach(fn => fn()); }
}
