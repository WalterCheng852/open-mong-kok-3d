// The walls beside the car closer to the sharpness of the survey's own photos, on the high desktop tier only.
// A sharp page has exactly the tile placement of the page it stands in for (tools/build_real_city.mjs --sharp), so only
// the texture of a wall is swapped: geometry, collision and draw masks stay. The ordinary page is kept, so leaving a
// street costs nothing but dropping the sharp one, and any failure simply leaves the ordinary picture.
import { releaseUploadedMips, textureBytes } from './stream-textures.js';

const ROOT = 'assets/real-sharp/';
const BUDGET = 288 * 1024 * 1024; // on top of the ordinary cells; two streets' worth
const NEAR = 30, FAR = 65;        // metres from the edge of a block: load inside NEAR, drop beyond FAR
const LEAD = 45;                  // metres ahead of the car that count as "here"

export function createSharpStreet(renderer, ktx2, cellSize, forget = () => {}) {
  const pages = new Map(), held = new Map(), half = cellSize / 2;
  let on = false, busy = null, bytes = 0, failed = 0;
  fetch(ROOT + 'index.json').then(r => r.ok ? r.json() : null).then(index => { for (const c of index?.cells || []) pages.set(c.k, c); }).catch(() => {});

  const edge = (cell, x, z) => Math.hypot(Math.max(0, Math.abs(cell.x - x) - half), Math.max(0, Math.abs(cell.z - z) - half));
  function drop(object) {
    const list = held.get(object);
    if (!list) return;
    held.delete(object);
    forget(new Set(list.map(l => l.map))); // a wall that arrives later must not start from a page that is gone
    for (const { material, base, map, size } of list) { material.map = base; map.dispose(); bytes -= size; }
  }
  // One page at a time: download, transcode in a worker, upload on a frame of its own, then swap.
  async function sharpen(object, cell, entry, material) {
    const abort = busy = new AbortController(), page = +material.userData.page.slice(4);
    let map = null;
    try {
      const url = `${ROOT}c_${entry.ix}_${entry.iz}/p${page}.ktx2?v=${cell.h}`;
      const response = await fetch(url, { signal: abort.signal });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const file = await response.arrayBuffer();
      map = await new Promise((resolve, reject) => ktx2.parse(file, resolve, reject));
      await new Promise(requestAnimationFrame);
      if (!on || cell.object !== object || abort.signal.aborted) return;
      const base = material.map;
      for (const key of ['wrapS', 'wrapT', 'magFilter', 'minFilter', 'anisotropy', 'colorSpace', 'channel']) map[key] = base[key];
      map.needsUpdate = true;
      renderer.initTexture(map);
      if (renderer.backend.isWebGPUBackend) releaseUploadedMips(map);
      const size = textureBytes(map);
      material.map = map; bytes += size;
      if (!held.has(object)) held.set(object, []);
      held.get(object).push({ material, base, map, size });
      map = null;
    } catch (error) {
      if (!abort.signal.aborted) { failed++; (cell.sharpFailed ||= new Set()).add(page); console.warn('sharp street page skipped', cell.k, page, error.message); }
    } finally { map?.dispose(); if (busy === abort) busy = null; }
  }
  return {
    set(enabled) { on = enabled; if (!on) { busy?.abort(); for (const object of [...held.keys()]) drop(object); } },
    drop,
    get stats() { return { on, cells: pages.size, megabytes: Math.round(bytes / 1048576), walls: [...held.values()].reduce((s, l) => s + l.length, 0), failed }; },
    update(cells, x, z, heading, ready) {
      if (!on || !pages.size) return;
      const ax = x + Math.sin(heading) * LEAD, az = z + Math.cos(heading) * LEAD;
      let next = null, nearest = NEAR, spare = null, farthest = 0;
      for (const cell of cells) {
        const entry = pages.get(cell.k);
        if (!entry || cell.level !== 'full' || !cell.object) continue;
        const d = Math.min(edge(cell, x, z), edge(cell, ax, az));
        if (d > FAR) { if (held.has(cell.object)) drop(cell.object); continue; }
        if (held.has(cell.object) && d > farthest) { spare = cell.object; farthest = d; }
        if (busy || !ready || d >= nearest) continue;
        const material = waiting(cell, entry);
        if (material) { next = [cell.object, cell, entry, material]; nearest = d; }
      }
      if (!next) return;
      if (bytes < BUDGET) sharpen(...next);
      else if (spare !== next[0] && farthest > nearest + 20) drop(spare); // the street in front of the driver comes first
    },
  };
  function waiting(cell, entry) {
    const done = held.get(cell.object);
    // Shopfronts are the last pages of a block, and the ones a driver reads: they come before the storeys above.
    for (let i = cell.object.children.length - 1; i >= 0; i--) {
      const material = cell.object.children[i].material, page = material?.userData.page && +material.userData.page.slice(4);
      if (page < entry.pages && !cell.sharpFailed?.has(page) && !done?.some(h => h.material === material)) return material;
    }
    return null;
  }
}
