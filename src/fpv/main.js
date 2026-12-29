// Open Mong Kok 3D: a drone over the map. Tour flies a set line, Fly and Acro hand over the sticks.
import * as THREE from 'three';
import { pass } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { installWebGLInstanceLimit } from '../webgl-instances.js';
import { keepRenderPassDescriptors } from '../webgpu-pass-cache.js';
import { night } from '../world.js';
import { createCity } from './city.js';
import { createVoxels } from './voxels.js';
import { createDrone } from './drone.js';
import { createTour } from './tour.js';
import { createScan } from './scan.js';
import { createSound } from './sound.js';

const $ = id => document.getElementById(id), film = new URLSearchParams(location.search).has('film');
const coarse = matchMedia('(any-pointer: coarse)').matches;
const KEYS = {
  tour: '', acro: coarse ? '左：油門、轉向　右：俯仰、橫滾' : 'W S 油門　A D 轉向　方向鍵 俯仰、橫滾',
  fly: coarse ? '左：升降、轉向　右：前後、橫移' : 'W S 前後　A D 轉向　Space 上升　Shift 下降',
};

async function start() {
  const progress = k => { $('loadBar').style.width = Math.round(k * 100) + '%'; };
  const renderer = new THREE.WebGPURenderer({ antialias: !coarse });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  document.body.prepend(renderer.domElement);
  await renderer.init();
  installWebGLInstanceLimit(renderer); keepRenderPassDescriptors(renderer);
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(86, 1, .25, 2600), voxels = createVoxels();
  let sharpness = 1; // falls in steps on a computer that cannot keep up, see pace()
  const ratio = () => film ? 1 : sharpness * Math.min(devicePixelRatio, 1.5, Math.sqrt((coarse ? 2.6e6 : 3.8e6) / (innerWidth * innerHeight)));
  function resize() {
    if (!innerWidth || !innerHeight) return;
    renderer.setPixelRatio(ratio()); renderer.setSize(innerWidth, innerHeight);
    camera.aspect = innerWidth / innerHeight;
    // Keep the wide side at the same angle, so an upright phone sees as much street as a wide screen sees sky.
    camera.fov = camera.aspect >= 1 ? 74 : 92;
    camera.updateProjectionMatrix();
  }
  addEventListener('resize', resize); resize();

  const city = await createCity({ renderer, scene, camera, voxels: film ? undefined : voxels, onCell: voxels.add, onLoad: progress, radius: film ? 1500 : 600, sharpRadius: film ? 330 : coarse ? 230 : 340, textureBudget: film ? 3.2e9 : 1.6e9 });
  if (!coarse && !film) city.buildings?.setParallel(4);
  if (!coarse) city.shadow.set(true);
  const tour = createTour(), drone = createDrone(voxels);

  const post = new THREE.PostProcessing(renderer), scenePass = pass(scene, camera, { samples: coarse ? 0 : 4 });
  const color = scenePass.getTextureNode('output'), glow = bloom(color, .22, .25, .95);
  const scan = createScan(color, scenePass.getTextureNode('depth'), color.add(glow), camera, scene.background, night);
  post.outputNode = scan.node;

  let mode = 'tour', clock = 0, speed = 0, hour = 0, hourTo = 0, sweep = null, streamIn = 0, idle = 0;
  function setMode(next) {
    if (next !== 'tour') { if (mode === 'tour') drone.takeOver(camera, Math.min(speed, 22)); drone.acro = next === 'acro'; } else if (mode !== 'tour') clock = 0;
    mode = next; idle = 0;
    $('osd').dataset.mode = mode;
    for (const id of ['tour', 'fly', 'acro']) $(id).setAttribute('aria-pressed', id === mode);
    $('keys').textContent = KEYS[mode]; $('keys').style.opacity = 1;
  }
  const label = (id, text) => { $(id).firstChild.data = text + ' '; };
  function setHour(to) { hourTo = to; label('hour', to ? '日間 Day' : '夜晚 Night'); }
  // The scan starts where the camera looks at the ground, or straight below when it looks at the sky.
  const aim = new THREE.Vector3();
  function startScan() {
    camera.getWorldDirection(aim);
    const reach = aim.y < -.05 ? Math.min(400, camera.position.y / -aim.y) : 60;
    scan.centre.set(camera.position.x + aim.x * reach, camera.position.z + aim.z * reach); sweep = -1.2;
  }
  function stepScan(dt) {
    if (sweep === null) return;
    sweep += dt;
    scan.wave.value = 1; scan.radius.value = sweep <= 0 ? -40 : 30 * sweep + 95 * sweep * sweep;
    if (scan.radius.value > 3000) { sweep = null; scan.radius.value = 1e5; scan.wave.value = 0; }
  }
  for (const id of ['tour', 'fly', 'acro']) $(id).onclick = e => { setMode(id); e.currentTarget.blur(); };
  $('hour').onclick = e => { setHour(hourTo ? 0 : 1); e.currentTarget.blur(); };
  $('scan').onclick = e => { startScan(); e.currentTarget.blur(); };
  addEventListener('keydown', e => { if (!e.repeat && !e.metaKey && !e.ctrlKey) ({ Digit1: () => setMode('tour'), Digit2: () => setMode('fly'), Digit3: () => setMode('acro'), KeyN: () => setHour(hourTo ? 0 : 1), KeyB: startScan })[e.code]?.(); });
  for (const [id, across, along] of [['stickL', 'yaw', 'throttle'], ['stickR', 'roll', 'pitch']]) {
    const pad = $(id), knob = pad.firstElementChild;
    const move = e => {
      const box = pad.getBoundingClientRect(), x = (e.clientX - box.left) / box.width * 2 - 1, y = (e.clientY - box.top) / box.height * 2 - 1, k = Math.max(1, Math.hypot(x, y));
      drone.touch[across] = x / k; drone.touch[along] = -y / k; knob.style.transform = `translate(${x / k * 38}px,${y / k * 38}px)`;
    };
    const end = () => { drone.touch[across] = drone.touch[along] = 0; knob.style.transform = ''; };
    pad.onpointerdown = e => { pad.setPointerCapture(e.pointerId); move(e); };
    pad.onpointermove = e => { if (pad.hasPointerCapture(e.pointerId)) move(e); };
    pad.onpointerup = pad.onpointercancel = end;
  }

  tour.pose(0, camera); camera.updateMatrixWorld(); city.update(0);
  function drawAll() {
    const changed = [];
    scene.traverse(o => { if (o.isLight || (o.visible && (!o.isMesh || !o.frustumCulled))) return; changed.push([o, o.visible, o.frustumCulled]); o.visible = true; o.frustumCulled = false; });
    post.render();
    for (const [o, visible, culled] of changed) { o.visible = visible; o.frustumCulled = culled; }
  }
  const settled = () => { const { cells, stats } = city.buildings; return !stats.loading && !cells.some(c => !c.object && c.distance < stats.loadWithin && !(c.failedLevels.has('lite') || c.state === 'failed')); };
  const app = window.__fpv = { THREE, renderer, scene, camera, city, voxels, drone, tour, scan, post, glow, setMode, settled, get mode() { return mode; }, get clock() { return clock; }, set clock(v) { clock = v; } };
  if (film) { await (await import('./film.js')).createFilm(app); return; }

  // Open on real buildings: wait for the photos the first view shows, up to half a minute on a slow line.
  const began = performance.now(), wanted = city.buildings ? city.buildings.cells.filter(c => Math.hypot(c.x - camera.position.x, c.z - camera.position.z) < 420) : [];
  for (let ready = 0; ready < wanted.length && performance.now() - began < 30000;) {
    city.stream(); ready = wanted.filter(c => c.object || c.state === 'failed').length;
    progress(.7 + .3 * ready / wanted.length);
    await new Promise(r => setTimeout(r, 60));
  }
  // Then a few seconds for the sharp ones, so the flight does not open on soft walls. A slow line starts without them.
  const blurred = c => c.object && c.fullWanted && c.level !== 'full' && !c.failedLevels.has('full') && Math.hypot(c.x - camera.position.x, c.z - camera.position.z) < 300;
  for (const until = performance.now() + 6000; !coarse && performance.now() < until && city.buildings?.cells.some(blurred);) { city.stream(); await new Promise(r => setTimeout(r, 60)); }
  setMode('tour'); startScan(); stepScan(0);
  // The first second of frames uploads and compiles what was just loaded, in jerks: draw it behind the loading screen.
  // The first of them draws everything there is, in view or not: a kind of car or street fixture that first came into
  // view during the flight stopped it for up to a fifth of a second while its shader was built.
  for (let i = 0; i < 45 && !document.hidden; i++) { city.stream(); city.update(1 / 60); if (i) post.render(); else drawAll(); await new Promise(requestAnimationFrame); }
  $('load').classList.add('done'); $('osd').hidden = false;
  const sound = app.sound = createSound($('sound'));
  $('sound').onclick = e => { sound.toggle(); e.currentTarget.blur(); };
  addEventListener('keydown', e => { if (e.code === 'KeyM' && !e.repeat && !e.metaKey && !e.ctrlKey) sound.toggle(); });
  let last = performance.now(), place = '', slow = 0, usual = 16;
  const LEAD = 2, ahead = new THREE.Vector3(); // seconds: about what a sharp block takes to arrive
  // Smooth beats sharp: after a few seconds under about 48 frames a second, draw fewer pixels.
  function pace(ms) {
    if (ms > 200) return; // a tab that was away
    usual += (ms - usual) * .03; slow = usual > 21 ? slow + ms : 0;
    if (slow > 2500 && sharpness > .6) { sharpness *= .85; slow = 0; usual = 16; resize(); }
  }
  renderer.setAnimationLoop(now => {
    const dt = Math.min(.05, (now - last) / 1000), before = last; last = now;
    if (document.hidden || !innerWidth) return;
    pace(now - before);
    if (mode === 'tour') { clock += dt; if (clock > tour.duration) clock = 0; speed = tour.pose(clock, camera); camera.position.y += city.life.lift(camera.position); }
    else {
      const busy = drone.read(dt); drone.step(dt); drone.position.y += city.life.lift(drone.position, 6) * (1 - Math.exp(-dt * 12)); drone.view(camera); speed = drone.velocity.length();
      if (busy && (idle += dt) > 4) $('keys').style.opacity = 0;
    }
    if (hour !== hourTo) { hour = Math.max(0, Math.min(1, hour + Math.sign(hourTo - hour) * dt / 3)); city.setNight(hour * hour * (3 - 2 * hour)); }
    camera.updateMatrixWorld();
    sound.update(dt, camera, speed, city.night, mode === 'tour');
    stepScan(dt); city.update(dt); glow.strength.value = .28 * city.night;
    if ((streamIn -= dt) <= 0) {
      streamIn = .3;
      if (mode === 'tour') tour.position(Math.min(clock + LEAD, tour.duration), ahead); else ahead.copy(camera.position).addScaledVector(drone.velocity, LEAD);
      city.stream(ahead);
      const next = camera.position.y < 60 ? city.streetAt(camera.position.x, camera.position.z, 0) || '' : '旺角 Mong Kok';
      if (next !== place) $('place').textContent = place = next;
    }
    $('speed').textContent = Math.round(speed * 3.6); $('height').textContent = Math.round(camera.position.y);
    post.render();
  });
}

start().catch(error => {
  console.error(error);
  $('loadText').textContent = '這個瀏覽器未能啟動 3D 繪圖，請改用新版 Chrome、Edge 或 Safari。 3D graphics could not start.';
});
