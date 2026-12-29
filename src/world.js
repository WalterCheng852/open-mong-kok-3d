// Mong Kok from OpenStreetMap: extruded buildings with a procedural facade,
// road ribbons with wet-surface highlights and street lamps.
import { geometryCollisionCells } from './mesh-collision.js';
import * as THREE from 'three';
import { roadName } from './locale.js';
import { clearBridgeScenery } from './bridge-clearance.js';
import { DECK_LAYER, LAYER_REACH, segmentHeight, deckPieces } from './elevated.js';
import { buildStreetSurfaceField, INSIDE_METRES, VERGE_METRES } from './street-surface.js';
import { createBridgeFixtureClearance, createRoadsideClearance, ribbonPoint, roadsideSite } from './road-ribbon.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { kerbCorners } from './kerbs.js';
import { triangulate } from './hyd-pavement.js';
import { groundTexture } from './ground-texture.js';
import { undersideTone } from './underside.js';
import { createSunShade } from './sun-shade.js';
import {
  attribute, uv, vec2, vec3, float, floor, fract, step, smoothstep, mix, sin, dot, abs, min, max, fwidth,
  normalWorld, positionWorld, texture, uniform,
} from 'three/tsl';

export const night = uniform(1); // 1 = night, 0 = day
export const overcast = uniform(0); // 0 = clear sky, 1 = rain cloud; dims the sun and greys the sky
export const wet = uniform(1); // 0 = dry road, 1 = wet; main.js follows the surface water

export const roadClearance = data => createRoadsideClearance(data, createSpatialGrid, isSceneryRoad);
export const bridgeFixtureClearance = (data, roads = clearBridgeScenery(data.roads).roads) =>
  createBridgeFixtureClearance(roads, createSpatialGrid);

export function fixtureClearance(data, hit = createCollider(buildFootprints(data))) {
  const clearOfRoad = roadClearance(data);
  return (x, z) => clearOfRoad(x, z) && !hit(x, z) && !data.pavement?.inRoad(x, z);
}

const FLOOR_M = 3.2;
const h01 = (n) => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
const rand = (p) => fract(sin(dot(p, vec2(12.9898, 78.233))).mul(43758.5453));
const between = (x, a, b) => step(a, x).mul(step(x, b));

const PAVING_TINT = vec3(1.12, 1.04, .94); // warm concrete, so the footway never reads as more road
const ROAD_RANK = {
  pedestrian: 0, service: 1, living_street: 1, residential: 2, unclassified: 2,
  tertiary: 3, tertiary_link: 3, secondary: 4, secondary_link: 4,
  primary: 5, primary_link: 5, trunk: 5, trunk_link: 5,
};

// Spatial queries share one 40 m grid across world labels, routes and both maps.
export function mapBounds(data) {
  const bounds = { minX: Infinity, minZ: Infinity, maxX: -Infinity, maxZ: -Infinity };
  for (const item of data.buildings.length ? data.buildings : data.roads) for (const [x, z] of item.p) {
    bounds.minX = Math.min(bounds.minX, x); bounds.maxX = Math.max(bounds.maxX, x);
    bounds.minZ = Math.min(bounds.minZ, z); bounds.maxZ = Math.max(bounds.maxZ, z);
  }
  return bounds;
}

export function createSpatialGrid(items, box, size = 40) {
  const cells = new Map(), seen = new Uint32Array(items.length);
  let serial = 0, minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  items.forEach((item, id) => {
    const b = box(item), x0 = Math.floor(b.minX / size), x1 = Math.floor(b.maxX / size);
    const z0 = Math.floor(b.minZ / size), z1 = Math.floor(b.maxZ / size);
    minX = Math.min(minX, x0); maxX = Math.max(maxX, x1); minZ = Math.min(minZ, z0); maxZ = Math.max(maxZ, z1);
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
      const key = x + ',' + z;
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(id);
    }
  });
  function nextQuery() { if (++serial > 0xffffffff) { seen.fill(0); serial = 1; } }
  return {
    nearest(x, z, distance) {
      if (!items.length) return -1;
      nextQuery();
      const cx = Math.floor(x / size), cz = Math.floor(z / size);
      const limit = Math.max(Math.abs(cx - minX), Math.abs(cx - maxX), Math.abs(cz - minZ), Math.abs(cz - maxZ), 1);
      let best = Infinity, at = -1;
      for (let radius = 1; radius <= limit; radius++) {
        for (let gx = Math.max(minX, cx - radius); gx <= Math.min(maxX, cx + radius); gx++) {
          for (let gz = Math.max(minZ, cz - radius); gz <= Math.min(maxZ, cz + radius); gz++) {
            if (radius > 1 && Math.abs(gx - cx) < radius && Math.abs(gz - cz) < radius) continue;
            const cell = cells.get(gx + ',' + gz);
            if (!cell) continue;
            for (const id of cell) {
              if (seen[id] === serial) continue;
              seen[id] = serial;
              const d = distance(items[id], x, z);
              if (d < best || (d === best && d < Infinity && id < at)) { best = d; at = id; }
            }
          }
        }
        const edge = Math.min(x - (cx - radius) * size, (cx + radius + 1) * size - x,
          z - (cz - radius) * size, (cz + radius + 1) * size - z);
        // A non-empty 3x3 alone does not prove nearest: an unseen cell can still beat a corner candidate.
        if (best < edge * edge) break;
      }
      return at;
    },
    range(x0, z0, x1, z1) {
      nextQuery(); const found = [];
      for (let x = Math.max(minX, Math.floor(x0 / size)); x <= Math.min(maxX, Math.floor(x1 / size)); x++) {
        for (let z = Math.max(minZ, Math.floor(z0 / size)); z <= Math.min(maxZ, Math.floor(z1 / size)); z++) {
          for (const id of cells.get(x + ',' + z) || []) {
            if (seen[id] === serial) continue;
            seen[id] = serial;
            const b = box(items[id]);
            if (b.maxX >= x0 && b.minX <= x1 && b.maxZ >= z0 && b.minZ <= z1) found.push(id);
          }
        }
      }
      return found.sort((a, b) => a - b);
    },
  };
}

export const pointBounds = p => ({ minX: p.x, maxX: p.x, minZ: p.z, maxZ: p.z });
export const pointDistance = (p, x, z) => (p.x - x) ** 2 + (p.z - z) ** 2;
export function segmentDistance(segment, x, z) {
  const { ax, az, dx, dz, length2 } = segment;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (length2 || 1)));
  return (x - ax - t * dx) ** 2 + (z - az - t * dz) ** 2;
}
const roadIndexes = new WeakMap();
export function roadIndex(data) {
  if (roadIndexes.has(data)) return roadIndexes.get(data);
  const segments = [];
  for (const road of data.roads) for (let i = 1; i < road.p.length; i++) {
    const [ax, az] = road.p[i - 1], [bx, bz] = road.p[i], dx = bx - ax, dz = bz - az, pad = road.w / 2;
    segments.push({ road, i, ax, az, dx, dz, length2: dx * dx + dz * dz,
      minX: Math.min(ax, bx) - pad, maxX: Math.max(ax, bx) + pad, minZ: Math.min(az, bz) - pad, maxZ: Math.max(az, bz) + pad });
  }
  const grid = createSpatialGrid(segments, s => s);
  const index = { grid, segments, visible(x0, z0, x1, z1) {
    const roads = new Set();
    for (const id of grid.range(x0, z0, x1, z1)) roads.add(segments[id].road);
    return [...roads];
  } };
  roadIndexes.set(data, index); return index;
}

// ---------------------------------------------------------------- buildings

export function buildFootprints(data) {
  const out = [];
  data.buildings.forEach((b, i) => {
    let pts = b.p, area = 0;
    for (let k = 0; k < pts.length; k++) {
      const a = pts[k], c = pts[(k + 1) % pts.length];
      area += a[0] * c[1] - c[0] * a[1];
    }
    area /= 2;
    if (Math.abs(area) < 4) return;
    if (area > 0) pts = [...pts].reverse(); // normalise winding so (-dz, dx) points outward
    const seed = h01(i + 1);
    const h = b.h ?? (Math.abs(area) < 80 ? 7 : 14 + seed * 30);
    out.push({ pts, h, seed, bi: i });
  });
  return out.filter(spansRoad(data));
}

// The map holds podiums, stations and flyover decks as building outlines that lie across carriageways.
// Extruded to the ground they were walls nobody could see a reason for, so an outline that a road runs
// through (not one whose corner merely touches the kerb) is neither drawn nor collided with.
const THROUGH_ROADS = new Set(['primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'primary_link', 'secondary_link', 'tertiary_link', 'trunk', 'trunk_link']);
const THROUGH_SAMPLES = 6; // 2 m apart on five lines across the carriageway
function spansRoad(data) {
  const cell = 50, grid = new Map(), points = [];
  for (const r of data.roads) {
    if (!THROUGH_ROADS.has(r.k)) continue;
    const half = r.w / 2 - .8;
    for (let i = 1; i < r.p.length; i++) {
      const a = r.p[i - 1], c = r.p[i], length = Math.hypot(c[0] - a[0], c[1] - a[1]);
      if (length < .01) continue;
      const dx = (c[0] - a[0]) / length, dz = (c[1] - a[1]) / length;
      for (let t = 0; t <= length; t += 2) for (const off of [-half, -half / 2, 0, half / 2, half]) {
        const x = a[0] + dx * t + dz * off, z = a[1] + dz * t - dx * off, key = Math.floor(x / cell) + ',' + Math.floor(z / cell);
        (grid.get(key) || grid.set(key, []).get(key)).push(points.length); points.push(x, z);
      }
    }
  }
  return ({ pts }) => {
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity, count = 0;
    for (const [x, z] of pts) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); }
    for (let cx = Math.floor(minX / cell); cx <= Math.floor(maxX / cell); cx++) for (let cz = Math.floor(minZ / cell); cz <= Math.floor(maxZ / cell); cz++) {
      for (const at of grid.get(cx + ',' + cz) || []) {
        const x = points[at], z = points[at + 1];
        if (x < minX || x > maxX || z < minZ || z > maxZ) continue;
        let inside = false;
        for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
          if ((pts[i][1] > z) !== (pts[j][1] > z) && x < (pts[j][0] - pts[i][0]) * (z - pts[i][1]) / (pts[j][1] - pts[i][1]) + pts[i][0]) inside = !inside;
        }
        if (inside && ++count >= THROUGH_SAMPLES) return false;
      }
    }
    return true;
  };
}

function facadeMaterial() {
  const seed = attribute('seed', 'float');
  const wall = attribute('wall', 'float');
  const p = uv(); // x = metres along the wall, y = metres above ground

  const cellW = rand(vec2(seed, 1.37)).mul(1.0).add(1.6);
  const g = p.div(vec2(cellW, FLOOR_M));
  const id = floor(g), f = fract(g);
  const upper = step(4.5, p.y);

  const mullion = abs(f.x.sub(0.5)).step(0.025).oneMinus(); // 0 on the centre bar
  // Windows smaller than a pixel or so would break up into dots: far off, a wall shows their average instead.
  const spread = fwidth(g), far = smoothstep(.22, .7, max(spread.x, spread.y));
  const win = mix(between(f.x, 0.2, 0.8).mul(between(f.y, 0.34, 0.8)).mul(mullion), float(.26), far).mul(upper);
  const aircon = between(f.x, 0.62, 0.82).mul(between(f.y, 0.12, 0.25)).mul(upper)
    .mul(step(0.45, rand(id.add(seed.mul(5.3))))).mul(far.oneMinus());

  const r = rand(id.add(seed.mul(91.7)));
  const litShare = rand(vec2(seed, 4.4)).mul(0.3).add(0.55); // each block keeps 15-45% of rooms lit
  const lit = step(litShare, r);
  const tint = mix(vec3(1.0, 0.72, 0.42), vec3(0.72, 0.86, 1.0), step(0.72, rand(id.mul(1.7).add(seed.mul(13.1)))));
  const windowGlow = tint.mul(rand(id.add(seed.mul(3.9))).mul(0.55).add(0.2)).mul(win).mul(lit);

  // Lit shop windows only: the only neon is the sourced reconstruction in src/neon.js.
  const shopX = p.x.div(5.0);
  const shopRand = rand(vec2(floor(shopX), seed.mul(7.0)));
  const shopHue = sin(shopRand.mul(6.283).add(vec3(0.0, 2.1, 4.2))).mul(0.5).add(0.5);
  const shopOpen = step(0.25, shopRand).mul(between(fract(shopX), 0.05, 0.95));
  const shopWindow = between(p.y, 0.5, 3.4).mul(shopOpen);
  const shopGlow = mix(vec3(1.0, 0.9, 0.75), shopHue, 0.35).mul(shopWindow).mul(0.45)
    .mul(rand(floor(p.mul(vec2(2.0, 1.2))).add(seed)).mul(0.6).add(0.5));

  const tone = rand(vec2(seed, 2.71));
  const paint = mix(vec3(0.34, 0.33, 0.32), vec3(0.50, 0.42, 0.38), tone);
  const pastel = mix(paint, vec3(0.36, 0.44, 0.40), step(0.8, rand(vec2(seed, 9.1))));
  const streak = mix(rand(vec2(id.x, seed)), float(.5), far).mul(0.22).add(0.78);
  let color = pastel.mul(streak);
  color = mix(color, vec3(0.03, 0.045, 0.06), win);
  color = mix(color, vec3(0.5, 0.5, 0.48), aircon);
  color = mix(color, vec3(0.05, 0.05, 0.06), shopWindow);
  // Roofs: weathered concrete in the day, each its own shade with stained patches; near black at night.
  const stain = rand(floor(positionWorld.xz.div(3.5)).add(seed)).mul(.16).add(.92);
  color = mix(mix(vec3(.25, .24, .225).mul(tone.mul(.5).add(.75)).mul(stain), vec3(0.1, 0.1, 0.11), night), color, wall);

  const mat = new THREE.MeshStandardNodeMaterial();
  mat.colorNode = color;
  mat.emissiveNode = windowGlow.mul(.3).add(shopGlow).mul(wall).mul(night.mul(0.92).add(0.08));
  mat.roughnessNode = mix(float(0.9), float(0.25), win.add(shopWindow).clamp(0, 1));
  mat.metalness = 0;
  return mat;
}

// The gaps worth drawing: not a sliver under 2 m thick (a wall outline, not a house), and of outlines the map stacks on
// one spot only the tallest, or their walls flicker through each other.
function standing(ids = [], buildings) {
  const size = p => p.reduce((s, q, k) => { const c = p[(k + 1) % p.length]; s[0] += (q[0] * c[1] - c[0] * q[1]) / 2; s[1] += Math.hypot(c[0] - q[0], c[1] - q[1]); return s; }, [0, 0]);
  const inside = ([x, z], p) => { let hit = false; for (let i = 0, j = p.length - 1; i < p.length; j = i++) if ((p[i][1] > z) !== (p[j][1] > z) && x < (p[j][0] - p[i][0]) * (z - p[i][1]) / (p[j][1] - p[i][1]) + p[i][0]) hit = !hit; return hit; };
  const wide = ids.filter(id => { const [area, round] = size(buildings[id].p); return Math.abs(area) * 2 / round >= 2; });
  const middle = p => [p.reduce((s, q) => s + q[0], 0) / p.length, p.reduce((s, q) => s + q[1], 0) / p.length], tall = id => buildings[id].h ?? 0;
  const covers = (big, id) => { const p = buildings[id].p, m = middle(p); return p.every(q => inside([q[0] + (m[0] - q[0]) * .15, q[1] + (m[1] - q[1]) * .15], buildings[big].p)); };
  return new Set(wide.filter(id => !wide.some(other => other !== id && (tall(other) > tall(id) || (tall(other) === tall(id) && other < id)) && covers(other, id))));
}

// A building the survey has no model of stands between photographed neighbours for good, so nothing is drawn on it that
// nobody saw: plain weathered render, a joint at every floor, streaks and a dirty foot.
function plainMaterial() {
  const seed = attribute('seed', 'float'), wall = attribute('wall', 'float'), p = uv(), grain = groundTexture();
  const g = p.div(vec2(3.6, FLOOR_M)), blur = fwidth(g).max(1e-4), f = fract(g), rim = min(f, f.oneMinus());
  const joint = smoothstep(0, blur.x.add(.006), rim.x).min(smoothstep(0, blur.y.add(.008), rim.y));
  const seen = smoothstep(.12, .4, max(blur.x, blur.y)).oneMinus();
  const streaks = texture(grain, vec2(p.x.div(7), p.y.div(46))).b.mul(.5).add(.75), foot = smoothstep(0, 1.4, p.y).mul(.25).add(.75);
  const tone = mix(vec3(.38, .372, .355), vec3(.50, .48, .445), rand(vec2(seed, 2.71)));
  const face = tone.mul(streaks).mul(foot).mul(mix(float(1), joint.mul(.22).add(.78), seen));
  const roof = vec3(.24, .235, .22).mul(texture(grain, positionWorld.xz.div(9)).b.mul(.4).add(.8));
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: .92, metalness: 0 });
  mat.colorNode = mix(roof, face, wall).mul(night.mul(-.45).add(1));
  return mat;
}

function createBuildings(footprints, material, skirts = []) {
  const pos = [], nor = [], uvs = [], seed = [], wall = [], index = [];
  for (const { pts, h, seed: s } of footprints) {
    let u = 0;
    for (let k = 0; k < pts.length; k++) {
      const a = pts[k], c = pts[(k + 1) % pts.length];
      const dx = c[0] - a[0], dz = c[1] - a[1], len = Math.hypot(dx, dz);
      if (len < 0.05) continue;
      const nx = -dz / len, nz = dx / len, base = pos.length / 3;
      pos.push(a[0], 0, a[1], c[0], 0, c[1], c[0], h, c[1], a[0], h, a[1]);
      uvs.push(u, 0, u + len, 0, u + len, h, u, h);
      for (let j = 0; j < 4; j++) { nor.push(nx, 0, nz); seed.push(s); wall.push(1); }
      index.push(base, base + 1, base + 2, base, base + 2, base + 3);
      u += len;
    }
    const base = pos.length / 3;
    for (const q of pts) { pos.push(q[0], h, q[1]); nor.push(0, 1, 0); uvs.push(0, 0); seed.push(s); wall.push(0); }
    for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(pts.map((q) => new THREE.Vector2(q[0], q[1])), [])) {
      const e1x = pts[b][0] - pts[a][0], e1z = pts[b][1] - pts[a][1];
      const e2x = pts[c][0] - pts[a][0], e2z = pts[c][1] - pts[a][1];
      if (e1z * e2x - e1x * e2z > 0) index.push(base + a, base + b, base + c);
      else index.push(base + a, base + c, base + b);
    }
  }
  // From the foot of a hanging photo wall straight down to the ground, seen from either side.
  for (const [ax, ay, az, bx, by, bz] of skirts) {
    const length = Math.hypot(bx - ax, bz - az), nx = -(bz - az) / length, nz = (bx - ax) / length, start = ax * nz - az * nx;
    for (const side of [1, -1]) {
      const base = pos.length / 3;
      pos.push(ax, 0, az, bx, 0, bz, bx, by + .05, bz, ax, ay + .05, az);
      uvs.push(start, 0, start + length, 0, start + length, by, start, ay);
      for (let j = 0; j < 4; j++) { nor.push(nx * side, 0, nz * side); seed.push(.5); wall.push(1); }
      if (side > 0) index.push(base, base + 1, base + 2, base, base + 2, base + 3); else index.push(base, base + 2, base + 1, base, base + 3, base + 2);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('seed', new THREE.Float32BufferAttribute(seed, 1));
  geo.setAttribute('wall', new THREE.Float32BufferAttribute(wall, 1));
  geo.setIndex(index);
  return new THREE.Mesh(geo, material);
}

// -------------------------------------------------------------------- roads

function createGroundAndRoads(data) {
  const group = new THREE.Group();

  const grainMap = groundTexture(), at = positionWorld.xz;
  // The same tile at three unrelated sizes, so its repeat is never seen.
  const stones = texture(grainMap, at.div(1.7)).r, seams = texture(grainMap, at.div(23)).g, wear = texture(grainMap, at.yx.div(41)).b;
  const puddle = smoothstep(.42, .62, wear);

  const pos = [], uvs = [], lane = [], index = [], carriageways = [];
  const pavement = data.pavement;
  // Surveyed footway first: within this one draw (no depth writes) later triangles cover earlier ones.
  const flatTriangle = (lanes, y) => (a, b, c) => {
    const q = pos.length / 3;
    pos.push(a.x, y, a.y, b.x, y, b.y, c.x, y, c.y);
    uvs.push(0, 0, 0, 0, 0, 0);
    lane.push(6, lanes, 6, lanes, 6, lanes);
    index.push(q, q + 1, q + 2);
  };
  if (pavement) triangulate(pavement.foot, flatTriangle(0, .03));
  // An OSM ribbon the survey already covers is not drawn: its estimated width would spill over real kerbs.
  const surveyed = r => {
    if (!pavement) return false;
    let inside = 0, total = 0;
    for (let i = 1; i < r.p.length; i++) {
      const a = r.p[i - 1], b = r.p[i], steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 4));
      for (let k = 0; k < steps; k++, total++) {
        const x = a[0] + (b[0] - a[0]) * k / steps, z = a[1] + (b[1] - a[1]) * k / steps;
        if (pavement.inRoad(x, z) || (r.k === 'pedestrian' && pavement.inFoot(x, z))) inside++;
      }
    }
    return inside >= .6 * total;
  };
  const roads = [...data.roads].sort((a, b) => ROAD_RANK[a.k] - ROAD_RANK[b.k]);
  for (const r of roads) {
    if (isSceneryRoad(r) || surveyed(r)) continue;
    const pts = r.p, base = pos.length / 3;
    const lanes = r.k === 'pedestrian' ? 0 : r.k === 'service' ? 1 : r.l;
    let v = 0;
    for (let i = 0; i < pts.length; i++) {
      const [ax, az, bx, bz] = ribbonPoint(r, i);
      if (i > 0) v += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      const hw = r.w / 2;
      pos.push(ax, 0.03, az, bx, 0.03, bz);
      uvs.push(hw, v, -hw, v);
      lane.push(r.w, lanes, r.w, lanes);
      if (i > 0) {
        const q = base + 2 * (i - 1);
        index.push(q, q + 1, q + 2, q + 1, q + 3, q + 2);
        if (lanes > 0) carriageways.push(q * 3);
      }
    }
  }
  // Fill each rounded kerb corner with carriageway, out to the kerb arc, as a fan of quads from the square corner.
  // Being a carriageway, the fill also moves the street-edge field (and its painted kerb band) onto the arc.
  for (const { A, P, points } of kerbCorners(data).list) {
    for (let k = 1; k < points.length; k++) {
      // Match the ribbons' winding (their B-C-D triangle has a negative x/z cross) so the fill faces up.
      const q = pos.length / 3;
      let a = points[k - 1], b = points[k];
      if ((b[0] - a[0]) * (P[1] - a[1]) - (b[1] - a[1]) * (P[0] - a[0]) > 0) [a, b] = [b, a];
      pos.push(P[0], 0.03, P[1], a[0], 0.03, a[1], P[0], 0.03, P[1], b[0], 0.03, b[1]);
      uvs.push(0, 0, 0, 0, 0, 0, 0, 0);
      lane.push(A.w, 1, A.w, 1, A.w, 1, A.w, 1);
      index.push(q, q + 1, q + 2, q + 1, q + 3, q + 2);
      carriageways.push(q * 3);
    }
  }
  // The street-edge field reads quads (A, B, D, C, two triangles): a survey triangle abc goes in as a, b, a, c.
  const fieldPos = [], fieldQuads = [];
  for (const start of carriageways) { fieldQuads.push(fieldPos.length); fieldPos.push(...pos.slice(start, start + 12)); }
  if (pavement) {
    const roadStart = index.length;
    triangulate(pavement.road, flatTriangle(1, .03));
    for (let k = roadStart; k < index.length; k += 3) {
      const [a, b, c] = [index[k], index[k + 1], index[k + 2]].map(v => pos.slice(v * 3, v * 3 + 3));
      fieldQuads.push(fieldPos.length); fieldPos.push(...a, ...b, ...a, ...c);
    }
  }
  const flatGeometry = (pos, uvs, lane, index) => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(pos.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute('lane', new THREE.Float32BufferAttribute(lane, 2));
    geo.setIndex(index);
    return geo;
  };

  const n = attribute('lane', 'vec2').y;
  const drivable = step(0.5, n);
  const grain = wear.mul(.5).add(.75);
  const paving = vec3(0.085, 0.082, 0.078).mul(rand(floor(positionWorld.xz.mul(1.6))).mul(0.25).add(0.85));
  // Footway block paving: 200 x 100 mm blocks in stretcher bond, mostly grey with some red-brown, in the manner
  // of Hong Kong footways (a game look, not a surveyed pattern). Joints fade out once a block is a few pixels wide.
  const brick = positionWorld.xz.div(vec2(.2, .1)), course = floor(brick.y), along = brick.x.add(course.mul(.5));
  const block = vec2(floor(along), course), shade = rand(block);
  const blockColour = mix(vec3(.165, .16, .152), vec3(.18, .112, .092), step(.74, rand(block.add(17.3)))).mul(shade.mul(.24).add(.84));
  const joint = min(min(fract(along), fract(along).oneMinus()).mul(.2), min(fract(brick.y), fract(brick.y).oneMinus()).mul(.1));
  const blur = max(fwidth(positionWorld.x), fwidth(positionWorld.z));
  const blocks = mix(vec3(.09, .085, .08), blockColour, smoothstep(.004, blur.mul(.5).add(.008), joint));
  const slabs = mix(blocks, vec3(.160, .141, .130).mul(rand(floor(positionWorld.xz.div(vec2(.8, .4)))).sub(.5).mul(smoothstep(.12, .3, blur).oneMinus()).mul(.22).add(1)), smoothstep(.035, .11, blur)).mul(PAVING_TINT).mul(grain.mul(1.1)).mul(stones.mul(.3).add(.86));
  // Asphalt: neutral grey with fine aggregate (faded out before it can shimmer), broad resurfacing patches and the
  // darker, smoother wheel tracks worn into every lane (lane centre +-0.5-1.1 m, from the ribbon's lateral uv).
  const laneWidth = attribute('lane', 'vec2').x.div(max(n, 1));
  const fromCentre = fract(uv().x.add(attribute('lane', 'vec2').x.mul(.5)).div(laneWidth)).sub(.5).mul(laneWidth).abs();
  const tracks = smoothstep(.4, .6, fromCentre).mul(smoothstep(1.2, 1, fromCentre));
  const dryness = float(1).sub(wet.mul(.42));
  // Utility trenches: Hong Kong carriageways are a quilt of reinstated strips, each its own shade with a tarred edge.
  // One strip at most per 7 x 13 m tile, lined up with the district's own street grid (3 degrees off north), on a third of the tiles (a game look, not a survey).
  const turned = vec2(at.x.mul(.9986).add(at.y.mul(.0523)), at.y.mul(.9986).sub(at.x.mul(.0523))).div(vec2(7, 13)), plot = floor(turned), within = fract(turned);
  const lot = vec2(rand(plot.add(3.1)), rand(plot.add(9.7))), size = vec2(rand(plot.add(5.3)).mul(.16).add(.07), rand(plot.add(1.9)).mul(.22).add(.14));
  const edge = abs(within.sub(lot.mul(.4).add(.3))).sub(size).mul(vec2(7, 13)), beyond = max(edge.x, edge.y);
  const patched = step(.66, rand(plot.add(21.7))), soft = blur.mul(.7).add(.015);
  const trench = smoothstep(soft, soft.negate(), beyond).mul(patched), tar = smoothstep(soft.add(.05), .02, abs(beyond)).mul(patched);
  const shadeOfPatch = mix(float(1), rand(plot.add(13.3)).mul(.42).add(.68), trench).mul(tar.mul(-.38).add(1));
  const asphalt = mix(vec3(.122, .120, .116), vec3(.092, .090, .088), night).mul(dryness).mul(wear.mul(1.0).add(.48)).mul(stones.mul(1.15).add(.45))
    .mul(seams.mul(.55).add(.45)).mul(tracks.mul(-.12).add(1)).mul(shadeOfPatch);
  // Roads sit over the pavement by render order to avoid z-fighting at junctions.
  const roadMaterial = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide, depthWrite: false });
  const roughness = mix(mix(.65, .78, night), mix(.12, .48, night), puddle.mul(wet));
  roadMaterial.colorNode = mix(slabs, asphalt, drivable);
  // Shop windows and signs keep a little light on every road; the street lamps themselves are in lamp-light.js.
  roadMaterial.emissiveNode = roadMaterial.colorNode.mul(vec3(1, .8, .6)).mul(night).mul(.05);
  roadMaterial.roughnessNode = mix(.94, roughness, drivable);

  const field = buildStreetSurfaceField(fieldPos, fieldQuads);
  const edges = new THREE.DataTexture(field.pixels, field.width, field.height, THREE.RedFormat);
  edges.name = 'street-edges';
  edges.minFilter = edges.magFilter = THREE.LinearFilter;
  edges.needsUpdate = true;
  const fieldUV = positionWorld.xz.sub(vec2(field.x0, field.z0))
    .div(vec2(field.width * field.metres, field.height * field.metres));
  const verge = texture(edges, fieldUV).r.mul(INSIDE_METRES + VERGE_METRES).sub(INSIDE_METRES);
  const footway = smoothstep(-.5, -.10, verge).mul(float(1).sub(smoothstep(5.5, VERGE_METRES, verge)));
  // Paint the edge on the exposed ground, with the asphalt ribbon hiding the covered side.
  const kerb = float(1).sub(smoothstep(.24, .43, verge));
  const kerbColour = mix(vec3(.135, .132, .124), vec3(.29, .285, .264), smoothstep(-.12, .08, verge));
  const groundMaterial = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide, depthWrite: false });
  groundMaterial.colorNode = mix(paving.mul(grain), mix(slabs, kerbColour, kerb), footway);
  groundMaterial.roughnessNode = mix(roughness, .94, footway);

  const bounds = mapBounds(data), x0 = bounds.minX - 400, x1 = bounds.maxX + 400, z0 = bounds.minZ - 400, z1 = bounds.maxZ + 400;
  const ground = new THREE.Mesh(flatGeometry(
    [x0, 0, z0, x0, 0, z1, x1, 0, z1, x1, 0, z0], [0, 0, 0, 0, 0, 0, 0, 0], [10, 0, 10, 0, 10, 0, 10, 0], [0, 1, 2, 0, 2, 3]), groundMaterial);
  ground.renderOrder = -2;
  const mesh = new THREE.Mesh(flatGeometry(pos, uvs, lane, index), roadMaterial);
  mesh.renderOrder = -1;
  group.add(ground, mesh);
  const bridgePos = [], bridgeUv = [], bridgeLane = [], bridgeIndex = [], concrete = [], steel = [];
  const sceneryGeometry = [], sceneryIndex = []; let sceneryCollision = false;
  const bridgeMatrix = new THREE.Matrix4(), bridgeRotation = new THREE.Quaternion(), bridgeScale = new THREE.Vector3(), bridgeCentre = new THREE.Vector3();
  const bridgeUp = new THREE.Vector3(0, 1, 0), bridgeDirection = new THREE.Vector3();
  const baseBox = new THREE.BoxGeometry(1, 1, 1), basePier = new THREE.CylinderGeometry(.8, .8, 1, 8), baseRail = new THREE.CylinderGeometry(.045, .045, 1, 6);
  function structure(target, geometry, x, y, z, sx, sy, sz, dx = 0, dy = 0, dz = 1, tube = false) {
    if (tube) bridgeRotation.setFromUnitVectors(bridgeUp, bridgeDirection.set(dx, dy, dz).normalize());
    else bridgeRotation.setFromEuler(new THREE.Euler(-Math.atan2(dy, Math.hypot(dx, dz)), Math.atan2(dx, dz), 0, 'YXZ'));
    bridgeMatrix.compose(bridgeCentre.set(x, y, z), bridgeRotation, bridgeScale.set(sx, sy, sz));
    const g = geometry.clone().applyMatrix4(bridgeMatrix); target.push(g);
    if (sceneryCollision) sceneryGeometry.push(g);
  }
  const groundRoads = roads.filter(r => !isSceneryRoad(r));
  const onGroundRoad = (x, z) => groundRoads.some(r => r.p.some((b, i) => {
    if (!i) return false;
    const a = r.p[i - 1], dx = b[0] - a[0], dz = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz || 1)));
    return Math.hypot(x - a[0] - t * dx, z - a[1] - t * dz) < r.w / 2 + .8;
  }));
  const bridgeScenery = clearBridgeScenery(roads);
  group.userData.bridgeClearance = { omittedMetres: bridgeScenery.omittedMetres };
  for (const r of bridgeScenery.roads) {
    sceneryCollision = !r.deck;
    let travel = 0, nextPier = 14; const base = bridgePos.length / 3;
    for (let i = 0; i < r.p.length; i++) {
      const p = r.p[i], [ax, az, bx, bz] = ribbonPoint(r, i), half = r.w / 2;
      if (i) travel += Math.hypot(p[0] - r.p[i - 1][0], p[1] - r.p[i - 1][1]);
      bridgePos.push(ax, r.y[i] + .03, az, bx, r.y[i] + .03, bz);
      bridgeUv.push(half, travel, -half, travel);
      bridgeLane.push(r.w, r.l, r.w, r.l);
      if (i) { const q = base + 2 * (i - 1); bridgeIndex.push(q, q + 1, q + 2, q + 1, q + 3, q + 2); if (sceneryCollision) sceneryIndex.push(q, q + 1, q + 2, q + 1, q + 3, q + 2); }
    }
    travel = 0;
    for (let i = 1; i < r.p.length; i++) {
      const a = r.p[i - 1], b = r.p[i], dx = b[0] - a[0], dz = b[1] - a[1], dy = r.y[i] - r.y[i - 1], length = Math.hypot(dx, dz);
      if (length < .001) continue;
      const x = (a[0] + b[0]) / 2, z = (a[1] + b[1]) / 2, y = (r.y[i] + r.y[i - 1]) / 2, slopeLength = Math.hypot(length, dy);
      structure(concrete, baseBox, x, y - .6, z, r.w, 1.2, slopeLength, dx, dy, dz);
      if (!r.deck) for (const side of [-1, 1]) {
        const px = x + dz / length * (r.w / 2 + .15) * side, pz = z - dx / length * (r.w / 2 + .15) * side;
        structure(concrete, baseBox, px, y < 2.5 ? (y + 1) / 2 : y + .5, pz, .3, y < 2.5 ? y + 1 : 1, slopeLength, dx, dy, dz);
        structure(steel, baseRail, px, y + 1.08, pz, 1, slopeLength, 1, dx, dy, dz, true);
      }
      for (; nextPier <= travel + length; nextPier += 28) {
        const t = (nextPier - travel) / length, height = r.y[i - 1] + t * dy;
        if (height < 2.5) continue;
        for (const side of [-1, 1]) {
          const px = a[0] + dx * t + dz / length * r.w * .3 * side, pz = a[1] + dz * t - dx / length * r.w * .3 * side;
          if (!onGroundRoad(px, pz)) structure(concrete, basePier, px, (height - 1.2) / 2, pz, 1, height - 1.2, 1);
        }
      }
      travel += length;
    }
  }
  // Whitelisted merge openings use the exact same trimmed rail spans as physics.
  sceneryCollision = false;
  for (const piece of deckPieces(data, isSceneryRoad)) for (const p of piece.parapets) {
    const dx = Math.sin(p.yaw) * p.hz * 2, dz = Math.cos(p.yaw) * p.hz * 2;
    const dy = p.deckY1 - p.deckY0, y = (p.deckY0 + p.deckY1) / 2, length = Math.hypot(p.hz * 2, dy);
    structure(concrete, baseBox, p.x, y < 2.5 ? (y + 1) / 2 : y + .5, p.z, .3, y < 2.5 ? y + 1 : 1, length, dx, dy, dz);
    structure(steel, baseRail, p.x, y + 1.08, p.z, 1, length, 1, dx, dy, dz, true);
  }
  // Ground roads write no depth because they lie in order on the plane. A deck stands in the city: without depth the
  // concrete slab 3 cm below was painted over its asphalt.
  const deckMaterial = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide });
  for (const node of ['colorNode', 'emissiveNode', 'roughnessNode', 'normalNode']) deckMaterial[node] = roadMaterial[node];
  const bridge = new THREE.Mesh(flatGeometry(bridgePos, bridgeUv, bridgeLane, bridgeIndex), deckMaterial);
  bridge.name = 'elevated-roads';
  group.add(bridge);
  const collisionDeck = flatGeometry(bridgePos, bridgeUv, bridgeLane, sceneryIndex);
  const sceneryColliders = geometryCollisionCells([...sceneryGeometry, collisionDeck]);
  collisionDeck.dispose();
  for (const [name, geometries, color, metalness] of [['bridge-concrete', concrete, .24, 0], ['bridge-steel', steel, .32, .6]]) {
    if (!geometries.length) continue;
    const mesh = new THREE.Mesh(mergeGeometries(geometries), new THREE.MeshStandardNodeMaterial({ color: new THREE.Color(color, color, color), roughness: .85, metalness }));
    mesh.name = name; group.add(mesh);
    if (name === 'bridge-concrete') mesh.material.colorNode = mix(vec3(color), undersideTone(), smoothstep(.55, .8, normalWorld.y.negate()));
    for (const geometry of geometries) geometry.dispose();
  }
  baseBox.dispose(); basePier.dispose(); baseRail.dispose();

  return { group, sceneryColliders, bridgeRoads: bridgeScenery.roads };
}

// -------------------------------------------------------------------- lamps

export function layoutLampSpots(data, clear = roadClearance(data), clearBridge = bridgeFixtureClearance(data)) {
  const spots = [];
  for (const r of data.roads) {
    if (ROAD_RANK[r.k] < 3 || r.k.endsWith('_link')) continue;
    let carry = 15;
    for (let i = 1; i < r.p.length; i++) {
      const a = r.p[i - 1], c = r.p[i], dx = c[0] - a[0], dz = c[1] - a[1], len = Math.hypot(dx, dz);
      if (!len) continue;
      const lx = dz / len, lz = -dx / len, off = r.w / 2 + 1.0;
      for (; carry < len; carry += 32) {
        const site = roadsideSite(a[0] + dx * (carry / len) + lx * off, a[1] + dz * (carry / len) + lz * off, lx, lz,
          (x, z) => clear(x, z) && clearBridge(x, z, 0, 9) && clearBridge(x - lx * 1.2, z - lz * 1.2, 8.91, 9.09, .61));
        if (site) spots.push([...site, -lx, -lz]);
      }
      carry -= len;
    }
  }
  return spots;
}

// HyD's lamp posts (data.lampPosts) stand where the survey puts them. The source gives no arm direction, so the
// arm turns toward the nearest surveyed carriageway within 6 m; a post with none (parks, footpaths) gets no arm
// and no light pool. A post that lands on the carriageway or in a building is moved up to 1.5 m clear, else
// dropped, as is a post under a bridge deck.
export function surveyedLampSpots(data, hit, clearBridge) {
  const inRoad = data.pavement.inRoad, spots = [], bare = [];
  const dirs = Array.from({ length: 16 }, (_, i) => [Math.sin(i * Math.PI / 8), Math.cos(i * Math.PI / 8)]);
  const free = (x, z) => !inRoad(x, z) && !hit(x, z) && clearBridge(x, z, 0, 9);
  let moved = 0, dropped = 0;
  for (const [px, pz] of data.lampPosts) {
    let x = px, z = pz;
    if (!free(x, z)) {
      const step = [.3, .6, 1, 1.5].flatMap(r => dirs.map(([dx, dz]) => [px + dx * r, pz + dz * r])).find(([qx, qz]) => free(qx, qz));
      if (!step) { dropped++; continue; }
      [x, z] = step; moved++;
    }
    // Of the directions reaching the road at the shortest distance, take the one nearest their mean, so a post
    // between two roads (a median) still points at one of them rather than between.
    let arm = null;
    for (const r of [1, 2, 3, 4.5, 6]) {
      const hits = dirs.filter(([dx, dz]) => inRoad(x + dx * r, z + dz * r));
      if (!hits.length) continue;
      const mx = hits.reduce((t, d) => t + d[0], 0), mz = hits.reduce((t, d) => t + d[1], 0);
      arm = hits.reduce((best, d) => d[0] * mx + d[1] * mz > best[0] * mx + best[1] * mz ? d : best);
      break;
    }
    if (arm && clearBridge(x + arm[0] * 1.2, z + arm[1] * 1.2, 8.91, 9.09, .61)) spots.push([x, z, arm[0], arm[1]]);
    else bare.push([x, z, 0, 0]);
  }
  return { spots, bare, moved, dropped };
}

function createLamps(data, clear, clearBridge, hit) {
  const surveyed = data.pavement && data.lampPosts?.length ? surveyedLampSpots(data, hit, clearBridge) : null;
  const spots = surveyed ? surveyed.spots : layoutLampSpots(data, clear, clearBridge);
  const posts = surveyed ? spots.concat(surveyed.bare) : spots;
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x8b9194, roughness: .5, metalness: .35 }); // galvanised, as HyD posts are
  const headMat = new THREE.MeshBasicNodeMaterial();
  headMat.colorNode = vec3(1.0, 0.8, 0.55).mul(night.mul(2.6).add(0.4));
  const poles = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.08, 0.12, 9, 6).translate(0, 4.5, 0), poleMat, posts.length);
  const heads = new THREE.InstancedMesh(new THREE.BoxGeometry(0.5, 0.18, 1.1), headMat, posts.length);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(1, 1, 1), p = new THREE.Vector3();
  posts.forEach(([x, z, tx, tz], i) => {
    poles.setMatrixAt(i, m.makeTranslation(x, 0, z));
    q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, Math.atan2(tx, tz));
    heads.setMatrixAt(i, m.compose(p.set(x + tx * 1.2, 9, z + tz * 1.2), q, s));
  });
  const group = new THREE.Group();
  group.add(poles, heads);
  // Only posts with a direction carry a head offset from the pole; connect pole top to head with a rising arm.
  const armed = posts.filter(([, , tx, tz]) => tx || tz);
  if (armed.length) {
    const armGeo = new THREE.CylinderGeometry(0.04, 0.05, Math.hypot(1.2, 0.2), 6).rotateX(Math.PI / 2 - Math.atan2(0.2, 1.2));
    const arms = new THREE.InstancedMesh(armGeo, poleMat, armed.length);
    armed.forEach(([x, z, tx, tz], i) => {
      q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, Math.atan2(tx, tz));
      arms.setMatrixAt(i, m.compose(p.set(x + tx * 0.6, 8.9, z + tz * 0.6), q, s));
    });
    group.add(arms);
  }
  group.userData.spots = spots; // the streetscape lays light pools under the same lamps
  group.userData.surveyed = surveyed && { posts: posts.length, arms: spots.length, moved: surveyed.moved, dropped: surveyed.dropped };
  return group;
}

// ---------------------------------------------------------------- collision

function createCollider(footprints) {
  const CELL = 24, grid = new Map();
  footprints.forEach((f) => {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const [x, z] of f.pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
    for (let gx = Math.floor(x0 / CELL); gx <= Math.floor(x1 / CELL); gx++) {
      for (let gz = Math.floor(z0 / CELL); gz <= Math.floor(z1 / CELL); gz++) {
        const key = gx + ',' + gz;
        if (!grid.has(key)) grid.set(key, []);
        grid.get(key).push(f.pts);
      }
    }
  });
  return (x, z) => {
    const cell = grid.get(Math.floor(x / CELL) + ',' + Math.floor(z / CELL));
    if (!cell) return false;
    for (const pts of cell) {
      let inside = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [xi, zi] = pts[i], [xj, zj] = pts[j];
        if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
      }
      if (inside) return true;
    }
    return false;
  };
}

// Kerb test for the physics: how far a point lies outside every carriageway, and the way back. Roads are
// treated as one union, so junctions and side streets stay open without building any kerb geometry.
// Pedestrian streets are not carriageway. `slack` lets a wheel ride up at corners, which the map draws square.
// G3 fallback: elevated decks remain scenery until both driving acceptance routes pass.
export const isSceneryRoad = road => !!road.y && Math.max(...road.y) >= 2.5;

// Layers: a car above DECK_LAYER is bounded only by drivable decks within LAYER_REACH of its height; below it,
// by ground roads and the low ends of deck ramps. Without this the ground union walled every ramp off 3.6 m past
// the last ground node (the G3c stall: chassis ~1 m up, speed 0).
export function createKerb(data, slack = .3) {
  const { grid, segments } = roadIndex(data);
  const layered = (road, h, y) => y > DECK_LAYER ? road.deck && Math.abs(h - y) < LAYER_REACH : !road.deck || h < DECK_LAYER;
  // Real corners are rounded; the square union would catch every tight turn in a narrow street, so each
  // junction also counts as a disc reaching CORNER metres past its widest road's kerb.
  const CORNER = 4.5, cell = 40, nodes = new Map(), discs = new Map();
  for (const road of data.roads) {
    if (road.k === 'pedestrian' || (isSceneryRoad(road) && !road.deck)) continue;
    road.p.forEach((p, i) => {
      const key = p.join(','), node = nodes.get(key) || nodes.set(key, { x: p[0], z: p[1], h: road.y ? road.y[i] : 0, deck: false, ends: 0, r: 0 }).get(key);
      node.deck ||= !!road.deck;
      node.ends += i === 0 || i === road.p.length - 1 ? 1 : 2; node.r = Math.max(node.r, road.w / 2 + CORNER);
      // A sharp bend inside one road is a corner too.
      const a = road.p[i - 1], c = road.p[i + 1];
      if (a && c && (p[0] - a[0]) * (c[0] - p[0]) + (p[1] - a[1]) * (c[1] - p[1]) < .87 * Math.hypot(p[0] - a[0], p[1] - a[1]) * Math.hypot(c[0] - p[0], c[1] - p[1])) node.ends = 3;
    });
  }
  for (const node of nodes.values()) {
    if (node.ends < 3) continue;
    const key = Math.floor(node.x / cell) + ',' + Math.floor(node.z / cell);
    (discs.get(key) || discs.set(key, []).get(key)).push(node);
  }
  return (x, z, out, y = 0) => {
    let best = Infinity;
    const cx = Math.floor(x / cell), cz = Math.floor(z / cell);
    for (let i = -1; i <= 1; i++) for (let k = -1; k <= 1; k++) for (const node of discs.get((cx + i) + ',' + (cz + k)) || []) {
      if (!layered(node, node.h, y)) continue;
      const px = node.x - x, pz = node.z - z, d = Math.hypot(px, pz), over = d - node.r;
      if (over < best) { best = over; out.nx = d ? px / d : 0; out.nz = d ? pz / d : 0; }
    }
    for (const id of grid.range(x - 30, z - 30, x + 30, z + 30)) {
      const s = segments[id];
      if (s.road.k === 'pedestrian' || (isSceneryRoad(s.road) && !s.road.deck)) continue;
      const t = Math.max(0, Math.min(1, ((x - s.ax) * s.dx + (z - s.az) * s.dz) / (s.length2 || 1)));
      if (!layered(s.road, segmentHeight(s.road, s.i, t), y)) continue;
      const px = s.ax + t * s.dx - x, pz = s.az + t * s.dz - z, d = Math.hypot(px, pz), over = d - s.road.w / 2 - slack;
      if (over < best) { best = over; out.nx = d ? px / d : 0; out.nz = d ? pz / d : 0; }
    }
    out.over = best;
    return out;
  };
}

export function createStreetLookup(data, chineseOnly = false, label = road => road.zh || road.n) {
  const { grid, segments } = roadIndex(data);
  let queryY = 0;
  const distance = (s, x, z) => {
    const t = Math.max(0, Math.min(1, ((x - s.ax) * s.dx + (z - s.az) * s.dz) / (s.length2 || 1)));
    const height = segmentHeight(s.road, s.i, t);
    if (queryY > 2 ? !s.road.deck || Math.abs(height - queryY) > 3 : height > 2) return Infinity;
    return (chineseOnly ? s.road.zh : s.road.zh || s.road.n) ? segmentDistance(s, x, z) : Infinity;
  };
  return (x, z, y = 0) => {
    queryY = y;
    const id = grid.nearest(x, z, distance), segment = segments[id];
    return segment && segmentDistance(segment, x, z) < 625 ? label(segment.road) : '';
  };
}

// `realIndex` (optional) lists the cells that have real photo-textured buildings. Procedural
// buildings in those cells get their own mesh so each can be hidden once the real cell has loaded.
export function createWorld(data, realIndex, photoGaps, photoSkirts = {}) {
  const footprints = buildFootprints(data), gaps = standing(photoGaps?.gaps, data.buildings);
  // Where neither the survey nor the map knows a height, a low block is the safe guess; a made-up tower is not.
  for (const f of footprints) if (gaps.has(f.bi) && data.buildings[f.bi].h == null) f.h = Math.min(f.h, 8);
  const hit = createCollider(footprints), clearPole = fixtureClearance(data, hit);
  const group = new THREE.Group();
  const ground = createGroundAndRoads(data), shade = createSunShade(data, footprints, mapBounds(data), isSceneryRoad);
  const clearBridge = bridgeFixtureClearance(data, ground.bridgeRoads);
  const clearSignalPole = (x, z) => clearPole(x, z) && clearBridge(x, z, 0, 3.675, .30);
  const lamps = createLamps(data, clearPole, clearBridge, hit);
  group.add(ground.group, lamps);

  const covered = new Set(realIndex?.cells.map((c) => c.k)), size = realIndex?.cell ?? 1;
  const groups = new Map([['rest', []]]);
  for (const f of footprints) {
    const cx = f.pts.reduce((sum, p) => sum + p[0], 0) / f.pts.length, cz = f.pts.reduce((sum, p) => sum + p[1], 0) / f.pts.length;
    const cell = Math.floor(cx / size) + ',' + Math.floor(cz / size), key = covered.has(cell) ? cell : 'rest';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(f);
  }
  for (const key in photoSkirts) if (!groups.has(key)) groups.set(key, []);
  const material = facadeMaterial(), proceduralCells = new Map();
  // Buildings the survey models miss (whole) or hold above the street (a podium up to the model's base), drawn
  // while the photo cell replaces its stand-in: realcity.js shows userData.fill whenever it hides the stand-in.
  const plain = plainMaterial(), podiums = new Map(photoGaps?.podiums), fillFootprints = [];
  for (const [key, list] of groups) {
    const mesh = createBuildings(list, material);
    group.add(mesh);
    if (key === 'rest') continue;
    proceduralCells.set(key, mesh);
    const fills = list.flatMap(f => gaps.has(f.bi) ? [{ ...f, fill: true }] : podiums.has(f.bi) ? [{ ...f, h: Math.min(f.h, podiums.get(f.bi)), fill: true }] : []);
    if (!fills.length && !photoSkirts[key]) continue;
    mesh.userData.fill = createBuildings(fills, plain, photoSkirts[key]);
    mesh.userData.fill.visible = false;
    group.add(mesh.userData.fill);
    fillFootprints.push(...fills);
  }
  return { group, shade, fillFootprints, sceneryColliders: ground.sceneryColliders, clearBridge, lampSpots: lamps.userData.spots, lampMeshes: lamps.children, proceduralCells, footprints, bounds: mapBounds(data), hit, clearSignalPole, streetAt: createStreetLookup(data, false, roadName), kerb: createKerb(data) };
}
