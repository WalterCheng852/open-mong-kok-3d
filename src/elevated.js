// Drivable elevated roads: the allow-list, deck height lookup and the deck/parapet collision pieces.
// Heights are the generated `y` profile in data/mongkok.json; nothing here invents a height.

import { capsuleIntervals } from './barrier-layout.js';

export const DECK_LAYER = 2; // m: a car higher than this is on a deck and only decks near its height bound it
export const LAYER_REACH = 3; // m: a deck counts as "this level" within this height of the car
const PIECE = 3, PARAPET_TOP = 1, PARAPET_OUT = .15, PARAPET_HALF = .15; // match the visual parapet in world.js

// `list` is data/elevated-drivable.json. Roads are flagged in place so every module sees the same set.
export function markDecks(data, list) {
  for (const i of list?.roads || []) if (data.roads[i]?.y) data.roads[i].deck = true;
  roundDeckJunctions(data);
  return data;
}

// Circular fillets are a game construction value, not surveyed bridge geometry. Apply once at
// load time so routing, road surface, kerb, parapet rendering and Rapier all consume the same line.
export function roundDeckJunctions(data) {
  if (data.deckCurves) return;
  // Photo sidecars describe the immutable source map, not the elevated runtime fillets.
  // Keep its arrays before replacing p/y; collision manifests must still verify the source hash.
  data.sourceRoads = data.roads.map(({p,w,k,y}) => ({p,w,k,y}));
  const radius = 30, sampleLength = 1; // metres; R2 requires at least 15 m
  const roads = data.roads.filter(r => r.deck), starts = new Map(), ends = new Map();
  const key = p => p.join(',');
  for (const road of roads) {
    const first = key(road.p[0]), last = key(road.p.at(-1));
    (starts.get(first) || starts.set(first, []).get(first)).push(road);
    (ends.get(last) || ends.set(last, []).get(last)).push(road);
  }
  const edits = new Map(roads.map(r => [r, { start: null, end: null }]));
  const curves = [];
  for (const [node, arrivals] of ends) {
    let incoming = arrivals, outgoing = starts.get(node) || [];
    // A fork is the same construction traversed backwards; keep its shared entry node connected.
    const reversed = incoming.length === 1 && outgoing.length > 1;
    if (reversed) {
      const reverse = road => ({...road, original:road, p:[...road.p].reverse(), y:[...road.y].reverse()});
      [incoming,outgoing] = [outgoing.map(reverse),incoming.map(reverse)];
    }
    if (outgoing.length !== 1) continue;
    const out = outgoing[0], pivot = out.p[0], after = out.p[1];
    const outLength = Math.hypot(after[0]-pivot[0],after[1]-pivot[1]);
    const v = [(after[0]-pivot[0])/outLength,(after[1]-pivot[1])/outLength];
    const joins = incoming.map(road => {
      const before = road.p.at(-2), length = Math.hypot(pivot[0]-before[0],pivot[1]-before[1]);
      const u = [(pivot[0]-before[0])/length,(pivot[1]-before[1])/length];
      return {road,length,u,angle:Math.atan2(u[0]*v[1]-u[1]*v[0],u[0]*v[0]+u[1]*v[1])};
    });
    const maxAngle = Math.max(...joins.map(j => Math.abs(j.angle)));
    if (maxAngle <= Math.PI/18) continue;
    const distance = radius*Math.tan(maxAngle/2);
    if (distance >= outLength || joins.some(j => distance >= j.length))
      throw new Error('Deck fillet does not fit adjacent source segments at '+node);
    const end = [pivot[0]+v[0]*distance,pivot[1]+v[1]*distance];
    const endY = out.y[0]+(out.y[1]-out.y[0])*distance/outLength;
    edits.get(out.original || out)[reversed?'end':'start'] = {points:[end],heights:[endY],distance};
    for (const j of joins) {
      const start = [pivot[0]-j.u[0]*distance,pivot[1]-j.u[1]*distance];
      const startY = j.road.y.at(-1)+(j.road.y.at(-2)-j.road.y.at(-1))*distance/j.length;
      if (Math.abs(j.angle)<1e-8) {
        edits.get(j.road.original || j.road)[reversed?'start':'end'] = {points:reversed?[end,start]:[start,end],heights:reversed?[endY,startY]:[startY,endY],distance};
        continue;
      }
      const r = distance/Math.tan(Math.abs(j.angle)/2), sign = Math.sign(j.angle);
      const centre = [start[0]-j.u[1]*sign*r,start[1]+j.u[0]*sign*r];
      const count = Math.max(2,Math.ceil(Math.abs(j.angle)*r/sampleLength)), points = [], heights = [];
      for (let i=0;i<=count;i++) {
        const t=i/count, a=j.angle*t, x=start[0]-centre[0], z=start[1]-centre[1];
        points.push(i===0?start:i===count?end:[centre[0]+x*Math.cos(a)-z*Math.sin(a),centre[1]+x*Math.sin(a)+z*Math.cos(a)]);
        heights.push(startY+(endY-startY)*t);
      }
      edits.get(j.road.original || j.road)[reversed?'start':'end'] = {points:reversed?[...points].reverse():points,heights:reversed?[...heights].reverse():heights,distance};
      const from = data.roads.indexOf(j.road.original || j.road), to = data.roads.indexOf(out.original || out);
      curves.push({from:reversed?to:from,to:reversed?from:to,angleDegrees:j.angle*180/Math.PI*(reversed?-1:1),radius:r,pivot,start:reversed?end:start,end:reversed?start:end,centre});
    }
  }
  for (const [road, edit] of edits) {
    if (road.p.length===2 && edit.start && edit.end && edit.start.distance+edit.end.distance>=Math.hypot(road.p[1][0]-road.p[0][0],road.p[1][1]-road.p[0][1]))
      throw new Error('Adjacent deck fillets overlap');
    if (edit.start) { road.p=[...edit.start.points,...road.p.slice(1)]; road.y=[...edit.start.heights,...road.y.slice(1)]; }
    if (edit.end) { road.p=[...road.p.slice(0,-1),...edit.end.points]; road.y=[...road.y.slice(0,-1),...edit.end.heights]; }
  }
  data.deckCurves=curves;
}

export const isDeckRoad = road => !!road?.deck;

// Height of a road's centreline at the point nearest (x, z), or 0 for a road without `y`.
export function segmentHeight(road, i, t) {
  return road.y ? road.y[i - 1] + (road.y[i] - road.y[i - 1]) * t : 0;
}

// Cut the whole box footprint, not just its midpoint: a short rail can still protrude into a merge.
function clearParapetRuns(roads, self, segment, a, b, y0, y1) {
  const cuts = [];
  for (const r of roads) {
    if (r.k === 'pedestrian') continue;
    for (let i = 1; i < r.p.length; i++) {
      if (r === self && i === segment) continue;
      const c = r.p[i - 1], d = r.p[i], radius = r.w / 2 + PARAPET_HALF;
      if (Math.max(c[0], d[0]) + radius < Math.min(a[0], b[0]) || Math.min(c[0], d[0]) - radius > Math.max(a[0], b[0]) ||
          Math.max(c[1], d[1]) + radius < Math.min(a[1], b[1]) || Math.min(c[1], d[1]) - radius > Math.max(a[1], b[1])) continue;
      for (const [lo, hi] of capsuleIntervals(a, b, c, d, radius)) {
        if (hi - lo < 1e-7) continue;
        const t = (lo + hi) / 2, x = a[0] + (b[0] - a[0]) * t, z = a[1] + (b[1] - a[1]) * t;
        const dx = d[0] - c[0], dz = d[1] - c[1];
        const along = Math.max(0, Math.min(1, ((x - c[0]) * dx + (z - c[1]) * dz) / (dx * dx + dz * dz || 1)));
        if (Math.abs(segmentHeight(r, i, along) - (y0 + (y1 - y0) * t)) < 2.5) cuts.push([lo, hi]);
      }
    }
  }
  cuts.sort((a, b) => a[0] - b[0]);
  const runs = []; let cursor = 0;
  for (const [lo, hi] of cuts) { if (lo > cursor) runs.push([cursor, lo]); cursor = Math.max(cursor, hi); }
  if (cursor < 1) runs.push([cursor, 1]);
  return runs;
}

// Scenery decks have no collider, so where a drawn low span (deck underside below roof height) stands inside the
// ground kerb a car could drive through it. Those spans get solid boxes from the ground to the parapet top.
// `rendered` is clearBridgeScenery(...).roads, `kerb` the layered kerb test.
export function sceneryBlocks(rendered, kerb, low = 4.7) {
  const out = [], hit = {};
  for (const road of rendered) {
    if (road.deck) continue;
    const parapets = [];
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    for (let i = 1; i < road.p.length; i++) {
      const a = road.p[i - 1], b = road.p[i], dx = b[0] - a[0], dz = b[1] - a[1], length = Math.hypot(dx, dz);
      if (length < .001) continue;
      const count = Math.ceil(length / PIECE), lx = dz / length, lz = -dx / length, yaw = Math.atan2(dx, dz);
      for (let k = 0; k < count; k++) {
        const t = (k + .5) / count, y = segmentHeight(road, i, t), x = a[0] + dx * t, z = a[1] + dz * t;
        if (y > low) continue;
        const half = road.w / 2 + PARAPET_OUT + PARAPET_HALF;
        if (![0, -1, 1].some(side => kerb(x + lx * half * side, z + lz * half * side, hit, 0).over <= 0)) continue;
        const top = y + PARAPET_TOP;
        parapets.push({ x, y: top / 2, z, hx: half, hy: top / 2, hz: length / count / 2 + .05, yaw });
        minX = Math.min(minX, x - half); maxX = Math.max(maxX, x + half); minZ = Math.min(minZ, z - half); maxZ = Math.max(maxZ, z + half);
      }
    }
    if (parapets.length) out.push({ road, vertices: null, indices: null, parapets, minX, minZ, maxX, maxZ });
  }
  return out;
}

// Collision pieces for every deck road: one ribbon (triangle strip, ends extended by half a width so bends
// between roads have no wedge-shaped hole) and short parapet boxes on both sides.
export function deckPieces(data, isScenery) {
  const others = data.roads.filter(r => r.deck || !isScenery(r));
  const out = [];
  for (const road of data.roads) {
    if (!road.deck) continue;
    const pts = road.p, n = pts.length, vertices = [], indices = [], parapets = [];
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < n; i++) {
      const a = pts[Math.max(i - 1, 0)], c = pts[Math.min(i + 1, n - 1)];
      const len = Math.hypot(c[0] - a[0], c[1] - a[1]) || 1, ux = (c[0] - a[0]) / len, uz = (c[1] - a[1]) / len;
      const lx = uz, lz = -ux, hw = road.w / 2;
      const ext = i === 0 ? -hw : i === n - 1 ? hw : 0, x = pts[i][0] + ux * ext, z = pts[i][1] + uz * ext;
      vertices.push(x + lx * hw, road.y[i], z + lz * hw, x - lx * hw, road.y[i], z - lz * hw);
      minX = Math.min(minX, x - hw); maxX = Math.max(maxX, x + hw); minZ = Math.min(minZ, z - hw); maxZ = Math.max(maxZ, z + hw);
      if (i) { const q = 2 * (i - 1); indices.push(q, q + 1, q + 2, q + 1, q + 3, q + 2); }
    }
    for (let i = 1; i < n; i++) {
      const a = pts[i - 1], b = pts[i], dx = b[0] - a[0], dz = b[1] - a[1], length = Math.hypot(dx, dz);
      if (length < .001) continue;
      const count = Math.ceil(length / PIECE), lx = dz / length, lz = -dx / length, yaw = Math.atan2(dx, dz);
      for (let k = 0; k < count; k++) {
        const t0 = k / count, t1 = (k + 1) / count;
        const y0 = segmentHeight(road, i, t0), y1 = segmentHeight(road, i, t1);
        for (const side of [1, -1]) {
          const off = road.w / 2 + PARAPET_OUT;
          const start = [a[0] + dx * t0 + lx * off * side, a[1] + dz * t0 + lz * off * side];
          const end = [a[0] + dx * t1 + lx * off * side, a[1] + dz * t1 + lz * off * side];
          for (const [lo, hi] of clearParapetRuns(others, road, i, start, end, y0, y1)) {
            const span = length / count * (hi - lo);
            if (span < .02) continue;
            const t = (lo + hi) / 2, x = start[0] + (end[0] - start[0]) * t, z = start[1] + (end[1] - start[1]) * t;
            const deckY0 = y0 + (y1 - y0) * lo, deckY1 = y0 + (y1 - y0) * hi;
            const top = Math.max(deckY0, deckY1) + PARAPET_TOP, bottom = Math.min(deckY0, deckY1) < 2.5 ? -.2 : Math.min(deckY0, deckY1) - 1.2;
            parapets.push({ x, y: (top + bottom) / 2, z, hx: PARAPET_HALF, hy: (top - bottom) / 2, hz: span / 2, yaw, deckY0, deckY1 });
          }
        }
      }
    }
    out.push({ road, vertices: new Float32Array(vertices), indices: new Uint32Array(indices), parapets, minX, minZ, maxX, maxZ });
  }
  return out;
}
