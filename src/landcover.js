// Sourced landcover polygons, including holes, sit below roads.
import * as THREE from 'three';
import { loadParkTree } from './park-tree.js';
import { createTreeImpostors } from './tree-impostor.js';
import { vec3, positionWorld, mx_noise_float, mix, sin, time, fract, uv, step, texture, smoothstep } from 'three/tsl';
import { groundTexture } from './ground-texture.js';
import { wet, night } from './world.js';

const SURFACES = {
  water: [[.012, .030, .045], .08], park: [[.035, .075, .030], .95],
  pitch: [[.060, .045, .035], .85], rail: [[.050, .046, .042], 1],
  site: [[.085, .070, .050], 1], parking: [[.032, .034, .038], .8], yard: [[.075, .075, .072], .9],
};

export async function createLandcover(envMap) {
  const response = await fetch('./data/landcover.json');
  if (!response.ok) throw new Error('Unable to load landcover');
  const polygons = await response.json(), group = new THREE.Group();
  group.name = 'landcover';
  for (const [kind, [color, roughness]] of Object.entries(SURFACES)) {
    const positions = [], indices = [];
    for (const polygon of polygons.filter(p => p.k === kind)) {
      const outer = polygon.p.map(p => new THREE.Vector2(...p));
      const holes = polygon.holes.map(h => h.map(p => new THREE.Vector2(...p)));
      const triangles = THREE.ShapeUtils.triangulateShape(outer, holes), base = positions.length / 3;
      for (const p of [outer, ...holes].flat()) positions.push(p.x, .012, p.y);
      for (const t of triangles) indices.push(...t.map(i => base + i));
    }
    if (!positions.length) continue;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(positions.map((_, i) => i % 3 === 1 ? 1 : 0), 3));
    geometry.setIndex(indices);
    const material = new THREE.MeshStandardNodeMaterial({ roughness, metalness: 0, side: THREE.DoubleSide, depthWrite: false });
    const noise = mx_noise_float(positionWorld.mul(kind === 'rail' ? 4 : .5)).mul(kind === 'park' ? .2 : .1).add(1);
    // These tones were set for the night; under the sun bare ground and hard courts are pale, not pits in the city.
    material.colorNode = vec3(...color).mul(noise).mul(kind === 'water' ? 1 : mix(2.6, 1, night));
    if (kind === 'park') { // lawn: blades close up, worn and watered patches further off
      const at = positionWorld.xz, blade = texture(groundTexture(), at.div(2.3)).r, patch = texture(groundTexture(), at.div(37)).b;
      material.colorNode = mix(vec3(.045, .085, .024), vec3(.115, .135, .05), smoothstep(.3, .75, patch)).mul(blade.mul(.8).add(.65));
    }
    if (['park', 'site', 'rail'].includes(kind)) material.colorNode = material.colorNode.mul(mix(1, .8, wet));
    if (kind === 'water') {
      material.envMap = envMap;
      material.normalNode = vec3(sin(positionWorld.x.mul(.9).add(time.mul(.3))).mul(.04), 1,
        sin(positionWorld.z.mul(.7).sub(time.mul(.2))).mul(.04)).normalize();
    }
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'landcover-' + kind; mesh.renderOrder = -1.5; group.add(mesh);
  }
  return { group, polygons };
}

function inside(x, z, ring) {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a[1] > z) !== (b[1] > z) && x < (b[0] - a[0]) * (z - a[1]) / (b[1] - a[1]) + a[0]) hit = !hit;
  }
  return hit;
}
function segmentGap(x, z, a, b) {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(x - a[0] - dx * t, z - a[1] - dz * t);
}

const RANGE = 180, TREE_RANGE = 130, MAX_TREES = 1500; // fences and rails; whole tree models, cards beyond

// HyD's surveyed roadside trees (data.trees), deterministic planting inside parks, and Hong Kong
// metal/concrete boundaries; these are visual only. `clear(x, z, bottom, top, radius)` says whether a tree part is
// free of buildings and bridge decks.
export async function createBoundaries(polygons, data, clear = () => true, renderer) {
  const group = new THREE.Group(); group.name = 'landcover-boundaries';
  const [south, west, north, east] = data.bbox;
  const xScale = Math.cos(data.origin.lat * Math.PI / 180) * 111320;
  const edgesX = [(west - data.origin.lon) * xScale, (east - data.origin.lon) * xScale];
  const edgesZ = [-(north - data.origin.lat) * 110540, -(south - data.origin.lat) * 110540];
  const roadSegments = data.roads.filter(r => r.k !== 'pedestrian').flatMap(r => r.p.slice(1).map((b, i) => ({ a: r.p[i], b, width: r.w / 2 })));
  const roadGap = (x, z) => { let d = Infinity; for (const s of roadSegments) d = Math.min(d, segmentGap(x, z, s.a, s.b) - s.width); return d; };
  const material = (color, metalness = 0) => new THREE.MeshStandardNodeMaterial({ color: new THREE.Color(...color), roughness: .8, metalness });
  const metals = material([.22, .24, .25], .65), green = material([.025, .07, .045]), white = material([.6, .6, .57]);
  const fence = color => {
    const m = material(color); m.side = THREE.DoubleSide; m.alphaTest = .5;
    const a = fract(uv().x.mul(40).add(uv().y.mul(40))), b = fract(uv().x.mul(40).sub(uv().y.mul(40)));
    m.opacityNode = step(a, .055).max(step(b, .055)); return m;
  };
  const batches = [];
  const batch = (geometry, mat) => { const b = { geometry, mat, records: [], mesh: null }; batches.push(b); return b; };
  const steel = batch(new THREE.CylinderGeometry(1, 1, 1, 6), metals);
  const pitch = batch(new THREE.PlaneGeometry(1, 1), fence([.035, .09, .065]));
  const rail = batch(new THREE.PlaneGeometry(1, 1), fence([.25, .27, .28]));
  const panels = batch(new THREE.BoxGeometry(1, 1, 1), green), caps = batch(new THREE.BoxGeometry(1, 1, 1), white);
  const parkTree = await loadParkTree();
  const treeBatches = parkTree.map(p => { const b = batch(p.geometry, p.material); b.name = p.name; return b; });
  const matrix = new THREE.Matrix4(), rotation = new THREE.Quaternion(), v = new THREE.Vector3(), scale = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  function add(b, x, y, z, sx, sy, sz, angle = 0, tree = -1) {
    rotation.setFromAxisAngle(up, angle); matrix.compose(v.set(x, y, z), rotation, scale.set(sx, sy, sz));
    b.records.push({ matrix: matrix.clone(), x, z, tree });
  }
  function tube(a, b, radius) {
    v.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]); const length = v.length();
    rotation.setFromUnitVectors(up, v.normalize()); matrix.compose(v.set((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2), rotation, scale.set(radius, length, radius));
    steel.records.push({ matrix: matrix.clone(), x: v.x, z: v.z, tree: -1 });
  }
  const trees = [], treeGrid = new Map(); let seed = 27683;
  const plant = t => {
    trees.push(t);
    const key = Math.floor(t.x / 6) + ',' + Math.floor(t.z / 6); (treeGrid.get(key) || treeGrid.set(key, []).get(key)).push(t);
  };
  const model = new THREE.Box3();
  for (const b of treeBatches) { b.geometry.computeBoundingBox(); model.union(b.geometry.boundingBox); }
  const modelSize = model.getSize(new THREE.Vector3()), modelWidth = (modelSize.x + modelSize.z) / 2;
  // Surveyed trees go in first, so the park planting below keeps its 6 m spacing from them.
  const survey = { planted: 0, dropped: 0 };
  (data.trees || []).forEach(([x, z, height, spread], i) => {
    // The trunk must stand clear, and the thick middle of the crown must not grow through a road deck.
    if (!clear(x, z, 0, height, .3) || !clear(x, z, height * .4, height, spread * .3)) { survey.dropped++; return; }
    plant({ x, z, size: spread / modelWidth, tall: height / modelSize.y, angle: i * 2.4 }); survey.planted++;
  });
  const onSurveyedRoad = (x, z) => {
    const inRoad = data.pavement?.inRoad;
    if (!inRoad) return false;
    if (inRoad(x, z)) return true;
    for (let i = 0; i < 8; i++) {
      const a = i * Math.PI / 4;
      if (inRoad(x + Math.cos(a) * 1.2, z + Math.sin(a) * 1.2)) return true;
    }
    return false;
  };
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  for (const area of polygons) {
    if (area.k === 'park') {
      const xs = area.p.map(p => p[0]), zs = area.p.map(p => p[1]);
      const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
      const ringArea = ring => Math.abs(ring.reduce((sum, a, i) => { const b = ring[(i + 1) % ring.length]; return sum + a[0] * b[1] - a[1] * b[0]; }, 0)) / 2;
      const limit = Math.floor((ringArea(area.p) - area.holes.reduce((sum, h) => sum + ringArea(h), 0)) / 60);
      let count = 0;
      for (let tries = 0; tries < limit * 12 && count < limit; tries++) {
        const x = x0 + random() * (x1 - x0), z = z0 + random() * (z1 - z0);
        if (!inside(x, z, area.p) || area.holes.some(h => inside(x, z, h))) continue;
        if ([area.p, ...area.holes].some(r => r.some((a, i) => segmentGap(x, z, a, r[(i + 1) % r.length]) < 2))) continue;
        const cx = Math.floor(x / 6), cz = Math.floor(z / 6); let close = false;
        for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const t of treeGrid.get((cx + i) + ',' + (cz + j)) || []) if (Math.hypot(t.x - x, t.z - z) < 6) close = true;
        if (close) continue;
        const gap = roadGap(x, z); if (gap <= 1.5 || onSurveyedRoad(x, z)) continue;
        const size = .8 + random() * .5; plant({ x, z, gap, size, tall: size, angle: random() * Math.PI * 2 }); count++;
      }
      continue;
    }
    if (!['water', 'pitch', 'rail', 'site'].includes(area.k)) continue;
    const height = area.k === 'pitch' ? 4 : area.k === 'rail' ? 2 : area.k === 'site' ? 2.4 : 1.1;
    const spacing = area.k === 'pitch' ? 4 : area.k === 'rail' ? 3 : 2;
    for (const ring of [area.p, ...area.holes]) for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length], length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (length < .1) continue;
      const dx = (b[0] - a[0]) / length, dz = (b[1] - a[1]) / length;
      for (let at = 0; at < length; at += spacing) {
        const span = Math.min(spacing, length - at), x = a[0] + dx * (at + span / 2), z = a[1] + dz * (at + span / 2);
        // Skip clipping-box edges and water/water overlaps: these are not a surveyed shoreline.
        if (area.k === 'water') {
          const watery = (px, pz) => polygons.some(p => p.k === 'water' && inside(px, pz, p.p) && !p.holes.some(h => inside(px, pz, h)));
          if (watery(x + dz, z - dx) === watery(x - dz, z + dx)) continue;
          if (edgesX.some(edge => Math.abs(x - edge) < .2) || edgesZ.some(edge => Math.abs(z - edge) < .2)) continue;
        }
        if (roadGap(x, z) <= 1.5 + span / 2) continue;
        if (area.k === 'water') {
          const ax = x - dx * span / 2, az = z - dz * span / 2, bx = x + dx * span / 2, bz = z + dz * span / 2;
          tube([ax, 0, az], [ax, height, az], .045);
          for (const y of [.45, 1.1]) tube([ax, y, az], [bx, y, bz], .035);
        } else {
          const angle = Math.atan2(-dz, dx);
          if (area.k === 'site') { add(panels, x, height / 2, z, span, height, .08, angle); add(caps, x, height - .04, z, span, .08, .1, angle); }
          else { add(area.k === 'pitch' ? pitch : rail, x, height / 2, z, span, height, 1, angle); tube([x - dx * span / 2, 0, z - dz * span / 2], [x - dx * span / 2, height, z - dz * span / 2], .045); }
        }
      }
    }
  }
  // Park planting is invented, so only the part seen from the road is kept; every surveyed tree stays.
  const parks = trees.splice(survey.planted).sort((a, b) => a.gap - b.gap);
  trees.push(...parks.slice(0, MAX_TREES));
  trees.forEach((t, i) => { for (const b of treeBatches) add(b, t.x, 0, t.z, t.size, t.tall, t.size, t.angle, i); });
  const cards = await createTreeImpostors(renderer, parkTree, trees);
  group.add(cards.mesh);
  for (const b of batches) {
    const instances = new THREE.InstancedBufferGeometry();
    for (const [name, attribute] of Object.entries(b.geometry.attributes)) instances.setAttribute(name, attribute);
    instances.setIndex(b.geometry.index); instances.instanceCount = 0;
    // Keep r172's shader binding capacity stable, as in people.js; only vary the draw count.
    b.mesh = new THREE.InstancedMesh(instances, b.mat, Math.max(2, treeBatches.includes(b) ? Math.min(MAX_TREES, b.records.length) : b.records.length));
    b.mesh.visible = false; b.mesh.frustumCulled = false;
    // Static on purpose: past 1000 instances r172 binds matrices as a vertex attribute and re-uploads every
    // DynamicDrawUsage attribute on every draw (2-4 MB a frame here). update() sets needsUpdate when the set changes.
    b.mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    b.mesh.name = b.name || 'boundary'; group.add(b.mesh);
  }
  let limit = MAX_TREES, lastX = Infinity, lastZ = Infinity;
  function update(x, z, y = 0) {
    cards.eye.value.set(x, y, z);
    if (Math.hypot(x - lastX, z - lastZ) < 10) return;
    lastX = x; lastZ = z;
    // Dense slopes hold more trees in range than a tier may draw: keep the nearest `limit`.
    const near = trees.map(t => Math.hypot(t.x - x, t.z - z)).filter(d => d < TREE_RANGE + 10).sort((a, b) => a - b);
    // 10 m to spare: the eye moves that far before the set is rebuilt, and the hand-over must stay inside it.
    const reach = near.length > limit ? near[limit] : TREE_RANGE + 10;
    cards.end.value = reach - 10;
    for (const b of batches) {
      let count = 0;
      for (const record of b.records) if (Math.hypot(record.x - x, record.z - z) < (record.tree < 0 ? RANGE : reach)) b.mesh.setMatrixAt(count++, record.matrix);
      b.mesh.geometry.instanceCount = count; b.mesh.visible = count > 0; b.mesh.instanceMatrix.needsUpdate = true;
    }
  }
  return { group, trees, survey, update, setLimit(value) { limit = Math.min(MAX_TREES, value); lastX = Infinity; } };
}
