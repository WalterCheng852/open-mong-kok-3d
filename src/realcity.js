// Real photo-textured buildings from the Lands Department 3D Visualisation Map, converted by
// tools/build_real_city.mjs into one .glb per 150 m cell. Cells stream in around the car; until a
// cell arrives (and for everything far away) the procedural OSM buildings stand in.
import * as THREE from 'three';
import { fetchStreamBuffer, cachedMapURLs } from './stream-fetch.js';
import { fastDetail, detailPoint, detailRelease, swapFits, upgradeFits, cancelWantedSwap, hasCachedSwapAssets, routeCellDistance, viewCellDistance, atlasBudgetBytes, gpuEvictions, GPU_TEXTURE_BUDGET } from './stream-detail.js';
import { textureFootprint, textureBytes, releaseUploadedMips } from './stream-textures.js';
import { createSharpStreet } from './sharp-street.js';
import { canStartCell, cellWorkingBytes, releaseBuffer } from './stream-memory.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { modelTranscoder } from './model-transcoder.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { releasePhotoGeometryAfterUpload } from './stream-geometry.js';
import { keepPhotoIndices16Bit } from './stream-indices.js';
import { abs, cameraPosition, diffuseColor, dot, float, floor, fract, Fn, fwidth, int, materialColor, materialReference, mix, normalWorld, positionWorld, sin, smoothstep, step, texture, uv, vec2, vec3, If, dFdx, dFdy } from 'three/tsl';
import { night, overcast } from './world.js';
import { groundTexture } from './ground-texture.js';
import { undersideTone } from './underside.js';
import { cutSpans, UNDERSIDE } from './photo-spans.js';
import { CARRIAGEWAY_CUTS, collisionVariant, loadRealCollision } from './real-collision.js';

const ROOT = './assets/real/';
const LITE_ROOT = './assets/real-lite/';
const ADDITIONS_ROOT = './assets/real-additions/';
const COLLISION_ROOT = './assets/real-collision/';
const DAY_PHOTO = .3;
const BESIDE = 130; // metres from the car to a cell's centre: the block it is in and those it touches
function cutCarriageway(object, boxes) {
  const p = new THREE.Vector3();
  object.updateMatrixWorld(true);
  object.traverse(mesh => {
    const index = mesh.isMesh && mesh.geometry.index;
    if (!index) return;
    const position = mesh.geometry.attributes.position, kept = [];
    const inside = i => {
      p.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
      return boxes.some(([x0, x1, z0, z1, top]) => p.x > x0 && p.x < x1 && p.z > z0 && p.z < z1 && p.y < top);
    };
    for (let i = 0; i < index.count; i += 3) {
      const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2);
      if (!(inside(a) && inside(b) && inside(c))) kept.push(a, b, c);
    }
    if (kept.length < index.count) mesh.geometry.setIndex(kept);
  });
}

function applyDrawMasks(object, collision, replaced) {
  const masks = new Map(collision.drawMasks), removed = new Set();
  const maskedPrimitives = masks.size;
  // Bridge walls are redrawn by cutSpans, so the originals go whether the road mask lists them or not.
  for (const [ordinal, faces] of replaced || []) masks.set(ordinal, [...faces, ...(masks.get(ordinal) || []).filter(face => !faces.has(face))]);
  const signatures = collision.primitiveSignatures, point = new THREE.Vector3(), geometryUses = new Map(), plans = [];
  if (!Array.isArray(signatures) || signatures.length !== collision.sourcePrimitives) throw new Error('Real-city primitive signatures are missing');
  object.updateMatrixWorld(true);
  let primitive = 0;
  object.traverse(mesh => {
    if (!mesh.isMesh) return;
    const ordinal = primitive++, original = mesh.geometry, position = original.attributes.position, source = original.index?.array;
    geometryUses.set(original, (geometryUses.get(original) || 0) + 1);
    const count = source?.length ?? original.attributes.position.count;
    const sampleIndices = [0, Math.floor(count / 2), Math.max(0, count - 1)].map(i => source ? source[i] : i);
    const signature = [position.count, count, ...sampleIndices.flatMap(i => {
      point.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
      return [Math.round(point.x * 100), Math.round(point.y * 100), Math.round(point.z * 100)];
    })];
    if (signature.some((value, i) => value !== signatures[ordinal]?.[i])) throw new Error('Real-city primitive order does not match its sidecar');
    const faces = masks.get(ordinal);
    if (!faces?.length) return;
    if (count % 3) throw new Error('Invalid real-city triangle indexing');
    const triangleCount = count / 3, faceSet = new Set(faces);
    for (const face of faceSet) if (!Number.isInteger(face) || face < 0 || face >= triangleCount) throw new Error('Stale real-city draw mask');
    if (faceSet.size !== faces.length) throw new Error('Duplicate real-city draw mask face');
    plans.push({ mesh, ordinal, original, source, count, faceSet });
  });
  if (primitive !== collision.sourcePrimitives || maskedPrimitives !== collision.maskedPrimitives) throw new Error('Real-city draw mask does not match the source primitives');
  for (const { mesh, ordinal, original, source, count, faceSet } of plans) {
    const indices = new Uint32Array(count - faceSet.size * 3);
    let out = 0;
    for (let face = 0; face < count / 3; face++) {
      if (faceSet.has(face)) continue;
      const start = face * 3;
      indices[out++] = source ? source[start] : start;
      indices[out++] = source ? source[start + 1] : start + 1;
      indices[out++] = source ? source[start + 2] : start + 2;
    }
    mesh.geometry = original.clone();
    mesh.geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    const remaining = geometryUses.get(original) - 1;
    geometryUses.set(original, remaining);
    if (!remaining) original.dispose();
    removed.add(ordinal);
  }
  if (removed.size !== masks.size) throw new Error('Stale real-city draw mask');
}

// Many flyover decks and canopies were modelled as a top skin only, so from the road below the sky showed through
// them. The primitives that do so over a road are listed in data/photo-decks.json; each gets a plain underside.
const ROAD_CELL = 8;
function roadCells(roads) {
  const cells = new Set(), key = (x, z) => Math.floor(x / ROAD_CELL) + ',' + Math.floor(z / ROAD_CELL);
  for (const r of roads) if (r.k !== 'pedestrian') for (let i = 1; i < r.p.length; i++) {
    const [a, b] = [r.p[i - 1], r.p[i]], length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, nx = (b[1] - a[1]) / length, nz = -(b[0] - a[0]) / length;
    for (let d = 0; d <= length; d += ROAD_CELL / 2) for (let side = -r.w / 2 - 3; side <= r.w / 2 + 3; side += ROAD_CELL / 2) cells.add(key(a[0] - nz * d + nx * side, a[1] + nx * d + nz * side));
  }
  return (x, z) => cells.has(key(x, z));
}
const soffitMaterial = new THREE.MeshStandardNodeMaterial({ color: new THREE.Color(.42, .42, .43), roughness: .95 });
soffitMaterial.name = 'real-city-soffit';
function deckSoffit(object, ordinals, overRoad) {
  soffitMaterial.colorNode ||= undersideTone();
  const wanted = new Set(ordinals), positions = [], [a, b, c, edge, normal] = Array.from({ length: 5 }, () => new THREE.Vector3());
  object.updateMatrixWorld(true);
  let primitive = 0;
  object.traverse(mesh => {
    if (!mesh.isMesh || !wanted.has(primitive++)) return;
    const { index, attributes: { position } } = mesh.geometry, count = index?.count ?? position.count;
    for (let i = 0; i < count; i += 3) {
      [a, b, c].forEach((v, k) => v.fromBufferAttribute(position, index ? index.getX(i + k) : i + k).applyMatrix4(mesh.matrixWorld));
      if (Math.min(a.y, b.y, c.y) < 3.5 || Math.max(a.y, b.y, c.y) > 20) continue;
      normal.subVectors(b, a).cross(edge.subVectors(c, a)).normalize();
      if (normal.y < .7) continue;
      // Only what a driver can be under: roofs beside the road need no underside. A large face may cross a road between
      // its corners, so it is asked all over; its size alone turned podium roofs far from any road into brown ceilings.
      const span = Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a));
      const steps = Math.min(24, Math.ceil(span / ROAD_CELL));
      let over = false;
      for (let u = 0; u <= steps && !over; u++) for (let w = 0; w <= steps - u && !over; w++) over = overRoad(a.x + ((b.x - a.x) * u + (c.x - a.x) * w) / steps, a.z + ((b.z - a.z) * u + (c.z - a.z) * w) / steps);
      if (over) positions.push(a.x, a.y - .05, a.z, c.x, c.y - .05, c.z, b.x, b.y - .05, b.z);
    }
  });
  if (!positions.length) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(positions.map((_, i) => i % 3 === 1 ? -1 : 0), 3));
  return new THREE.Mesh(geometry, soffitMaterial);
}

async function sha256(buffer) {
  if (!globalThis.crypto?.subtle) return null;
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

async function readIndexedJson(url) {
  const response = await fetch(url);
  if (!response.ok) return null;
  const buffer = await response.arrayBuffer();
  return { value: JSON.parse(new TextDecoder().decode(buffer)), hash: await sha256(buffer) };
}
let meshoptWorker;
let geometryWorker = false;

function geometryDecoder() {
  if (!meshoptWorker) {
    // The upstream worker uses function.toString(), so its module must bypass JS minification.
    const url = new URL('./decoders/meshopt/meshopt_decoder.module.js', document.baseURI).href;
    const ready = import(/* @vite-ignore */ url).then(({ MeshoptDecoder: decoder }) => {
      decoder.useWorkers(1);
      geometryWorker = true;
      return decoder.ready.then(() => decoder);
    }).catch(() => MeshoptDecoder.ready.then(() => MeshoptDecoder));
    meshoptWorker = { supported: MeshoptDecoder.supported, ready,
      decodeGltfBufferAsync(...args) { return ready.then(decoder => decoder.decodeGltfBufferAsync(...args)); } };
  }
  return meshoptWorker;
}

export async function loadRealIndex() {
  try {
    const full = await readIndexedJson(ROOT + 'index.json');
    if (!full) return null;
    const index = full.value, sourceIndexHashes = { full: full.hash };
    // Keep original cells intact; verified non-overlapping source models form a separate overlay.
    try {
      const response = await readIndexedJson(ADDITIONS_ROOT + 'index.json');
      if (response) {
        const additions = response.value, keys = new Set(index.cells.map(c => c.k));
        sourceIndexHashes.additions = response.hash;
        if (additions.cell === index.cell) for (const cell of additions.cells) {
          const key = keys.has(cell.k) ? 'supplement:' + cell.k : cell.k;
          if (keys.has(key)) continue;
          index.cells.push({ ...cell, k: key, sourceKey: cell.k, supplemental: true }); keys.add(key);
        }
      }
    } catch { /* Missing supplemental data must not block the original city. */ }
    // Missing lite data must never prevent the original city from loading.
    try {
      const lite = await readIndexedJson(LITE_ROOT + 'index.json');
      index.liteCells = lite?.value.cells || [];
      sourceIndexHashes.lite = lite?.hash || null;
    } catch { index.liteCells = []; sourceIndexHashes.lite = null; }
    index.collisionIndexes = {};
    await Promise.all(['full', 'lite', 'additions'].map(async variant => {
      try {
        const sourceIndexHash = sourceIndexHashes[variant];
        if (!sourceIndexHash) return;
        const response = await readIndexedJson(COLLISION_ROOT + variant + '/index.json');
        const manifest = response?.value;
        if (!manifest || manifest.schema !== 2 || manifest.minY !== -0.1 || manifest.maxY !== 3 ||
          manifest.cells.some(cell => cell.sourceIndexHash !== sourceIndexHash || cell.roadMaskHash !== manifest.roadMaskHash)) return;
        index.collisionIndexes[variant] = { ...manifest, hash: response.hash, cells: new Map(manifest.cells.map(cell => [cell.key, cell])) };
      } catch { /* Missing or stale sidecars keep procedural buildings visible. */ }
    }));
    index.sourceIndexHashes = sourceIndexHashes;
    const cellsOf = name => fetch(`./data/${name}.json`).then(r => r.ok ? r.json() : null).then(json => json?.cells, () => null);
    [index.photoDecks, index.photoSpans] = await Promise.all([cellsOf('photo-decks'), cellsOf('photo-spans')]);
    return index;
  } catch {
    return null; // no converted data: the game runs on procedural buildings alone
  }
}

export function createRealCity(index, renderer, scene, proceduralCells, roads = []) {
  // Keep decoder scratch memory and in-flight cells bounded on touch devices.
  const trace = import.meta.env.DEV && new URLSearchParams(location.search).has('streamTrace') ? {
    events: [],
    start() { return performance.now(); },
    record(stage, start, duration, cell = null, async = false) {
      if (this.events.length < 32000) this.events.push({ stage, start, end: start + duration, duration, cell, async });
    },
    end(stage, start, cell = null, async = false) { this.record(stage, start, performance.now() - start, cell, async); },
  } : null;
  if (trace && PerformanceObserver.supportedEntryTypes?.includes('longtask')) {
    new PerformanceObserver(list => { for (const e of list.getEntries()) trace.record('longtask', e.startTime, e.duration); }).observe({ type: 'longtask' });
  }
  const mobile = matchMedia('(any-pointer: coarse)').matches;
  let maxParallel = mobile ? 1 : 2;
  const unloadMargin = mobile ? 25 : 80;
  // Mobile's 128 MB holds only two or three full Mong Kok cells, so a cell is releasable once past the zone's +30 m hysteresis; desktop keeps 75 to limit U-turn reloads.
  const RELEASE_MARGIN = mobile ? 30 : 75;
  // Immutable asset URLs already use the browser HTTP cache. Do not keep duplicate GLBs in JS RAM.
  const cacheLimit = 0, cachedBytes = 0;
  let cacheHits = 0, networkLoads = 0, upgrades = 0, downgrades = 0, swapping = 0, frameNo = 0, blockedCell = null, inFlightBytes = 0, maxInFlightBytes = 0, releasedBufferBytes = 0;
  const downloadedBytes = { lite: 0, full: 0, collision: 0 };
  const overRoad = roadCells(roads);
  const roadMaskHash = sha256(new TextEncoder().encode(JSON.stringify(roads.map(({ p, w, k, y }) => [p, w, k, y ?? null]))));
  const liteCells = new Map((index.liteCells || []).map(c => [c.k, c]));
  const ktx2 = modelTranscoder(renderer);
  const compressedTextures = Object.values(ktx2.workerConfig).some(Boolean);
  const workingBytes = (cell, level) => cellWorkingBytes(level === 'lite' ? cell.lite : cell, compressedTextures);
  const canLoad = (cell, level) => canStartCell(loading, maxParallel, inFlightBytes, workingBytes(cell, level), performance.memory);
  const loader = new GLTFLoader().setKTX2Loader(ktx2).setMeshoptDecoder(geometryDecoder());
  const cells = index.cells.map((c) => ({
    ...c, x: (c.ix + 0.5) * index.cell, z: (c.iz + 0.5) * index.cell,
    lite: liteCells.get(c.k), level: null, requestLevel: null, pressureSwap: false, fullWanted: false, failedLevels: new Set(),
    state: 'idle', object: null, collision: null, distance: Infinity, detailDistance: Infinity, refusedFrame: -1, aheadDistance: Infinity, controller: null, gpuBytes: 0, gpuEstimate: {}, priority: Infinity, routeDistance: Infinity, viewDistance: Infinity,
  }));
  const gpuBudgetBytes = mobile ? GPU_TEXTURE_BUDGET.mobile : GPU_TEXTURE_BUDGET.desktop;
  let gpuBytes = 0, gpuReservedBytes = 0, gpuPeakBytes = 0, gpuUploadedBytes = 0, transcodeScale = 1, fast = false;
  let collisionTarget = null;
  const sharp = mobile ? null : createSharpStreet(renderer, ktx2, index.cell, maps => forgetMaps(maps));
  let dataSaver = false;
  let loading = 0, loadWithin = 340, fullWithin = mobile ? 110 : 200;
  const photoRadius = mobile ? 350 : 500, viewAhead = mobile ? 500 : 650;
  const stale = cell => cell.distance > loadWithin + unloadMargin && !Number.isFinite(cell.routeDistance) && !Number.isFinite(cell.viewDistance) && (mobile || cell.aheadDistance > loadWithin);

  function modelURL(cell, level) {
    const source = level === 'lite' ? cell.lite : cell, root = cell.supplemental ? ADDITIONS_ROOT : level === 'lite' ? LITE_ROOT : ROOT;
    return root + source.f + (source.h ? '?v=' + source.h : '');
  }

  async function readCell(cell, level, signal) {
    networkLoads++;
    const buffer = await fetchStreamBuffer(modelURL(cell, level), signal, { onCacheHit() { cacheHits++; networkLoads--; } });
    downloadedBytes[level] += buffer.byteLength;
    return buffer;
  }

  const collisionPath = (root, entry) => `${root}/${entry.file}?v=${entry.sha256}`;
  async function readCollision(cell, level, signal) {
    const variant = collisionVariant(cell, level), manifest = index.collisionIndexes?.[variant.root];
    const entry = manifest?.cells.get(variant.key), source = level === 'lite' ? cell.lite : cell;
    const expectedRoadMaskHash = await roadMaskHash;
    if (!entry || !expectedRoadMaskHash || manifest.roadMaskHash !== expectedRoadMaskHash ||
      entry.roadMaskHash !== expectedRoadMaskHash || entry.sourceHash !== source?.h ||
      entry.sourceIndexHash !== index.sourceIndexHashes?.[variant.root]) return null;
    const sidecar = await loadRealCollision(collisionPath(variant.root, entry), signal, entry.sha256);
    if (!sidecar) return null;
    sidecar.sourcePrimitives = entry.sourcePrimitives;
    sidecar.maskedPrimitives = entry.maskedPrimitives;
    sidecar.entry = entry;
    downloadedBytes.collision += sidecar.bytes;
    return sidecar;
  }

  function collisionKey(cell) {
    return cell.supplemental && cell.k.startsWith('supplement:') ? 'supplement:' + (cell.sourceKey || cell.k.slice(11)) : cell.k;
  }

  function setCellCollision(cell, collision) {
    if (collisionTarget?.setRealCell) collisionTarget.setRealCell(collisionKey(cell), collision ? { vertices: collision.vertices, indices: collision.indices } : null);
  }

  // The photos were taken by day. At night the wall itself falls dark, and what is bright or strongly coloured in the
  // photo up to sign height (real signboards, shopfronts, light boxes) shines with its own colours. Nothing is drawn on.
  const height = positionWorld.y, photo = diffuseColor.rgb;
  const brightest = photo.r.max(photo.g).max(photo.b), vivid = brightest.sub(photo.r.min(photo.g).min(photo.b)).div(brightest.max(.02));
  const upright = smoothstep(.5, .8, abs(normalWorld.y).oneMinus()); // roofs, canopies and awning tops are not lit signs
  const shopLight = smoothstep(.12, .5, brightest).mul(smoothstep(3.2, 5.5, height).oneMinus()).mul(vivid.mul(.6).add(.5));
  const signLight = smoothstep(.45, .75, vivid).mul(smoothstep(.1, .35, brightest)).mul(smoothstep(9, 18, height).oneMinus()).mul(1.5);
  // Levels follow photos of this road at 10 pm: the walls stay readable to the top, warm where the street lamps reach
  // and grey above, and very few rooms are lit. Black walls under a grid of lit rooms looked generated, not photographed.
  const streetLit = mix(vec3(.20, .185, .17), vec3(.13, .135, .155), smoothstep(4, 34, height));
  const shone = shopLight.mul(1.5).max(signLight);
  const nightGlow = photo.max(0).pow(.85).mul(streetLit).add(photo.mul(shone.div(brightest.mul(shone).mul(.9).add(1))).mul(upright)); // a white shop keeps its picture instead of burning out
  // By day they already hold their own shading, so part of the photo shows as it is or shaded walls turn black.
  // By day dark window glass mirrors the street: sky when the view glances upwards, the pale block opposite when level.
  // Only photo pixels that are dark or blue-green glass do it, more at a glancing angle, so concrete and shops stay matt.
  const day = night.oneMinus(), toEye = cameraPosition.sub(positionWorld).normalize(), facing = abs(toEye.dot(normalWorld));
  const mirrored = toEye.negate().reflect(normalWorld), tinted = smoothstep(.02, .10, photo.g.max(photo.b).sub(photo.r));
  const glass = smoothstep(.02, .11, brightest).oneMinus().max(tinted.mul(smoothstep(.10, .32, brightest).oneMinus()).mul(.8)).mul(upright).mul(smoothstep(3.4, 4.6, height));
  const mirror = mix(vec3(.30, .31, .31), mix(vec3(.62, .70, .78), vec3(.26, .42, .66), smoothstep(.25, .9, mirrored.y)), smoothstep(-.02, .22, mirrored.y));
  const sheen = mirror.mul(glass).mul(facing.oneMinus().pow(4).mul(.42).add(.035)).mul(overcast.mul(-.35).add(1)).mul(day);
  // The photos stop at about 10 cm a pixel. Close up, fine grain keeps a wall reading as render or tile, not as a blur.
  const wallAlong = vec2(normalWorld.z, normalWorld.x.negate()).normalize(), wallAt = vec2(dot(positionWorld.xz, wallAlong), height);
  const near = smoothstep(.004, .022, fwidth(wallAt.x).max(fwidth(wallAt.y))).oneMinus();
  const grainMap = groundTexture(), grit = texture(grainMap, wallAt.div(1.3)).r.sub(.46).mul(.20).add(texture(grainMap, wallAt.div(9)).b.sub(.5).mul(.16));
  // Street photos were exposed for the sky, so shaded walls came out near black; lift them the way an eye would.
  const lifted = colour => mix(colour, colour.max(0).pow(.88).mul(1.0), day).mul(grit.mul(near).mul(upright).add(1));
  const glow = mix(photo.mul(DAY_PHOTO), nightGlow, night).add(sheen);
  // The lite photos are 16 times smaller than the originals, too soft to show a window. Their upper floors get windows
  // drawn from the wall position instead, which stay sharp at any distance: the photo only supplies the wall colour.
  // Sizes are game values. Strongly coloured surfaces (scaffold nets, billboards) and everything below 9 m stay photo:
  // the shops are real ones, so they are never replaced by drawn stand-ins.
  const drawnWindows = () => {
    const wall = smoothstep(.75, .9, abs(normalWorld.y).oneMinus());
    const along = vec2(normalWorld.z, normalWorld.x.negate()).normalize();
    const cell = vec2(dot(positionWorld.xz, along).div(2.1), positionWorld.y.div(3)), at = fract(cell), blur = fwidth(cell).max(1e-4);
    const band = (value, width, from, to) => smoothstep(float(from).sub(width), float(from).add(width), value)
      .mul(smoothstep(float(to).sub(width), float(to).add(width), value).oneMinus());
    const high = materialColor.r.max(materialColor.g).max(materialColor.b), low = materialColor.r.min(materialColor.g).min(materialColor.b);
    const plain = smoothstep(.45, .65, high.sub(low).div(high.max(.02))).oneMinus();
    const upper = smoothstep(8.9, 9.1, positionWorld.y).mul(wall).mul(plain).mul(smoothstep(.25, .6, blur.x.max(blur.y)).oneMinus());
    const room = fract(sin(dot(floor(cell), vec2(12.9898, 78.233))).mul(43758.5453));
    const frame = band(at.x, blur.x, .16, .84).mul(band(at.y, blur.y, .28, .82)).mul(upper);
    const pane = band(at.x, blur.x, .19, .485).add(band(at.x, blur.x, .515, .81)).mul(band(at.y, blur.y, .31, .79)).mul(upper);
    const color = mix(mix(materialColor, materialColor.mul(1.25).add(.03), frame), materialColor.mul(.3).add(vec3(.02, .03, .04).mul(room.add(.6))), pane);
    const lamp = mix(vec3(1, .72, .42), vec3(.72, .86, 1), step(.97, room)).mul(step(.93, room)).mul(.32);
    return { color, light: lamp.mul(pane).mul(night) };
  };
  // Sharp photos keep their own windows: at night a window-sized patch of dark glass is lit in some rooms.
  const roomLight = () => {
    const along = vec2(normalWorld.z, normalWorld.x.negate()).normalize();
    const cell = vec2(dot(positionWorld.xz, along).div(2.1), height.div(3)), at = fract(cell), blur = fwidth(cell).max(1e-4);
    const room = fract(sin(dot(floor(cell), vec2(12.9898, 78.233))).mul(43758.5453));
    const band = (value, width, from, to) => smoothstep(float(from).sub(width), float(from).add(width), value).mul(smoothstep(float(to).sub(width), float(to).add(width), value).oneMinus());
    const pane = band(at.x, blur.x, .19, .485).add(band(at.x, blur.x, .515, .81)).mul(band(at.y, blur.y, .31, .79)).mul(smoothstep(.25, .6, blur.x.max(blur.y)).oneMinus());
    // Strong colour is a banner or a sign, not glass: no lit rooms on it.
    const glass = smoothstep(.04, .14, brightest).oneMinus().mul(smoothstep(.45, .65, vivid).oneMinus()).mul(smoothstep(8.9, 9.1, height)).mul(upright);
    return mix(vec3(1, .72, .42), vec3(.72, .86, 1), step(.97, room)).mul(step(.94, room)).mul(.32).mul(pane).mul(glass).mul(night);
  };
  // Where the survey had no photo it filled the wall with one flat tone (red equal to green) and left the underside of
  // canopies near black. Those faces become plain weathered render: panel joints, rain streaks and a dirty foot. No
  // shop, window or sign is drawn, because nobody photographed what is there.
  // The filler is exactly sRGB 60,60,60 in the survey's own files and 59 or 61, all three channels equal, in every
  // compressed page. A wider range catches real dark stone, painted steel and black sign boards, which then break out
  // in pale flecks (the Langham Place wall over Shanghai Street did).
  // One flat pixel proves nothing (photos have some too), so eight neighbours a few texels away vote on it. They are
  // read through a material reference, not a texture node, to keep the one shared shader graph.
  const ownPhoto = materialReference('map', 'texture'), RING = [[1, 0], [.7, .7], [0, 1], [-.7, .7], [-1, 0], [-.7, -.7], [0, -1], [.7, -.7]];
  const unphotographed = Fn(([tone], builder) => {
    ownPhoto.getNodeType(builder);
    const photo = ownPhoto.node, at = uv(), texel = vec2(1).div(vec2(photo.size(int(0)))), spread = texel.mul(7).max(fwidth(at).mul(1.5));
    const differs = (a, b) => { const d = abs(a.sub(b)); return d.r.add(d.g).add(d.b); };
    // 58.5 to 61.5 in linear light, equal in all channels; `soft` eases the limits for the pixel itself.
    const filler = (c, soft) => step(.0428 - soft, c.r).mul(step(c.r, .0476 + soft)).mul(step(abs(c.r.sub(c.g)), .0006 + soft)).mul(step(abs(c.r.sub(c.b)), .0006 + soft));
    // Neighbouring samples round a ring that are both exactly the same filler tone.
    const runs = ring => ring.reduce((sum, c, i) => sum.add(step(differs(c, ring[(i + 1) % 8]), .0008)
      .mul(filler(c, 0))), float(0));
    const ring = RING.map(([x, y]) => photo.sample(at.add(spread.mul(vec2(x, y)))).rgb.toVar());
    let votes = float(0);
    for (const c of ring) votes = votes.add(filler(c, 0));
    const even = filler(tone, .0003);
    // Anything darker than the filler is a real dark place: a doorway, a station entrance.
    // Compression smears the flat tone where it meets a photo: a dark pixel beside a run of
    // exactly that tone belongs to it. Dark doorways and glass in real photos are never that even.
    const beside = runs(ring).toVar(), fringe = smoothstep(2.6, 3.4, beside).mul(smoothstep(.055, .1, tone.r.max(tone.g).max(tone.b)).oneMinus());
    // Filler covers whole walls; the flat patches of a compressed sign board are a few texels wide. So a second ring
    // three times as far out is added to the score, asked only where the first one already sees filler: the edge of a
    // filled wall still passes, a patch does not.
    const flat = smoothstep(3.4, 4.4, votes).mul(even), blank = flat.max(fringe).toVar(), dx = dFdx(at), dy = dFdy(at);
    If(blank.greaterThan(0), () => {
      const far = RING.map(([x, y]) => photo.sample(at.add(spread.mul(vec2(x, y)).mul(3))).grad(dx, dy).rgb.toVar());
      const wide = runs(far).mul(1.5);
      blank.assign(flat.mul(smoothstep(8.5, 10, votes.add(wide))).max(fringe.mul(smoothstep(6, 7, beside.add(wide)))));
    });
    return blank.mul(ownPhoto.a.mul(0).add(1));
  });
  const surveyed = colour => {
    const tone = materialColor, top = tone.r.max(tone.g).max(tone.b), under = smoothstep(.55, .8, normalWorld.y.negate());
    const blank = unphotographed(tone);
    const panel = wallAt.div(vec2(1.8, 1.2)), blur = fwidth(panel).max(1e-4), at = fract(panel), rim = at.min(at.oneMinus());
    const joint = smoothstep(blur.x.mul(.5).add(.006), blur.x.add(.02), rim.x).min(smoothstep(blur.y.mul(.5).add(.008), blur.y.add(.026), rim.y));
    const seen = smoothstep(.12, .4, blur.x.max(blur.y)).oneMinus(); // too fine to draw far away
    const streaks = texture(grainMap, vec2(wallAt.x.div(5), height.div(46))).b.mul(.55).add(.72), foot = smoothstep(0, 1.1, height).mul(.3).add(.7);
    const render = mix(vec3(.175, .168, .155), vec3(top), smoothstep(.09, .15, top)).mul(streaks).mul(foot).mul(mix(float(1), joint.mul(.2).add(.8), seen)).mul(night.mul(-.5).add(1));
    const soffit = undersideTone().mul(.45);
    return mix(mix(colour, render, blank.mul(upright)), soffit, under.mul(smoothstep(.05, .13, top).oneMinus()));
  };
  const windows = drawnWindows(), liteColour = lifted(surveyed(windows.color)), fullColour = lifted(surveyed(materialColor)), litGlow = glow.add(windows.light), fullGlow = glow.add(roomLight());
  const facade = (map, lite) => {
    const mat = new THREE.MeshStandardNodeMaterial({ map, roughness: 0.85, metalness: 0 });
    // Reads the already-sampled facade colour instead of naming this texture, so every atlas shares one
    // shader graph: a node of its own per atlas made each arriving cell rebuild dozens of materials (0.3-0.6 s).
    mat.name = 'real-city-facade';
    mat.colorNode = lite ? liteColour : fullColour;
    mat.emissiveNode = lite ? litGlow : fullGlow;
    return mat;
  };

  // Resolved once per cell: this runs for many cells every frame.
  const cachedAt = (cell, level) => {
    const urls = cell.mapURLs ||= {
      full: new URL(ROOT + cell.f + '?v=' + cell.h, document.baseURI).href,
      lite: cell.lite && new URL(LITE_ROOT + cell.lite.f + '?v=' + cell.lite.h, document.baseURI).href,
    };
    return cachedMapURLs.has(urls[level]);
  };
  // A cell the player has downloaded is the standard while driving, online or not: only a lite holder with data saver
  // off may still fetch full facades near the car. A cell with no download streams as before.
  function offlineLevel(cell, level) {
    if (fullWithin === 0 && cell.lite) return 'lite';
    if (cell.supplemental || !cell.lite) return level;
    const full = cachedAt(cell, 'full'), lite = cachedAt(cell, 'lite');
    if (navigator.onLine && ((!full && !lite) || (!full && !dataSaver))) return level;
    if (level === 'lite' ? lite : full) return level;
    return (level === 'lite' ? full : lite) ? (level === 'lite' ? 'full' : 'lite') : level;
  }
  // Data saver only protects the network: a full cell already on the device costs nothing to show.
  const savesData = cell => dataSaver && !cachedAt(cell, 'full');
  const gpuEstimate = (cell, level) => cell.gpuEstimate[level] || atlasBudgetBytes(level === 'lite' ? cell.lite : cell, level, compressedTextures) * transcodeScale;
  function makeGpuRoom(cell, bytes) {
    // Reject an impossible upgrade before evicting anything, keeping the nearest complete view intact.
    const victims = gpuEvictions(cells, cell, gpuBytes, gpuReservedBytes, bytes, gpuBudgetBytes);
    if (!victims) return false;
    for (const victim of victims) unload(victim);
    return true;
  }
  let gpuRefused = false;
  const detail = { x: 0, z: 0 };
  function startLoad(cell, level) {
    gpuRefused = false;
    if (!canLoad(cell, level)) return false;
    if (!makeGpuRoom(cell, gpuEstimate(cell, level))) {
      gpuRefused = true;
      if (level === 'full' && cell.lite && !cell.object && !cell.failedLevels.has('lite')) return startLoad(cell, 'lite');
      return false;
    }
    load(cell, level); return true;
  }
  function canDowngrade(cell) {
    if (!canLoad(cell, 'lite') || !swapFits(gpuBytes, gpuReservedBytes, gpuBudgetBytes, cell.gpuBytes, gpuEstimate(cell, 'lite'))) return false;
    if (navigator.onLine) return true;
    const { root, key } = collisionVariant(cell, 'lite');
    const entry = index.collisionIndexes?.[root]?.cells.get(key);
    return hasCachedSwapAssets(cachedMapURLs, new URL(modelURL(cell, 'lite'), document.baseURI).href,
      entry && new URL(COLLISION_ROOT + collisionPath(root, entry), document.baseURI).href);
  }
  // Keep one pressure swap in flight, with the far full resident until lite is ready.
  function startDowngrade() {
    if (!blockedCell || fast || dataSaver || fullWithin === 0 || loading >= maxParallel || swapping) return;
    const victim = detailRelease(cells, fullWithin, RELEASE_MARGIN, canDowngrade);
    if (victim) load(victim, 'lite', true);
  }
  async function load(cell, level, swap = false) {
    if (swap) swapping++;
    cell.state = 'loading'; cell.requestLevel = level; cell.pressureSwap = swap; loading++;
    let gpuReservation = gpuEstimate(cell, level), uploaded = 0;
    gpuReservedBytes += gpuReservation;
    const reserved = workingBytes(cell, level);
    inFlightBytes += reserved; maxInFlightBytes = Math.max(maxInFlightBytes, inFlightBytes);
    const controller = cell.controller = new AbortController();
    let object = null, buffer = null;
    try {
      let phase = trace?.start();
      let collision = null;
      collision = await readCollision(cell, level, controller.signal);
      trace?.end('collision', phase, cell.k, true);
      if (controller.signal.aborted || stale(cell)) return;
      if (!collision) {
        cell.failedLevels.add(level);
        cell.state = cell.object ? 'ready' : 'idle';
        return;
      }
      phase = trace?.start();
      buffer = await readCell(cell, level, controller.signal);
      trace?.end('download', phase, cell.k, true);
      if (controller.signal.aborted || stale(cell)) return;
      phase = trace?.start();
      const gltf = await loader.parseAsync(buffer, cell.supplemental ? ADDITIONS_ROOT : level === 'lite' ? LITE_ROOT : ROOT);
      object = gltf.scene;
      // r172 slices every bufferView; neither the input GLB nor its binary chunk backs live geometry.
      releasedBufferBytes += releaseBuffer(buffer);
      buffer = null;
      const binary = gltf.parser.extensions.KHR_binary_glTF;
      if (binary) { releasedBufferBytes += releaseBuffer(binary.body); binary.body = null; }
      gltf.parser.cache.removeAll();
      trace?.end('decode', phase, cell.k, true);
      // Decoding cannot be aborted; discard its result before any GPU upload if we drove away.
      if (controller.signal.aborted || stale(cell)) return;
      phase = trace?.start();
      const { root, key } = collisionVariant(cell, level), spans = index.photoSpans?.[root + '/' + key];
      const bridges = cutSpans(object, spans || [], collision.drawMasks);
      applyDrawMasks(object, collision, bridges.faces);
      const cuts = CARRIAGEWAY_CUTS[cell.sourceKey || cell.k];
      if (cuts) cutCarriageway(object, cuts);
      const indices = new Set();
      const materials = new Map();
      const decks = index.photoDecks?.[root + '/' + key];
      const soffit = decks && deckSoffit(object, decks, overRoad);
      if (bridges.meshes.length) object.add(...bridges.meshes);
      object.traverse((o) => {
        if (!o.isMesh) return;
        const index = o.geometry.index;
        // Three r172 destroys shared indices twice when streamed meshes are disposed together.
        if (index && indices.has(index)) o.geometry.setIndex(index.clone());
        else if (index) indices.add(index);
        const original = o.material;
        if (original.name === UNDERSIDE) return;
        if (!materials.has(original)) {
          // Flying along a street sees every wall at a slant, where plain filtering smears the photo into streaks.
          if (original.map) original.map.anisotropy = mobile ? 2 : 8;
          const wall = facade(original.map, level === 'lite' && !!cell.lite);
          wall.userData.page = original.name; // which atlas page this is, for the sharp one that may replace it
          materials.set(original, wall);
        }
        o.material = materials.get(original);
        o.castShadow = o.receiveShadow = true;
      });
      for (const original of materials.keys()) original.dispose();
      if (soffit) object.add(soffit);
      keepPhotoIndices16Bit(object, renderer);
      releasePhotoGeometryAfterUpload(object, renderer);
      trace?.end('prepare', phase, cell.k);
      // A cell can contain dozens of atlases. Upload one per frame per in-flight cell,
      // instead of making the first visible frame upload the entire block of buildings.
      const footprint = textureFootprint(object);
      cell.gpuEstimate[level] = footprint.bytes;
      transcodeScale = footprint.bytes / atlasBudgetBytes(level === 'lite' ? cell.lite : cell, level, compressedTextures) || transcodeScale;
      gpuReservedBytes -= gpuReservation;
      if (!(swap ? swapFits(gpuBytes, gpuReservedBytes, gpuBudgetBytes, cell.gpuBytes, footprint.bytes) : makeGpuRoom(cell, footprint.bytes))) { gpuReservation = 0; return; }
      gpuReservation = footprint.bytes; gpuReservedBytes += gpuReservation;
      object.userData.textureFootprint = footprint;
      const maps = new Set([...materials.values()].map(material => material.map).filter(Boolean));
      for (const map of maps) {
        await new Promise(requestAnimationFrame);
        if (controller.signal.aborted || stale(cell)) return;
        phase = trace?.start();
        renderer.initTexture(map);
        // WebGPU writeTexture copies the source bytes before returning. These immutable cell
        // atlases never need a CPU copy again; retain mip dimensions and measured GPU bytes.
        // WebGL keeps its payload for context restoration. Device loss requires a page reload.
        if (renderer.backend.isWebGPUBackend) releasedBufferBytes += releaseUploadedMips(map);
        const bytes = textureBytes(map);
        uploaded += bytes; gpuUploadedBytes += bytes;
        gpuPeakBytes = Math.max(gpuPeakBytes, gpuBytes + gpuUploadedBytes);
        trace?.end('upload', phase, cell.k);
      }
      // Both scene changes are synchronous: a rendered frame always has one complete version.
      if (cancelWantedSwap(cell) || controller.signal.aborted || stale(cell)) return;
      phase = trace?.start();
      const previous = cell.object;
      if (cell.level === 'lite' && level === 'full') upgrades++;
      if (swap) downgrades++;
      const collisionPhase = trace?.start();
      setCellCollision(cell, collision);
      trace?.end('collision-attach', collisionPhase, cell.k);
      scene.add(object);
      gpuBytes += footprint.bytes - cell.gpuBytes; cell.gpuBytes = footprint.bytes;
      cell.object = object; cell.collision = collision; cell.level = level; cell.state = 'ready';
      if (previous) { scene.remove(previous); disposeObject(previous); }
      const stand = proceduralCells.get(cell.k);
      if (stand) { stand.visible = false; if (stand.userData.fill) stand.userData.fill.visible = true; }
      trace?.end('attach', phase, cell.k);
    } catch (err) {
      if (!controller.signal.aborted) {
        console.error('real city cell failed', cell.f, err);
        cell.failedLevels.add(level);
        cell.state = cell.object ? 'ready' : 'failed';
      }
    } finally {
      if (object && cell.object !== object) disposeObject(object);
      if (cell.state === 'loading') cell.state = cell.object ? 'ready' : 'idle';
      cell.controller = null; cell.requestLevel = null; cell.pressureSwap = false;
      releasedBufferBytes += releaseBuffer(buffer);
      buffer = null;
      gpuReservedBytes -= gpuReservation; gpuUploadedBytes -= uploaded;
      inFlightBytes -= reserved;
      if (swap) swapping--;
      loading--;
    }
  }

  // r172 clones these shared templates before updating the per-material texture binding.
  // Keep a tiny valid texture there instead of resurrecting a disposed cell atlas.
  const emptyMap = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  emptyMap.needsUpdate = true;

  function forgetMaps(maps) {
    for (const state of renderer._nodes?.nodeBuilderCache.values() || []) {
      for (const group of state.bindings) for (const binding of group.bindings) {
        if (maps.has(binding.texture)) binding.texture = emptyMap;
        if (binding.textureNode && maps.has(binding.textureNode.value)) binding.textureNode.value = emptyMap;
      }
    }
  }

  function disposeObject(object) {
    sharp?.drop(object); // its ordinary pages go back on the walls first, so both are released
    const phase = trace?.start();
    const geometries = new Set(), materials = new Set(), maps = new Set(), buffers = new Set();
    object.traverse((o) => {
      if (!o.isMesh) return;
      geometries.add(o.geometry);
      for (const material of Array.isArray(o.material) ? o.material : [o.material]) {
        materials.add(material);
        if (material.map) maps.add(material.map);
      }
    });
    forgetMaps(maps);
    for (const geometry of geometries) {
      for (const attribute of [...Object.values(geometry.attributes), geometry.index]) {
        const array = attribute?.array || attribute?.data?.array;
        if (array) buffers.add(array.buffer);
      }
      geometry.dispose();
    }
    for (const map of maps) {
      map.dispose();
      // These textures belong to this parsed cell. Release CPU transcode payloads as well as GPU storage.
      if (map.isCompressedTexture) {
        for (const mip of map.mipmaps) if (mip.data) buffers.add(mip.data.buffer);
        map.mipmaps = []; map.source.data = null;
      }
    }
    for (const material of materials) if (material !== soffitMaterial) { material.dispose(); material.map = null; }
    // GLTF parsers own their buffers per cell; no live neighbouring cell shares these views.
    for (const buffer of buffers) releasedBufferBytes += releaseBuffer(buffer);
    object.clear();
    trace?.end('dispose', phase);
  }

  function unload(cell) {
    const phase = trace?.start();
    setCellCollision(cell, null);
    cell.collision = null;
    scene.remove(cell.object);
    disposeObject(cell.object);
    gpuBytes -= cell.gpuBytes; cell.gpuBytes = 0;
    cell.object = null; cell.level = null; cell.state = cell.controller ? 'loading' : 'idle';
    const stand = proceduralCells.get(cell.k);
    if (stand) { stand.visible = true; if (stand.userData.fill) stand.userData.fill.visible = false; }
    trace?.end('unload', phase, cell.k);
  }

  // A place about to be seen from above (route-shot.js): its photo buildings arrive early and stay.
  let watched = null;
  // `soon` is where the camera will be when a photo asked for now has arrived: sharp photos are kept round both places.
  function update(x, z, heading = 0, speed = 0, route = null, viewHeading = heading, soon = null) {
    const wasFast = fast; fast = fastDetail(fast, speed);
    if (fast && !wasFast) for (const cell of cells) if (cell.lite && cell.requestLevel === 'full') cell.controller?.abort();
    const routed = route?.length > 0;
    const near = [];
    const lead = mobile ? 0 : Math.min(Math.abs(speed) * 3, 120) * Math.sign(speed);
    const aheadX = x + Math.sin(heading) * lead, aheadZ = z + Math.cos(heading) * lead;
    if (soon) { detail.x = soon.x; detail.z = soon.z; } else detailPoint(x, z, heading, speed, mobile, detail);
    frameNo++; blockedCell = null;
    let ahead = null, hasPrefetch = false;
    for (const cell of cells) {
      const d = cell.distance = Math.hypot(cell.x - x, cell.z - z);
      // Full-detail zone is the car's circle joined with one around the point ahead; same +30 m release hysteresis.
      const detailD = cell.detailDistance = Math.min(d, Math.hypot(cell.x - detail.x, cell.z - detail.z));
      cell.aheadDistance = Math.hypot(cell.x - aheadX, cell.z - aheadZ);
      // Keep low-detail coverage around corners too; view lead gives new front cells time to arrive.
      cell.viewDistance = d < photoRadius ? d : viewCellDistance(cell, x, z, viewHeading, viewAhead);
      if (watched && Math.hypot(cell.x - watched.x, cell.z - watched.z) < (mobile ? 150 : watched.reach || 240)) cell.viewDistance = Math.min(cell.viewDistance, d);
      cell.routeDistance = routed ? routeCellDistance(cell, x, z, route) : Infinity;
      cell.priority = d + ((cell.x - x) * Math.sin(heading) + (cell.z - z) * Math.cos(heading) < 0 ? 75 : 0);
      // Only the explicit low tier replaces resident full cells with their complete lite variant.
      if (fullWithin === 0) cell.fullWanted = false;
      else if (detailD < fullWithin) cell.fullWanted = true;
      else if (detailD > fullWithin + 30) cell.fullWanted = false;
      if (cell.object && stale(cell)) unload(cell);
      if (cell.controller) {
        if (!cancelWantedSwap(cell) && stale(cell)) cell.controller.abort();
      } else if (((d < loadWithin || (cell.object && cell.fullWanted)) && cell.level !== 'full') || (fullWithin === 0 && cell.lite && cell.level === 'full')) {
        // Give visible buildings their photo facade before spending time on nearby full upgrades. A resident lite
        // that is wanted sharp qualifies beyond loadWithin too (the zone reaches ahead of the car); a missing photo does not.
        const level = offlineLevel(cell, cell.lite && !cell.failedLevels.has('lite') && (fullWithin === 0 || savesData(cell) || fast || !cell.fullWanted || !cell.object) ? 'lite' : 'full');
        if (cell.level !== level && !cell.failedLevels.has(level)) {
          // The real shopfronts beside the car sharpen straight after the light photos of its own block, not after the whole district.
          const beside = cell.object && cell.fullWanted && level === 'full' && detailD < BESIDE;
          near.push([beside ? detailD + BESIDE : cell.object ? detailD + loadWithin : d, cell, level, beside]);
        }
      }
      if (d >= loadWithin && (Number.isFinite(cell.viewDistance) || Number.isFinite(cell.routeDistance))) {
        if (cell.controller) hasPrefetch = true;
        else if (!cell.object && !cell.failedLevels.has(cell.lite ? 'lite' : 'full') && (!ahead || d < ahead.distance)) ahead = cell;
      }
    }
    near.sort((a, b) => a[0] - b[0]);
    for (const [, cell, level, beside] of near) { if (loading >= maxParallel) break; if (!cell.object || beside || (fullWithin === 0 && level === 'lite')) startLoad(cell, level); }
    // Sharpening a resident facade comes before distant photos so the street ahead is sharp on arrival. On desktop a
    // waiting prefetch keeps one of the two slots by design (a slow far photo must not starve behind sharpening);
    // the single mobile slot goes to sharpening first.
    const prefetchWaiting = !hasPrefetch && ahead;
    sharpen(near, true, prefetchWaiting && maxParallel > 1 ? 1 : 0);
    if (mobile) startDowngrade();
    // One view/route request at a time.
    if (prefetchWaiting && loading < maxParallel) {
      const level = offlineLevel(ahead, ahead.lite ? 'lite' : 'full');
      startLoad(ahead, level);
    }
    sharpen(near, false, 0);
    if (!mobile) startDowngrade();
    sharp?.update(cells, x, z, heading, !fast && !dataSaver && loading < maxParallel);
  }

  // A wanted upgrade the GPU refused this frame is not retried in the same frame; the first refusal is the nearest.
  function sharpen(near, wantedOnly, reserve) {
    for (const [, cell, level] of near) {
      if (loading >= maxParallel - reserve) break;
      if (!cell.object || cell.controller || (wantedOnly && !cell.fullWanted) || cell.refusedFrame === frameNo) continue;
      if (startLoad(cell, level)) continue;
      if (gpuRefused) {
        cell.refusedFrame = frameNo;
        if (level === 'full' && cell.fullWanted && upgradeFits(gpuEstimate(cell, 'full'), cell.gpuBytes, gpuBudgetBytes)) blockedCell ||= cell;
      }
    }
  }

  function setDataSaver(value) {
    if (dataSaver === value) return;
    dataSaver = value;
    // Cancel full downloads when lite data is sufficient; resident detail changes atomically.
    if (dataSaver) for (const cell of cells) {
      if (cell.lite && cell.requestLevel === 'full') cell.controller?.abort();
    }
  }

  function setLoadRadius(radius, fullRadius = fullWithin) {
    loadWithin = radius; fullWithin = fullRadius;
    if (fullWithin === 0) for (const cell of cells) {
      cell.fullWanted = false;
      if (cell.lite && cell.requestLevel === 'full') cell.controller?.abort();
    }
  }

  return { update, cells, trace, watch(place) { watched = place; }, setDataSaver, setLoadRadius, setParallel(n) { maxParallel = n; }, sharp,
    setCollisionTarget(target) {
      collisionTarget = target;
      if (target?.setRealCell) for (const cell of cells) if (cell.object && cell.collision) setCellCollision(cell, cell.collision);
    },
    get stats() { return { mobile, fast, gpuBytes, gpuUploadedBytes, gpuReservedBytes, gpuPeakBytes, gpuBudgetBytes, downgrades, photoRadius, viewAhead, dataSaver, loading, cacheHits, networkLoads, cachedBytes, cacheLimit, loadWithin, fullWithin, maxParallel, inFlightBytes, maxInFlightBytes, releasedBufferBytes, upgrades, downloadedBytes: { ...downloadedBytes }, geometryWorker }; } };
}
