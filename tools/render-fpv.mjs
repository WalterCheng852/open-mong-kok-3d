#!/usr/bin/env node
// Renders the flight film from the running viewer, frame by exact frame, and pipes it into ffmpeg.
//   node tools/render-fpv.mjs <viewer url> <out.mp4> [--size 1920x1080] [--fps 60] [--exposures 4] [--from s] [--to s] [--sound file.wav]
//   node tools/render-fpv.mjs <viewer url> <folder>  --stills 1,4.5,20      (single frames as JPEG)
//   node tools/render-fpv.mjs <viewer url> -         --clearance            (does the line touch a building?)
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { launch } from './cdp.mjs';

const [url, out, ...rest] = process.argv.slice(2), opt = (name, or) => rest.includes('--' + name) ? rest[rest.indexOf('--' + name) + 1] : or;
const [w, h] = opt('size', '1920x1080').split('x').map(Number), fps = +opt('fps', 60), exposures = +opt('exposures', 4), stills = opt('stills')?.split(',').map(Number);
const got = new Map(); let next = 0, encoder = null, saved = null;
const server = http.createServer((q, r) => {
  const head = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
  if (q.method === 'OPTIONS') return r.writeHead(204, head).end();
  const parts = []; q.on('data', d => parts.push(d)); q.on('end', async () => {
    const id = +q.url.slice(1), picture = Buffer.concat(parts);
    if (saved) saved(picture); else {
      got.set(id, picture);
      while (got.has(next)) { const p = got.get(next); got.delete(next++); if (!encoder.stdin.write(p)) await new Promise(done => encoder.stdin.once('drain', done)); if (next % 300 === 0) console.log('frame', next); }
    }
    r.writeHead(204, head).end();
  });
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const back = 'http://127.0.0.1:' + server.address().port;
const browser = await launch({ width: w, height: h });
try {
  await browser.size(w, h); await browser.goto(url + (url.includes('?') ? '&' : '?') + 'film');
  await browser.waitFor('!!window.__fpv?.film', 90000);
  const duration = await browser.eval('__fpv.film.duration'); console.log('film', duration.toFixed(2), 's');
  if (rest.includes('--clearance')) {
    const close = (await browser.eval('__fpv.film.clearances()')).filter(a => a[1] < 2.2);
    console.log(close.length ? 'Too close (tour s, m, x, y, z):\n' + close.map(a => a.join('  ')).join('\n') : 'Clear: never nearer than 2.2 m to a building');
  }
  if (stills) {
    mkdirSync(out, { recursive: true });
    for (const t of stills) {
      const arrived = new Promise(done => saved = done);
      await browser.eval(`(async()=>{ await __fpv.film.frame(${t},1,${fps}); await fetch('${back}/0',{method:'POST',body:await __fpv.film.frame(${t},${exposures},${fps})}); })()`);
      writeFileSync(`${out}/${t}.jpg`, await arrived);
    }
  } else if (out !== '-') {
    const from = +opt('from', 0), to = Math.min(duration, +opt('to', duration)), sound = opt('sound');
    const first = Math.round(from * fps), last = Math.floor(to * fps); next = first;
    encoder = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-c:v', 'mjpeg', '-r', fps, '-i', '-', ...(sound ? ['-i', sound, '-c:a', 'aac', '-b:a', '256k', '-shortest'] : []),
      '-vf', 'scale=in_range=full:out_range=tv:out_color_matrix=bt709,format=yuv420p', '-c:v', 'libx264', '-preset', 'slow', '-crf', opt('crf', '16'), '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-movflags', '+faststart', out], { stdio: ['pipe', 'inherit', 'inherit'] });
    const ended = new Promise(done => encoder.on('close', done));
    // In short runs: one evaluation that lasts minutes would hide a failure until the end.
    for (let i = first; i < last; i += 60) await browser.eval(`__fpv.film.send('${back}',${i},${Math.min(last, i + 60)},1,${exposures},${fps})`);
    encoder.stdin.end(); console.log('ffmpeg', await ended, 'frames', next - first);
  }
} finally {
  if (browser.logs.length) console.log([...new Set(browser.logs)].slice(0, 8).join('\n'));
  await browser.close(); server.close();
}
