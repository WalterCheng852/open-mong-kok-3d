// Occlusion culling for the streamed photo cells, on the CPU: rays fan out from the eye over a four-metre height grid,
// each keeping the steepest roof line passed so far. A cell none of whose squares rises above that line is hidden.
// Swept from the exact eye of the frame about to be drawn, so nothing arrives late.
import * as THREE from 'three';
import { SUN } from './sun-shade.js';

const SIZE = 4;              // metres per square, as voxel-worker.js packs them
const RAYS = 1024;           // a third of a degree: a four-metre gap still catches a ray at 650 m
const NEAR = 12;             // squares this close are always drawn
const EDGE = 1 / SIZE;       // the outer metre of a square
const FULL = Math.PI * 2;

export function createOcclusion({ voxels, cells, buildings, inRoad, shadow, sun, cell: cellSize = 150 }) {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const c of cells) { x0 = Math.min(x0, c.x); x1 = Math.max(x1, c.x); z0 = Math.min(z0, c.z); z1 = Math.max(z1, c.z); }
  const left = Math.floor((x0 - cellSize * 2) / SIZE), top = Math.floor((z0 - cellSize * 2) / SIZE);
  const wide = Math.ceil((x1 + cellSize * 2) / SIZE) - left, deep = Math.ceil((z1 + cellSize * 2) / SIZE) - top;
  const inside = solidSquares(buildings, inRoad, left, top, wide, deep);

  // What the loaded cells hold: per square a roof that hides (`wall`) and a list of who has something there.
  const wall = new Float32Array(wide * deep), head = new Int32Array(wide * deep);
  const objects = [], summaries = [], seen = new Uint8Array(cells.length);
  let owner = new Uint16Array(0), high = new Float32Array(0), next = new Int32Array(0);
  // Each loaded cell's highest roof, and the box of squares anything loaded stands in: a ray's two reasons to stop.
  const roofs = new Float32Array(cells.length), box = [0, 0, 0, 0];
  const stats = { on: true, hidden: 0, loaded: 0, rays: 0, ms: 0, rebuildMs: 0 };

  function rebuild() {
    const began = performance.now();
    let total = 0;
    for (const s of summaries) total += s ? s.hi.length : 0;
    if (total > owner.length) { const room = total * 2; owner = new Uint16Array(room); high = new Float32Array(room); next = new Int32Array(room); }
    wall.fill(0); head.fill(-1); roofs.fill(-Infinity);
    box[0] = wide; box[1] = deep; box[2] = box[3] = 0;
    let n = 0;
    for (let c = 0; c < cells.length; c++) {
      const s = summaries[c];
      if (!s) continue;
      for (let j = 0; j < s.hi.length; j++) {
        const x = s.at[j * 2] - left, z = s.at[j * 2 + 1] - top;
        if (x < 0 || z < 0 || x >= wide || z >= deep) continue;
        const k = x + z * wide;
        owner[n] = c; high[n] = s.hi[j]; next[n] = head[k]; head[k] = n++;
        if (s.hi[j] > roofs[c]) roofs[c] = s.hi[j];
        box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], z); box[2] = Math.max(box[2], x + 1); box[3] = Math.max(box[3], z + 1);
        // A metre off the measured roof: parapets and sampling are never counted in favour of hiding.
        if (inside[k] && s.lo[j] - 1 > wall[k]) wall[k] = s.lo[j] - 1;
      }
    }
    stats.rebuildMs = performance.now() - began;
  }

  // The part of the compass the camera can see: all of it when it looks far enough down (or up).
  const v = new THREE.Vector3(), turn = new THREE.Quaternion();
  let from = 0, span = FULL;
  function fan(camera) {
    const e = camera.projectionMatrix.elements, across = 1 / e[0], along = 1 / e[5];
    turn.copy(camera.quaternion).invert();
    for (const up of [-1, 1]) {
      v.set(0, up, 0).applyQuaternion(turn);
      if (v.z < 0 && Math.abs(v.x / v.z) < across * 1.1 && Math.abs(v.y / v.z) < along * 1.1) { from = 0; span = FULL; return; }
    }
    v.set(0, 0, -1).applyQuaternion(camera.quaternion);
    const ahead = Math.atan2(v.x, v.z);
    let low = 0, up = 0;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      v.set(i * across, j * along, -1).applyQuaternion(camera.quaternion);
      const a = Math.atan2(v.x, v.z) - ahead, d = a - FULL * Math.round(a / FULL);
      low = Math.min(low, d); up = Math.max(up, d);
    }
    from = ahead + low - .04; span = Math.min(FULL, up - low + .08);
  }

  // The highest roof still unaccounted for: nothing under the horizon beyond it needs a look.
  function unseen() {
    let most = -Infinity;
    for (let c = 0; c < cells.length; c++) if (!seen[c] && roofs[c] > most) most = roofs[c];
    return most;
  }

  function sweep(ex, ey, ez) {
    const gx = ex / SIZE - left, gz = ez / SIZE - top, rays = Math.ceil(span / FULL * RAYS);
    const [minX, minZ, maxX, maxZ] = box;
    const roof = wall, first = head, who = owner, tops = high, after = next; // locals: this loop runs 100,000 times a frame
    let tallest = unseen();
    stats.rays = rays;
    for (let r = 0; r <= rays; r++) {
      const a = from + span * r / rays, dx = Math.sin(a), dz = Math.cos(a);
      let x = Math.floor(gx), z = Math.floor(gz), horizon = -Infinity, near = 0;
      const sx = dx < 0 ? -1 : 1, sz = dz < 0 ? -1 : 1;
      const stepX = SIZE / Math.max(1e-9, Math.abs(dx)), stepZ = SIZE / Math.max(1e-9, Math.abs(dz));
      let atX = (dx < 0 ? gx - x : x + 1 - gx) * stepX, atZ = (dz < 0 ? gz - z : z + 1 - gz) * stepZ;
      while (x >= 0 && z >= 0 && x < wide && z < deep) {
        // Past the last loaded square and heading away.
        if ((sx > 0 ? x >= maxX : x < minX) || (sz > 0 ? z >= maxZ : z < minZ)) break;
        const far = atX < atZ ? atX : atZ, k = x + z * wide;
        for (let n = first[k]; n >= 0; n = after[n]) {
          const c = who[n];
          if (seen[c]) continue;
          const rise = tops[n] - ey;
          if (near < NEAR || rise / (rise > 0 ? near : far) >= horizon) { seen[c] = 1; tallest = unseen(); }
        }
        let h = roof[k];
        // A face may stand anywhere in the outermost metre of a square, so a ray only clipping that metre also needs
        // the square next door to be solid. This trims the roof lines by a metre without cutting a block in two.
        if (h > 0 && near > 0) {
          const mid = (near + far) / 2 / SIZE, fx = gx + dx * mid - x, fz = gz + dz * mid - z;
          if (fx < EDGE) h = Math.min(h, roof[k - 1]); else if (fx > 1 - EDGE) h = Math.min(h, roof[k + 1]);
          if (fz < EDGE) h = Math.min(h, roof[k - wide]); else if (fz > 1 - EDGE) h = Math.min(h, roof[k + wide]);
          if (h > 0) { const slope = (h - ey) / (h > ey ? far : near); if (slope > horizon) horizon = slope; }
        }
        // Nothing further out, however tall, can show over this horizon.
        if (horizon > 0 && horizon * far > tallest - ey) break;
        near = far;
        if (atX < atZ) { x += sx; atX += stepX; } else { z += sz; atZ += stepZ; }
      }
    }
  }

  // Cells that throw into the shadow box stay, seen or not: a hidden object casts nothing. A column lies on one line
  // across the sun's sideways axis, and runs from its foot to its roof along the other.
  const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), SUN).normalize();
  const upward = new THREE.Vector3().crossVectors(SUN, right).normalize();
  function casters(night) {
    if (!shadow.on || night >= 1) return;
    const half = sun.shadow.camera.right + SIZE, centre = sun.target.position, cu = centre.dot(right), cv = centre.dot(upward);
    for (let c = 0; c < cells.length; c++) {
      const s = summaries[c];
      if (!s || seen[c]) continue;
      for (let j = 0; j < s.hi.length; j++) {
        const x = (s.at[j * 2] + .5) * SIZE, z = (s.at[j * 2 + 1] + .5) * SIZE;
        if (Math.abs(x * right.x + z * right.z - cu) > half) continue;
        const foot = x * upward.x + z * upward.z - cv, roof = foot + s.hi[j] * upward.y;
        if (Math.min(foot, roof) < half && Math.max(foot, roof) > -half) { seen[c] = 1; break; }
      }
    }
  }

  function update(camera, night) {
    const began = performance.now();
    let changed = false;
    for (let c = 0; c < cells.length; c++) {
      const object = cells[c].object, summary = object && voxels.summary(object);
      if (objects[c] !== object) objects[c] = object;
      if (summaries[c] !== summary) { summaries[c] = summary; changed = true; }
    }
    if (changed) rebuild();
    seen.fill(0);
    if (stats.on) { fan(camera); sweep(camera.position.x, camera.position.y, camera.position.z); casters(night); }
    stats.hidden = stats.loaded = 0;
    for (let c = 0; c < cells.length; c++) {
      const object = objects[c];
      if (!object) continue;
      // A cell whose voxels are not in yet is drawn: nothing is known about it.
      object.visible = !stats.on || !summaries[c] || !!seen[c];
      stats.loaded++; if (!object.visible) stats.hidden++;
    }
    stats.ms = performance.now() - began;
  }

  return { update, stats };
}

// The squares that are building through and through: all sixteen metres inside footprints and
// off the surveyed carriageway (a road under a podium or a bridge is open air).
function solidSquares(buildings, inRoad, left, top, wide, deep) {
  const across = wide * SIZE, ground = new Uint8Array(across * deep * SIZE), cuts = [];
  for (const { p } of buildings) {
    let low = Infinity, high = -Infinity;
    for (const [, z] of p) { low = Math.min(low, z); high = Math.max(high, z); }
    for (let row = Math.max(0, Math.floor(low) - top * SIZE); row < Math.min(deep * SIZE, Math.ceil(high) - top * SIZE); row++) {
      const z = top * SIZE + row + .5;
      cuts.length = 0;
      for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
        const [ax, az] = p[i], [bx, bz] = p[j];
        if (az > z !== bz > z) cuts.push(ax + (z - az) / (bz - az) * (bx - ax) - left * SIZE);
      }
      cuts.sort((a, b) => a - b);
      for (let i = 0; i + 1 < cuts.length; i += 2) {
        const a = Math.max(0, Math.ceil(cuts[i] - .5)), b = Math.min(across, Math.floor(cuts[i + 1] - .5) + 1);
        if (b > a) ground.fill(1, row * across + a, row * across + b);
      }
    }
  }
  const solid = new Uint8Array(wide * deep);
  for (let z = 0; z < deep; z++) for (let x = 0; x < wide; x++) {
    let all = !inRoad?.((left + x + .5) * SIZE, (top + z + .5) * SIZE);
    for (let j = 0; all && j < SIZE; j++) for (let i = 0; all && i < SIZE; i++) all = ground[(z * SIZE + j) * across + x * SIZE + i] === 1;
    if (all) solid[x + z * wide] = 1;
  }
  return solid;
}
