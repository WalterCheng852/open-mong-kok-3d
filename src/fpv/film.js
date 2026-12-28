// Draws the film one exact moment at a time for tools/render-fpv.mjs: nothing here depends on how fast it runs.
import { wet } from '../world.js';
import { CORNER } from './tour.js';

const RATE = 1.5, HOLD = 3.2; // the line is flown half as fast again as in the viewer; HOLD is the end card
const FONT = '"PingFang HK", "PingFang TC", "Noto Sans TC", sans-serif';

export async function createFilm(app) {
  const { renderer, camera, city, tour, scan, post } = app;
  document.querySelector('#load').remove(); document.querySelector('footer').remove();
  const clamp = v => Math.max(0, Math.min(1, v)), ease = v => (v = clamp(v), v * v * (3 - 2 * v));
  const flight = tour.duration / RATE, duration = flight + HOLD;
  const dusk = tour.timeAt(CORNER - 4.3) / RATE, close = flight - 3.4;
  const REVEAL = 2.6;
  // The flight eases to a stop into the end card instead of freezing.
  const line = t => { const left = duration - t, slow = HOLD * 2; return left >= slow ? t * RATE : (flight - (left * left) / (slow * 2)) * RATE; };
  const count = n => n.toLocaleString('en');
  const TITLES = [
    { from: .5, to: 3.6, big: '旺角地圖，現已開源', small: 'Open Mong Kok 3D' },
    { from: 6.0, to: 9.4, line: '建築：地政總署 3D 實景模型' },
    { from: 12.0, to: 15.4, line: '路面：運輸署標線、路政署行人路' },
    { from: 17.0, to: 20.4, line: `街燈 ${count(city.lampPosts.length)} 枝、路旁樹木 ${count(city.trees.length)} 棵` },
    { from: flight - .9, to: 1e9, big: 'Open Mong Kok 3D', small: 'GitHub 免費下載，瀏覽器即開即飛', credit: ['地圖資料：香港特別行政區政府（地政總署、運輸署、路政署）', '© OpenStreetMap contributors'] },
  ];
  const canvas = document.createElement('canvas'); canvas.width = innerWidth; canvas.height = innerHeight;
  const ctx = canvas.getContext('2d', { colorType: 'float16' }); // eight bits would band when exposures are averaged
  let streamed = null, lived = null;
  async function settle(t) {
    tour.pose(line(t), camera); camera.updateMatrixWorld();
    for (let i = 0, calm = 0; i < 4000 && calm < 3; i++) { city.stream(); calm = app.settled() ? calm + 1 : 0; await new Promise(r => setTimeout(r, 4)); }
  }
  async function draw(t, jitter = [0, 0]) {
    if (streamed === null || Math.abs(t - streamed) > .25) { await settle(t); streamed = t; }
    tour.pose(line(t), camera);
    const passed = lived === null ? 0 : t - lived; lived = t;
    city.life.update(passed > 0 && passed < .05 ? passed : 1 / 240, camera); city.signals.update(passed > 0 && passed < .05 ? passed : 1 / 240);
    camera.position.y += city.life.lift(camera.position);
    camera.setViewOffset(innerWidth, innerHeight, jitter[0], jitter[1], innerWidth, innerHeight);
    camera.updateMatrixWorld();
    const night = ease((t - dusk) / 4.6);
    city.setNight(night); wet.value = night * .85; app.glow.strength.value = .22 * night;
    const s = t - REVEAL, e = t - close;
    // Out from the crossing at the start, back in to the same place at the end.
    scan.wave.value = s < 5 || e > 0 ? 1 : 0;
    scan.radius.value = s <= 0 ? -40 : s < 5 ? 20 * s + 125 * s * s : e < 0 ? 1e5 : 1500 * (1 - ease(e / 3.6)) ** 2 - 40 * ease(e / 3.6);
    if (e > 0) scan.centre.set(20, -60); else scan.centre.set(-20, -330);
    // The street moves by exactly the time that passed on film; a jump to another moment is not lived through.
    city.update(0);
    await post.renderAsync();
  }
  function write(t) {
    const u = Math.min(innerWidth, innerHeight * 1.1) / 1080, tall = innerHeight > innerWidth, left = 72 * u;
    ctx.textBaseline = 'alphabetic'; ctx.fillStyle = '#fff'; ctx.shadowColor = 'rgba(0,0,0,.55)';
    for (const item of TITLES) {
      const a = Math.min(ease((t - item.from) / .45), ease((item.to - t) / .45));
      if (a <= 0) continue;
      ctx.globalAlpha = a; ctx.shadowBlur = 18 * u;
      if (item.line) {
        const foot = ctx.createLinearGradient(0, innerHeight * .72, 0, innerHeight);
        foot.addColorStop(0, 'rgba(0,0,0,0)'); foot.addColorStop(1, 'rgba(0,0,0,.6)');
        ctx.fillStyle = foot; ctx.fillRect(0, innerHeight * .72, innerWidth, innerHeight * .28); ctx.fillStyle = '#fff';
        ctx.font = `600 ${40 * u}px ${FONT}`; ctx.fillText(item.line, left, innerHeight - (tall ? 330 : 84) * u); continue; }
      if (item.credit) { // the drawing behind is all thin bright lines: quieten it under the words
        const shade = ctx.createLinearGradient(0, 0, 0, innerHeight);
        [[0, .86], [.3, .74], [.46, .1], [.74, .1], [.88, .86], [1, .92]].forEach(([at, k]) => shade.addColorStop(at, `rgba(2,4,6,${k})`));
        ctx.fillStyle = shade; ctx.fillRect(0, 0, innerWidth, innerHeight); ctx.fillStyle = '#fff';
      }
      const y = innerHeight * (tall ? .24 : .2);
      ctx.font = `650 ${92 * u}px ${FONT}`; ctx.fillText(item.big, left - 4 * u, y);
      ctx.font = `500 ${42 * u}px ${FONT}`; ctx.fillText(item.small, left, y + 74 * u);
      ctx.font = `400 ${25 * u}px ${FONT}`;
      item.credit?.forEach((text, i) => ctx.fillText(text, left, innerHeight - (tall ? 330 : 100) * u + i * 38 * u));
    }
    ctx.globalAlpha = 1; ctx.shadowBlur = 0;
  }
  const SPREAD = [[-.375, -.125], [.125, -.375], [.375, .125], [-.125, .375], [-.25, .25], [.25, .25], [.25, -.25], [-.25, -.25]];
  // The film starts this far into the signal cycle: people then cross in front of the camera at both turns.
  for (let s = 0; s < 25; s += .05) { city.life.update(.05, camera); city.signals.update(.05); }
  app.film = {
    duration, draw, dusk, close,
    // One finished frame: `exposures` moments across a half-open shutter, averaged, with its titles.
    async frame(t, exposures = 4, fps = 60) {
      for (let i = 0; i < exposures; i++) {
        await draw(t + i / exposures * .5 / fps, SPREAD[i % 8]);
        ctx.globalAlpha = 1 / (i + 1); ctx.drawImage(renderer.domElement, 0, 0, canvas.width, canvas.height);
      }
      ctx.globalAlpha = 1; write(t);
      return new Promise(done => canvas.toBlob(done, 'image/jpeg', .96));
    },
    async send(url, first, last, step, exposures, fps) {
      for (let i = first; i < last; i += step) await fetch(`${url}/${i}`, { method: 'POST', body: await app.film.frame(i / fps, exposures, fps) });
    },
    // How near the flight comes to the traffic of this very film, without drawing it: [film s, metres, kind].
    traffic(step = 1 / 60) {
      const near = [];
      for (let t = 0; t < flight; t += step) {
        tour.pose(line(t), camera); city.life.update(step, camera); city.signals.update(step);
        const rise = city.life.lift(camera.position), p = camera.position; p.y += rise;
        for (const v of city.life.traffic.vehicles) {
          const x = v.x - p.x, z = v.z - p.z;
          if (Math.abs(x) > 12 || Math.abs(z) > 12) continue;
          const d = Math.hypot(Math.max(0, Math.abs(x * v.dx + z * v.dz) - v.length / 2), Math.max(0, Math.abs(x * v.dz - z * v.dx) - v.width / 2), Math.max(0, p.y - v.y - v.height));
          if (d < 1.4) near.push([+t.toFixed(2), +d.toFixed(2), v.kind, +rise.toFixed(1)]);
        }
      }
      return near;
    },
    // The closest the line comes to anything solid, per moment.
    async clearances(step = .1) {
      const out = [], p = camera.position.clone();
      for (let t = 0; t <= tour.duration; t += step) {
        if (Math.round(t / step) % 20 === 0) await settle(t / RATE);
        tour.position(t, p); out.push([+t.toFixed(1), +app.voxels.clearance(p, 5).toFixed(1), Math.round(p.x), +p.y.toFixed(1), Math.round(p.z)]);
      }
      return out;
    },
  };
}
