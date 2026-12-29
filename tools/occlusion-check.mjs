// Draws the same moment with occlusion culling on and off and compares the pixels; any real difference fails.
//   node tools/occlusion-check.mjs <url> [from] [to] [folder for failing pictures]
// Poses 0-39 lie along the tour line, 40-63 hover, look sideways and look down, 64-143 fill in along the line; a few
// are at night. One run stops after 45 seconds and says where to carry on.
import { mkdirSync, writeFileSync } from 'node:fs';
import { launch } from './cdp.mjs';

const url = process.argv[2] || 'http://127.0.0.1:5173/';
const from = Number(process.argv[3] ?? 0) || 0, to = Number(process.argv[4] ?? 144) || 144, folder = process.argv[5] || '';
const b = await launch({ width: 1280, height: 800 });
let failed = 0;
try {
  await b.size(1280, 800); await b.goto(url);
  await b.waitFor("!!window.__fpv && document.getElementById('load').classList.contains('done')");
  await b.eval(`(() => {
    const a = __fpv, { THREE, camera, city, renderer, tour } = a;
    renderer.setAnimationLoop(null);
    a.scan.wave.value = 0; a.scan.radius.value = 1e5; // the opening scan would draw a survey sketch instead of the photos
    const poses = [];
    // [name, clock on the tour, night, extra turn, height (0 keeps the line's), pitch]
    for (let i = 0; i < 40; i++) poses.push(['tour' + i, i / 39 * tour.duration, i % 8 === 7 ? 1 : 0, 0, 0, null]);
    for (const [n, clock] of [['b', 20], ['c', 35], ['d', 50]]) {
      for (const turn of [90, -90, 180]) poses.push([n + 'turn' + turn, clock * 1, n === 'd' ? 1 : 0, turn, 0, 0]);
      for (const h of [2, 25, 60]) poses.push([n + 'up' + h, clock, 0, 35, h, h > 20 ? -.45 : 0]);
    }
    for (let i = 0; i < 6; i++) poses.push(['mix' + i, 8 + i * 11.3, i & 1, 55 + i * 47, i * 9 + 4, -.12 * i]);
    // And eighty more between the first forty, where a street opening is most easily missed.
    for (let i = 0; i < 80; i++) poses.push(['between' + i, (i + .37) / 80 * tour.duration, 0, 0, 0, null]);
    const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true });
    const draw = () => { renderer._nodes.nodeFrame.update(); renderer.info.reset(); a.post.render(); };
    const grab = () => {
      draw();
      canvas.width = renderer.domElement.width; canvas.height = renderer.domElement.height; ctx.drawImage(renderer.domElement, 0, 0);
      return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    };
    const frustum = new THREE.Frustum(), matrix = new THREE.Matrix4();
    // Triangles of photo pages the main view is asked to draw.
    const pages = () => {
      frustum.setFromProjectionMatrix(matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      let sum = 0;
      for (const { object } of city.buildings.cells) if (object?.visible) object.traverse(o => { if (o.isMesh && frustum.intersectsObject(o)) sum += (o.geometry.index || o.geometry.attributes.position).count / 3; });
      return sum;
    };
    window.__check = { count: poses.length, async run(i) {
      const [name, clock, night, turn, height, pitch] = poses[i];
      city.setNight(night); tour.pose(clock, camera);
      if (turn || height || pitch !== null) {
        const e = new THREE.Euler().setFromQuaternion(camera.quaternion, 'YXZ');
        camera.quaternion.setFromEuler(e.set(pitch ?? e.x, e.y + turn * Math.PI / 180, 0, 'YXZ'));
        if (height) camera.position.y = height;
      }
      camera.updateMatrixWorld();
      for (let j = 0, calm = 0; j < 500 && calm < 8; j++) {
        city.stream(); city.update(0); if (j % 4 === 0) draw();
        calm = a.settled() && !a.voxels.waiting ? calm + 1 : 0; await new Promise(r => setTimeout(r, 30));
      }
      const stats = city.occlusion.stats;
      // Two draws each: the first uploads and settles the shadow map, the second (compared and counted) redraws it.
      stats.on = false; city.update(0); grab(); city.update(0); const off = grab(), offURL = canvas.toDataURL(), offPages = pages(), offCalls = renderer.info.render.drawCalls, offTris = renderer.info.render.triangles;
      stats.on = true; city.update(0); grab(); city.update(0); const on = grab(), onPages = pages(), calls = renderer.info.render.drawCalls, tris = renderer.info.render.triangles, hidden = stats.hidden, loaded = stats.loaded;
      let changed = 0, lit = 0;
      for (let p = 0; p < on.length; p += 4) {
        if (off[p] | off[p + 1] | off[p + 2]) lit++;
        if (Math.max(Math.abs(on[p] - off[p]), Math.abs(on[p + 1] - off[p + 1]), Math.abs(on[p + 2] - off[p + 2])) > 6) changed++;
      }
      return { name, night, changed, blank: lit < 1000, offPages, onPages, offCalls, calls, offTris, tris, hidden, loaded, settled: a.settled(),
        at: camera.position.toArray().map(Math.round), pictures: changed ? [offURL, canvas.toDataURL()] : null };
    } };
  })()`);
  const count = await b.eval('__check.count'), began = Date.now();
  let i = from;
  for (; i < Math.min(to, count) && Date.now() - began < 45000; i++) {
    const r = await b.eval(`__check.run(${i})`), bad = r.changed > 0 || r.blank;
    failed += bad;
    console.log(`${bad ? 'FAIL' : 'ok  '} ${i} ${r.name} night=${r.night} at=${r.at} changed=${r.changed}px pages ${(r.offPages / 1e3).toFixed(0)}k→${(r.onPages / 1e3).toFixed(0)}k (-${r.offPages ? (100 - 100 * r.onPages / r.offPages).toFixed(0) : 0}%) calls ${r.offCalls}→${r.calls} tris ${(r.offTris / 1e6).toFixed(2)}→${(r.tris / 1e6).toFixed(2)}M cells ${r.hidden}/${r.loaded} hidden${r.settled ? '' : ' NOT SETTLED'}`);
    if (bad && r.pictures && folder) {
      mkdirSync(folder, { recursive: true });
      r.pictures.forEach((data, n) => writeFileSync(`${folder}/${r.name}-${n ? 'on' : 'off'}.png`, Buffer.from(data.split(',')[1], 'base64')));
    }
  }
  const errors = [...new Set(b.logs)];
  if (errors.length) console.log('console:', errors.slice(0, 5).join('\n'));
  console.log(`${failed ? 'FAILED' : 'PASSED'}: poses ${from}-${i - 1} of ${count}, ${failed} differ${i < Math.min(to, count) ? `; next: from ${i}` : ''}`);
  failed += errors.length;
} finally { await b.close(); }
process.exit(failed ? 1 : 0);
