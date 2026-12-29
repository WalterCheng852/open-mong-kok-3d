// Puts the whole map together: ground, buildings, trees, signs and road paint. This is the part to reuse in another
// project; it needs a renderer, a scene and a camera, and knows nothing about drones.
import * as THREE from 'three';
import { createHydPavement } from '../hyd-pavement.js';
import { createCrossingGaps } from '../crossing-gaps.js';
import { createStreetEnvironment } from '../envmap.js';
import { SUN } from '../sun-shade.js';
import { createStreetscape } from '../streetscape.js';
import { nearInstances } from '../near-instances.js';
import { castsAndReceives, createSunShadow } from '../sun-shadow.js';
import { createRoadEnds } from '../roadends.js';
import { createSkyline } from '../skyline.js';
import { createLandcover, createBoundaries } from '../landcover.js';
import { createWorld, night, wet, overcast, fixtureClearance } from '../world.js';
import { markDecks } from '../elevated.js';
import { loadRealIndex, createRealCity } from '../realcity.js';
import { GPU_TEXTURE_BUDGET } from '../stream-detail.js';
import { createRoadSigns } from '../roadsigns.js';
import { createSignals } from '../signals.js';
import { createRoadMarks } from '../roadmarks.js';
import { createNoEntry } from '../no-entry.js';
import { createInterchangeGround } from '../interchange-ground.js';
import { createPlanterWalls } from '../planter-walls.js';
import { createRailings } from '../railings.js';
import { createKerbs } from '../kerbs.js';
import { createRoadBeds } from '../road-beds.js';
import { bakeLampLight, createLampLight } from '../lamp-light.js';
import { createStreetLife } from '../street-life.js';
import { packMesh } from '../pack-mesh.js';
import { createOcclusion } from '../occlusion.js';

const json = name => fetch(`./data/${name}.json`).then(r => r.ok ? r.json() : null).catch(() => null);
const mix = (a, b, t) => a + (b - a) * t;

export async function createCity({ renderer, scene, camera, onCell = () => {}, onLoad = () => {}, radius = 600, sharpRadius = 230, textureBudget = 1.2e9, streetLife = 1, voxels }) {
  onLoad(.05);
  const [roads, decks, pavement, lampPosts, trees, crossings, photoGaps, busStops, roadLines, stops, turns, arrows, boxes, marks, limits, photoSkirts] = await Promise.all(
    ['mongkok', 'elevated-drivable', 'hyd-pavement', 'hyd-lampposts', 'hyd-trees', 'td-crossings', 'photo-gaps', 'bus-stops', 'td-road-lines', 'stops', 'turns', 'td-turn-arrows', 'td-yellow-boxes', 'td-street-marks', 'speed-limits', 'photo-skirts'].map(json));
  const data = markDecks(roads, decks);
  data.pavement = createHydPavement(pavement);
  data.crossingGaps = crossings?.stripes ? createCrossingGaps(crossings.stripes) : null;
  data.trees = trees?.trees; data.lampPosts = lampPosts?.posts;
  data.roadLines = roadLines?.lines; data.busStops = busStops?.stops;

  const hemi = new THREE.HemisphereLight(), sun = new THREE.DirectionalLight();
  sun.position.copy(SUN).multiplyScalar(500);
  scene.background = new THREE.Color(); scene.fog = new THREE.FogExp2(0, .002);
  const streetGlow = new THREE.PointLight(0xffe6cc, 0, 80, .5); // the street lamps near the camera, on the walls beside it; a slow fall-off, or a wall two metres from it burns out
  scene.add(hemi, sun, sun.target, streetGlow);
  onLoad(.15);

  const index = await loadRealIndex();
  const world = createWorld(data, index, photoGaps, photoSkirts || {});
  scene.add(createLampLight(bakeLampLight(world.lampSpots, world.bounds, world.hit, data.roads)));
  onLoad(.4);
  const shadow = createSunShadow(renderer, sun, world.shade);
  sun.colorNode = world.shade.sunNode; hemi.colorNode = world.shade.skyNode;
  GPU_TEXTURE_BUDGET.desktop = Math.max(GPU_TEXTURE_BUDGET.desktop, textureBudget);
  const target = { add(o) { onCell(o); scene.add(o); }, remove(o) { scene.remove(o); } };
  const buildings = index && createRealCity(index, renderer, target, world.proceduralCells, data.sourceRoads || data.roads);
  buildings?.setLoadRadius(radius, sharpRadius);
  buildings?.sharp?.set(true); // sharper shopfronts in the central blocks, where they are installed
  // A light checkout holds the sharp photos of the centre only; vite.config.js lists them. Without that list, try all.
  const available = typeof __SHARP_CELLS__ === 'undefined' ? null : __SHARP_CELLS__;
  if (available && buildings) for (const cell of buildings.cells) if (cell.lite && !available.includes(cell.f)) cell.failedLevels.add('full');
  // Buildings hidden behind others are left out. Only voxels.js knows what is solid, so without it nothing is hidden.
  const occlusion = voxels && buildings && createOcclusion({ voxels, cells: buildings.cells, buildings: data.buildings, inRoad: data.pavement?.inRoad, shadow, sun, cell: index.cell });

  const reflections = createStreetEnvironment(renderer);
  reflections.light(false);
  const landcover = await createLandcover(reflections.texture);
  const boundaries = await createBoundaries(landcover.polygons, data, (x, z, bottom, top, r) => !world.hit(x, z) && world.clearBridge(x, z, bottom, top, r), renderer);
  boundaries.setLimit(1500);
  onLoad(.55);
  const walls = await createPlanterWalls(data), railings = await createRailings(data);
  const kerbs = createKerbs(data), beds = createRoadBeds(data.pavement), ends = createRoadEnds(data), skyline = createSkyline();
  const signs = await createRoadSigns(data);
  const furniture = createStreetscape(data, world.lampSpots, fixtureClearance(data, world.hit), busStops?.stops || []);
  const clearPole = (x, z) => world.clearSignalPole(x, z) && !data.pavement?.inRoad(x, z);
  const signals = await createSignals(data, clearPole, { lines: roadLines?.lines, stripes: crossings?.stripes });
  const noEntry = createNoEntry(data, clearPole);
  const interchange = createInterchangeGround(data, { polygons: landcover.polygons, solids: world.sceneryColliders, approaches: signals.approaches, walls: walls.layout.segments, ends: ends.blocks });
  const paint = createRoadMarks(data, stops, signals.approaches, turns, limits?.segments || [], arrows?.marks, boxes?.boxes, marks?.marks, roadLines?.lines, crossings?.stripes);
  for (const name of ['bridge-concrete', 'bridge-steel']) { const mesh = world.group.getObjectByName(name); if (mesh) packMesh(mesh); }
  for (const mesh of [paint, ...interchange.group.children]) if (mesh.isMesh) packMesh(mesh);
  scene.add(world.group, landcover.group, boundaries.group, walls.group, railings.group, kerbs.group, beds.group, ends.group, skyline.mesh, signs, furniture.group, signals.group, noEntry.group, interchange.group, paint);
  const life = streetLife > 0 ? await createStreetLife(data, signals, { reflections: reflections.texture, stripes: crossings?.stripes, busy: streetLife }) : null;
  if (life) scene.add(life.group);
  castsAndReceives(scene);
  onLoad(.7);
  const props = [
    nearInstances(furniture.group.children.filter(o => o.userData.mainViewOnly), 260), nearInstances(ends.group.children.filter(o => o.isInstancedMesh), 300),
    nearInstances(noEntry.group.children, 250), nearInstances(world.lampMeshes, 650),
  ];
  wet.value = 0; overcast.value = 0;

  const DAY = { haze: new THREE.Color(.66, .73, .79), sky: new THREE.Color(.82, .90, 1).multiplyScalar(2.5), sun: new THREE.Color(1, .93, .80).multiplyScalar(3.5), ground: new THREE.Color(0x8a8176) };
  const DARK = { haze: new THREE.Color(.030, .022, .021), sky: new THREE.Color(0x8190b8).multiplyScalar(.88 * .88), sun: new THREE.Color(0, 0, 0), ground: new THREE.Color(0x453942) };
  function setNight(t) {
    night.value = t;
    scene.background.lerpColors(DAY.haze, DARK.haze, t); scene.fog.color.copy(scene.background);
    world.shade.skyColour.value.lerpColors(DAY.sky, DARK.sky, t); world.shade.sunColour.value.lerpColors(DAY.sun, DARK.sun, t);
    hemi.intensity = mix(2, .88, t); hemi.groundColor.lerpColors(DAY.ground, DARK.ground, t);
    renderer.toneMappingExposure = 1 + .15 * t;
    reflections.light(t > .5);
  }
  setNight(0);

  const facing = new THREE.Vector3();
  function update(dt) {
    const { x, y, z } = camera.position, heading = (camera.getWorldDirection(facing), Math.atan2(facing.x, facing.z));
    signals.update(dt); life?.update(dt, camera);
    boundaries.update(x, z, y); signals.cull(x, z);
    for (const set of props) set.update(x, z);
    for (const part of [walls, railings, kerbs, beds]) part.update(x, z);
    signs.update?.(x, z);
    streetGlow.position.set(x + Math.sin(heading) * 12, 10, z + Math.cos(heading) * 12);
    streetGlow.intensity = 6.5 * night.value * Math.max(0, 1 - y / 45);
    furniture.skyFollow(camera);
    // The far band of towers is painted for eyes in the street; from above it would stand there as a cut-out.
    skyline.update(camera, scene.background); skyline.mesh.visible = y < 45;
    // Haze thins with height, as it does when looking down on a city instead of along it.
    scene.fog.density = mix(mix(.0014, .0032, night.value), mix(.00026, .00065, night.value), Math.min(1, Math.max(0, (y - 10) / 110)));
    shadow.update(x, 0, z, heading, night.value === 1);
    occlusion?.update(camera, night.value);
  }
  // `soon` (optional): where the camera is about to be, so that the photos there are sharp on arrival.
  function stream(soon = null) {
    camera.getWorldDirection(facing);
    const heading = Math.atan2(facing.x, facing.z);
    buildings?.update(camera.position.x, camera.position.z, heading, 0, null, heading, soon);
  }
  return { data, world, buildings, occlusion, signals, life, shadow, setNight, update, stream, get night() { return night.value; }, streetAt: world.streetAt, trees: data.trees, lampPosts: data.lampPosts };
}
