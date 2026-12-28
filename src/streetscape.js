// Night atmosphere and street dressing: a gradient sky dome, warm light pools and halos under the
// lamps, and low-poly street furniture (bollards, bins, hydrants, bus-stop poles, manholes).
// All instanced; nothing here is collidable, it sits on the pavement edge.
import * as THREE from 'three';
import { vec3, float, uv, smoothstep, mix, positionLocal, mx_noise_float } from 'three/tsl';
import { night, overcast } from './world.js';
import { SUN } from './sun-shade.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { kerbCorners, inCornerFill } from './kerbs.js';

// Orange street litter bin with a dark lid, in the familiar Hong Kong style (game proportions, not a drawing).
function binGeometry() {
  const paint = (geometry, hex) => {
    const c = new THREE.Color(hex), n = geometry.attributes.position.count;
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(Array.from({ length: n * 3 }, (_, i) => [c.r, c.g, c.b][i % 3]), 3));
    return geometry;
  };
  return mergeGeometries([
    paint(new THREE.BoxGeometry(.5, .8, .4).translate(0, .4, 0), 0xe8731c),
    paint(new THREE.BoxGeometry(.54, .09, .44).translate(0, .84, 0), 0x3a3d40),
    paint(new THREE.BoxGeometry(.3, .05, .02).translate(0, .62, .205), 0x1c1d1f),
  ]);
}

const ROAD_RANK = { tertiary: 3, secondary: 4, primary: 5, trunk: 5 };
const h01 = (n) => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
const isBigRoad = r => ROAD_RANK[r.k] >= 3 && !r.k.endsWith('_link') && !r.deck && !(r.y && Math.max(...r.y) > .3);
const isGroundRoad = r => r.k !== 'pedestrian' && r.k !== 'footway' && r.k !== 'service' && !r.deck && !(r.y && Math.max(...r.y) > .3);

// Walk each arm of a larger ground street leaving a junction node (three or more road ends).
function forEachJunctionArm(data, fn) {
  const nodes = new Map(), key = p => `${Math.round(p[0] * 2)},${Math.round(p[1] * 2)}`;
  data.roads.forEach((r, id) => {
    if (r.k === 'pedestrian' || r.k === 'service') return;
    r.p.forEach((p, i) => { const k = key(p); if (!nodes.has(k)) nodes.set(k, []); nodes.get(k).push([id, i]); });
  });
  for (const arms of nodes.values()) {
    // Count road ends: a node where one road simply carries on into the next has two, a junction three or more.
    const ends = arms.reduce((n, [id, i]) => n + (i === 0 || i === data.roads[id].p.length - 1 ? 1 : 2), 0);
    if (ends < 3 || !arms.some(([id]) => isBigRoad(data.roads[id]))) continue;
    for (const [id, i] of arms) {
      const r = data.roads[id];
      if (!isBigRoad(r)) continue;
      const otherWidth = arms.reduce((w, [oid]) => oid === id ? w : Math.max(w, data.roads[oid].w), 0);
      for (const j of [i + 1, i - 1]) {
        if (j < 0 || j >= r.p.length) continue;
        const a = r.p[i], b = r.p[j], dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz);
        if (len) fn(r, a, b, dx, dz, len, otherWidth);
      }
    }
  }
}

// Bollards guard the corners where people wait and turning vehicles cut in; positions are game rules
// (there is no public bollard dataset).
const BOLLARD_COUNT = 3, BOLLARD_STEP = 1.2, BOLLARD_PAD = 4.5, BOLLARD_BIN_GAP = 1;
function layoutBollards(data, clear) {
  const bollards = [];
  forEachJunctionArm(data, (r, a, _b, dx, dz, len, otherWidth) => {
    const ux = dx / len, uz = dz / len, off = r.w / 2 + .55, d0 = otherWidth / 2 + BOLLARD_PAD;
    for (const side of [1, -1]) {
      const lx = side * uz, lz = -side * ux;
      for (let k = 0; k < BOLLARD_COUNT; k++) {
        const d = d0 + k * BOLLARD_STEP;
        if (d > len) break;
        const x = a[0] + ux * d + lx * off, z = a[1] + uz * d + lz * off;
        if (clear(x, z)) bollards.push([x, z, 0]);
      }
    }
  });
  return bollards;
}

// Litter bins where people walk and wait, not at random: on the footway a few metres round each corner of a
// junction on a larger street, then one per ~70 m of long block, never two within 35 m. No public dataset of
// FEHD litter bin positions exists (checked data.gov.hk and CSDI, 2026-12-21), so these rules are game values.
const BIN_SPACING = 35, BIN_BLOCK = 70, BIN_CORNER = 7;
function layoutBins(data, clear) {
  const bins = [], grid = new Map(), cell = (x, z) => `${Math.floor(x / BIN_SPACING)},${Math.floor(z / BIN_SPACING)}`;
  const crowded = (x, z) => {
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++)
      for (const [bx, bz] of grid.get(`${Math.floor(x / BIN_SPACING) + i},${Math.floor(z / BIN_SPACING) + j}`) || [])
        if (Math.hypot(bx - x, bz - z) < BIN_SPACING) return true;
    return false;
  };
  const place = (road, a, b, t, side) => {
    const dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz);
    if (!len) return;
    const lx = side * dz / len, lz = -side * dx / len, off = road.w / 2 + 1;
    const x = a[0] + dx * t + lx * off, z = a[1] + dz * t + lz * off;
    if (crowded(x, z)) return;
    // Step back from a building or another carriageway, as the street lamps do; give up rather than force it.
    // Surveyed kerbs often sit outside the OSM width, so stepping out further may be needed to clear them.
    for (const out of [0, .6, 1.3, 2.2, 3.2]) {
      const px = x + lx * out, pz = z + lz * out;
      if (!clear(px, pz)) continue;
      bins.push([px, pz, Math.atan2(-lx, -lz)]);
      const key = cell(px, pz); if (!grid.has(key)) grid.set(key, []); grid.get(key).push([px, pz]);
      return;
    }
  };
  forEachJunctionArm(data, (r, a, b, _dx, _dz, len) => {
    if (len > BIN_CORNER) for (const side of [1, -1]) place(r, a, b, BIN_CORNER / len, side);
  });
  for (const r of data.roads) {
    if (!isBigRoad(r)) continue;
    for (const side of [1, -1]) {
      let carry = BIN_BLOCK / 2;
      for (let i = 1; i < r.p.length; i++) {
        const a = r.p[i - 1], b = r.p[i], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        for (; carry < len; carry += BIN_BLOCK) place(r, a, b, carry / len, side);
        carry -= len;
      }
    }
  }
  return bins;
}

const STOP_GRID = 40, STOP_MAX_DIST = 15, STOP_MERGE_DIST = 6;
function layoutBusStops(data, busStops, clear) {
  const segments = [], grid = new Map();
  for (const r of data.roads) {
    if (!isGroundRoad(r)) continue;
    for (let i = 1; i < r.p.length; i++) {
      const a = r.p[i - 1], b = r.p[i], dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz);
      if (len < .05) continue;
      const id = segments.push({ a, dx, dz, len, w: r.w }) - 1;
      for (let gx = Math.floor((Math.min(a[0], b[0]) - STOP_MAX_DIST) / STOP_GRID); gx <= Math.floor((Math.max(a[0], b[0]) + STOP_MAX_DIST) / STOP_GRID); gx++)
        for (let gz = Math.floor((Math.min(a[1], b[1]) - STOP_MAX_DIST) / STOP_GRID); gz <= Math.floor((Math.max(a[1], b[1]) + STOP_MAX_DIST) / STOP_GRID); gz++) {
          const k = `${gx},${gz}`;
          if (!grid.has(k)) grid.set(k, []);
          grid.get(k).push(id);
        }
    }
  }
  const poles = [], mergeGrid = new Map();
  let merged = 0, unmatched = 0, blocked = 0;
  for (const stop of busStops) {
    const candidates = grid.get(`${Math.floor(stop.x / STOP_GRID)},${Math.floor(stop.z / STOP_GRID)}`);
    if (!candidates) { unmatched++; continue; }
    let best = null, bestDist = STOP_MAX_DIST, bestCx = 0, bestCz = 0;
    for (const id of candidates) {
      const seg = segments[id];
      const t = Math.max(0, Math.min(1, ((stop.x - seg.a[0]) * seg.dx + (stop.z - seg.a[1]) * seg.dz) / (seg.len * seg.len)));
      const cx = seg.a[0] + seg.dx * t, cz = seg.a[1] + seg.dz * t;
      const dist = Math.hypot(stop.x - cx, stop.z - cz);
      if (dist <= bestDist) { bestDist = dist; best = seg; bestCx = cx; bestCz = cz; }
    }
    if (!best) { unmatched++; continue; }
    const lx = best.dz / best.len, lz = -best.dx / best.len;
    const side = (stop.x - bestCx) * lx + (stop.z - bestCz) * lz >= 0 ? 1 : -1;
    const ox = side * lx, oz = side * lz, off = best.w / 2 + .6;
    let placed = null;
    // Surveyed kerbs often sit outside the OSM width, so stepping out further may be needed to clear them.
    for (const out of [0, .6, 1.3, 2.2, 3.2]) {
      const px = bestCx + ox * (off + out), pz = bestCz + oz * (off + out);
      if (clear(px, pz)) { placed = [px, pz, Math.atan2(best.dx, best.dz)]; break; }
    }
    if (!placed) { blocked++; continue; }
    const mx = Math.floor(placed[0] / STOP_MERGE_DIST), mz = Math.floor(placed[1] / STOP_MERGE_DIST);
    let duplicate = false;
    for (let i = -1; i <= 1 && !duplicate; i++) for (let j = -1; j <= 1 && !duplicate; j++)
      for (const [ex, ez] of mergeGrid.get(`${mx + i},${mz + j}`) || [])
        if (Math.hypot(ex - placed[0], ez - placed[1]) < STOP_MERGE_DIST) { duplicate = true; break; }
    if (duplicate) { merged++; continue; }
    poles.push(placed);
    const mk = `${mx},${mz}`;
    if (!mergeGrid.has(mk)) mergeGrid.set(mk, []);
    mergeGrid.get(mk).push([placed[0], placed[1]]);
  }
  return { poles, stats: { source: busStops.length, placed: poles.length, merged, unmatched, blocked } };
}

export function createStreetscape(data, lampSpots, clear = () => true, busStops = []) {
  // Rounded kerb corners turned the old square corner into road: keep street furniture off that asphalt and its kerb.
  const cornerGrid = new Map();
  for (const corner of kerbCorners(data).list) {
    const key = `${Math.floor(corner.P[0] / 20)},${Math.floor(corner.P[1] / 20)}`;
    if (!cornerGrid.has(key)) cornerGrid.set(key, []);
    cornerGrid.get(key).push(corner);
  }
  const outerClear = clear, gaps = data.crossingGaps || null;
  clear = (x, z) => {
    if (gaps && gaps.inside(x, z)) return false;
    const gx = Math.floor(x / 20), gz = Math.floor(z / 20);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++)
      for (const corner of cornerGrid.get(`${gx + i},${gz + j}`) || []) if (inCornerFill(corner, x, z)) return false;
    return outerClear(x, z);
  };
  const group = new THREE.Group();

  // --- sky: city glow at the horizon, deep blue overhead, a few low clouds lit from below.
  const dir = positionLocal.normalize(), up = dir.y.max(0);
  const nightSky = mix(vec3(.17, .115, .085), vec3(.012, .013, .022), smoothstep(0, .5, up).pow(.6));
  // Day: the haze colour at the horizon matches the fog (HORIZON in main.js), blue overhead, fair-weather cloud and a
  // glow round the sun; rain cloud closes it over.
  const sheet = vec3(dir.x.div(up.add(.16)), dir.z.div(up.add(.16)), 7.3);
  const billow = mx_noise_float(sheet.mul(1.1)).add(mx_noise_float(sheet.mul(2.9)).mul(.5)).add(mx_noise_float(sheet.mul(7.3)).mul(.22));
  const fair = smoothstep(.12, .62, billow).mul(smoothstep(.03, .22, up));
  const blue = mix(vec3(.66, .73, .79), vec3(.13, .28, .52), smoothstep(-.02, .75, up).pow(.7));
  const glare = dir.dot(vec3(SUN.x, SUN.y, SUN.z)).max(0).pow(24).mul(.35);
  const fairSky = mix(blue, mix(vec3(.62, .68, .76), vec3(1, .99, .96), smoothstep(.2, .8, billow)), fair.mul(.85)).add(vec3(1, .93, .8).mul(glare));
  const daySky = mix(fairSky, mix(vec3(.46, .50, .54), vec3(.33, .37, .42), smoothstep(0, .6, up)).add(billow.mul(.05)), overcast);
  const cloudNoise = mx_noise_float(vec3(dir.x.mul(3.2).div(up.add(.25)), dir.z.mul(3.2).div(up.add(.25)), 2.1)).mul(.5).add(.5);
  const cloud = smoothstep(.45, .8, cloudNoise).mul(smoothstep(.02, .18, up)).mul(smoothstep(.25, .7, up).oneMinus());
  const skyMaterial = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, fog: false });
  skyMaterial.colorNode = mix(daySky, nightSky.add(vec3(.055, .042, .036).mul(cloud)), night);
  const sky = new THREE.Mesh(new THREE.SphereGeometry(700, 32, 16), skyMaterial);
  sky.renderOrder = -10; sky.frustumCulled = false; group.add(sky);

  // --- lamp light pools on the road and halos at the lamp heads (additive, night only).
  const poolMaterial = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
  const fall = uv().sub(.5).length().mul(2).oneMinus().max(0);
  poolMaterial.colorNode = vec3(1, .60, .24).mul(fall.pow(1.5)).mul(.46).mul(night);
  poolMaterial.opacityNode = float(1);
  const pools = new THREE.InstancedMesh(new THREE.PlaneGeometry(20, 20).rotateX(-Math.PI / 2), poolMaterial, lampSpots.length);
  const haloMaterial = poolMaterial.clone();
  haloMaterial.colorNode = vec3(1, .78, .5).mul(fall.pow(4.5)).mul(.48).mul(night);
  const cross = new THREE.PlaneGeometry(7, 7), cross2 = cross.clone().rotateY(Math.PI / 2);
  const halos = new THREE.InstancedMesh(cross, haloMaterial, lampSpots.length);
  const halos2 = new THREE.InstancedMesh(cross2, haloMaterial, lampSpots.length);
  const m = new THREE.Matrix4();
  lampSpots.forEach(([x, z, tx, tz], i) => {
    pools.setMatrixAt(i, m.makeTranslation(x + tx * 3.4, .07, z + tz * 3.4));
    halos.setMatrixAt(i, m.makeTranslation(x + tx * 1.2, 9, z + tz * 1.2));
    halos2.setMatrixAt(i, m);
  });
  pools.renderOrder = 1; halos.renderOrder = halos2.renderOrder = 3;
  pools.frustumCulled = halos.frustumCulled = halos2.frustumCulled = false;
  group.add(pools, halos, halos2);

  // --- street furniture along the pavement edge of the larger streets.
  const kinds = { bollard: [], bin: [], hydrant: [], stop: [], manhole: [] };
  let seed = 1;
  for (const r of data.roads) {
    if (!(ROAD_RANK[r.k] >= 3) || r.k.endsWith('_link')) continue;
    let carry = 6 + h01(seed++) * 10;
    for (let i = 1; i < r.p.length; i++) {
      const a = r.p[i - 1], c = r.p[i], dx = c[0] - a[0], dz = c[1] - a[1], len = Math.hypot(dx, dz);
      if (!len) continue;
      const lx = dz / len, lz = -dx / len, along = Math.atan2(dx, dz);
      for (; carry < len; carry += 11 + h01(seed++) * 17) {
        // Behind the kerb on either side (the old offset put half of them on the carriageway).
        const side = h01(seed++) < .5 ? 1 : -1, off = side * (r.w / 2 + .75), pick = h01(seed++);
        const x = a[0] + dx * (carry / len) + lx * off, z = a[1] + dz * (carry / len) + lz * off;
        if (pick < .45) continue; // bollards are placed at junction corners by rule below, not at random
        else if (pick < .68) continue; // bins are placed by rule below, not at random
        else if (pick < .78) { if (clear(x, z)) kinds.hydrant.push([x, z, along]); }
        else if (pick < .84) continue; // bus stops come from KMB stop data below, not at random
        else kinds.manhole.push([a[0] + dx * (carry / len) + lx * (h01(seed++) - .5) * r.w * .5, a[1] + dz * (carry / len) + lz * (h01(seed++) - .5) * r.w * .5, 0]);
      }
      carry -= len;
    }
  }
  kinds.bollard = layoutBollards(data, clear);
  const bollardGrid = new Map(), bCell = (x, z) => `${Math.floor(x / 4)},${Math.floor(z / 4)}`;
  for (const [bx, bz] of kinds.bollard) {
    const k = bCell(bx, bz);
    if (!bollardGrid.has(k)) bollardGrid.set(k, []);
    bollardGrid.get(k).push([bx, bz]);
  }
  const binClear = (x, z) => {
    if (!clear(x, z)) return false;
    const gx = Math.floor(x / 4), gz = Math.floor(z / 4);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++)
      for (const [bx, bz] of bollardGrid.get(`${gx + i},${gz + j}`) || [])
        if (Math.hypot(bx - x, bz - z) < BOLLARD_BIN_GAP) return false;
    return true;
  };
  kinds.bin = layoutBins(data, binClear);
  const stops = layoutBusStops(data, busStops, clear);
  kinds.stop = stops.poles;
  group.userData.busStops = stops.stats;
  group.userData.manholes = kinds.manhole; // shared physical contact locations; no additional geometry
  const std = (colour, roughness, metalness = 0) => new THREE.MeshStandardMaterial({ color: colour, roughness, metalness });
  const geoms = {
    bollard: [new THREE.CylinderGeometry(.07, .08, .85, 8).translate(0, .43, 0), std(0x2c2f35, .5, .6)],
    bin: [binGeometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .55 })],
    hydrant: [new THREE.CylinderGeometry(.11, .14, .65, 8).translate(0, .33, 0), std(0xa8231c, .5)],
    stop: [new THREE.BoxGeometry(.04, 3, .04).translate(0, 1.5, 0), std(0x6a6f78, .4, .8)],
    manhole: [new THREE.CylinderGeometry(.42, .42, .015, 20).translate(0, .04, 0), std(0x15171b, .4, .7)],
  };
  const q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1), at = new THREE.Vector3();
  for (const [kind, list] of Object.entries(kinds)) {
    if (!list.length) continue;
    const mesh = new THREE.InstancedMesh(geoms[kind][0], geoms[kind][1], list.length);
    mesh.name = kind;
    list.forEach(([x, z, yaw], i) => mesh.setMatrixAt(i, m.compose(at.set(x, 0, z), q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, yaw), one)));
    mesh.frustumCulled = false; mesh.userData.mainViewOnly = true; group.add(mesh);
  }
  // Bus stop: the pole carries a yellow-ringed flag plate facing the road.
  if (kinds.stop.length) {
    const plate = new THREE.InstancedMesh(new THREE.BoxGeometry(.5, .32, .03).translate(0, 2.8, .0), std(0xf0c320, .5), kinds.stop.length);
    kinds.stop.forEach(([x, z, yaw], i) => plate.setMatrixAt(i, m.compose(at.set(x, 0, z), q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, yaw + Math.PI / 2), one)));
    plate.frustumCulled = false; plate.userData.mainViewOnly = true; group.add(plate);
  }

  const skyFollow = (camera) => sky.position.copy(camera.position);
  return { group, skyFollow, counts: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, v.length])) };
}
