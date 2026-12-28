// Speed hysteresis and route corridors are independent of rendering and use metres / metres per second.
// Mong Kok's limit is 50 km/h, so the gate sits above normal urban driving: below it the player sees full photos.
export const FAST_DETAIL_ON_KMH = 70, FAST_DETAIL_OFF_KMH = 55;
export function fastDetail(previous, speed) {
  const kmh = Math.abs(speed) * 3.6;
  return kmh >= FAST_DETAIL_ON_KMH ? true : kmh < FAST_DETAIL_OFF_KMH ? false : previous;
}
// Point ahead of the car (behind when reversing) that the full-detail zone also centres on, so cells about to be
// reached get their sharp photos before the car arrives instead of after.
// Writes into `out` so the per-frame caller allocates nothing.
export function detailPoint(x, z, heading, speed, mobile, out = {}) {
  const lead = Math.min(Math.abs(speed) * (mobile ? 4 : 5), mobile ? 60 : 100) * Math.sign(speed);
  out.x = x + Math.sin(heading) * lead; out.z = z + Math.cos(heading) * lead;
  return out;
}
// Admission for a full -> lite pressure swap. The budget counts texture payload reservations, so a swap that
// briefly overshoots by one lite atlas is what lets a full budget release anything; it is allowed only when the
// resident full is larger than the lite, so the swap ends lower than it started. Nothing is evicted for it.
export function swapFits(used, reserved, budget, fullBytes, liteBytes) {
  return fullBytes > liteBytes && used + reserved + liteBytes <= budget + liteBytes;
}
// The old lite stays resident until the full replacement is ready.
export function upgradeFits(fullBytes, liteBytes, budget) {
  return fullBytes + liteBytes <= budget;
}
export function cancelWantedSwap(cell) {
  if (!cell.pressureSwap || !cell.fullWanted) return false;
  cell.controller.abort();
  return true;
}
export function hasCachedSwapAssets(cache, modelURL, collisionURL) {
  return !!collisionURL && cache.has(modelURL) && cache.has(collisionURL);
}
// Farthest resident full cell that may give its GPU bytes back to a wanted upgrade: not wanted itself and well
// outside the full zone (+margin, 75 m by default, beyond the +30 m release hysteresis) so it is not re-upgraded straight away.
export function detailRelease(cells, fullWithin, margin = 75, canSwap) {
  let victim = null;
  for (const cell of cells) {
    if (cell.level !== 'full' || !cell.lite || cell.failedLevels.has('lite') || cell.controller || cell.fullWanted || !(cell.detailDistance > fullWithin + margin)) continue;
    if ((!victim || cell.priority > victim.priority) && (!canSwap || canSwap(cell))) victim = cell;
  }
  return victim;
}
export function routeCellDistance(cell, x, z, route, limit = 400, radius = 125) {
  let travelled = 0, nearest = Infinity, ax = x, az = z;
  for (const node of route || []) {
    const dx = node.x - ax, dz = node.z - az, length = Math.hypot(dx, dz);
    if (length > 0) {
      const available = Math.min(length, limit - travelled);
      const t = Math.max(0, Math.min(available / length, ((cell.x - ax) * dx + (cell.z - az) * dz) / (length * length)));
      if (Math.hypot(cell.x - ax - dx * t, cell.z - az - dz * t) <= radius) nearest = Math.min(nearest, travelled + length * t);
      travelled += available;
      if (travelled >= limit) break;
    }
    ax = node.x; az = node.z;
  }
  return nearest;
}
export function viewCellDistance(cell, x, z, heading, limit = 600, radius = 150) {
  const dx = cell.x - x, dz = cell.z - z;
  const along = dx * Math.sin(heading) + dz * Math.cos(heading);
  const across = Math.abs(dx * Math.cos(heading) - dz * Math.sin(heading));
  return along >= -75 && along <= limit && across <= radius ? Math.max(0, along) : Infinity;
}
export function atlasBudgetBytes(source, level, compressed = true) {
  const size = level === 'lite' ? 512 : 2048;
  // Reserve the larger compressed target (one byte/pixel); actual ETC2 RGB uses half as much.
  return (source.pages || 0) * size * size * 4 / 3 * (compressed ? 1 : 4);
}
export const GPU_TEXTURE_BUDGET = { desktop: 384 * 1024 * 1024, mobile: 128 * 1024 * 1024 };

export function gpuEvictions(cells, request, used, reserved, bytes, budget) {
  if (used + reserved + bytes <= budget) return [];
  const victims = cells.filter(cell => cell.object && cell !== request && cell.priority > request.priority && !(request.object && (Number.isFinite(cell.viewDistance) || Number.isFinite(cell.routeDistance)))).sort((a, b) => b.priority - a.priority);
  if (used + reserved + bytes - victims.reduce((sum, cell) => sum + cell.gpuBytes, 0) > budget) return null;
  let released = 0;
  return victims.filter(cell => {
    if (used + reserved + bytes - released <= budget) return false;
    released += cell.gpuBytes; return true;
  });
}
