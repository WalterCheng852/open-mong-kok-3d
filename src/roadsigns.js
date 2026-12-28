// Official sign locations and source legends; road geometry only supplies unrecorded mounting orientation.
import * as THREE from 'three';
import { texture, uv, vec3, mix, materialReference } from 'three/tsl';
import { night } from './world.js';

const FONT_ZH = '"PingFang HK","PingFang TC","Heiti TC",sans-serif';
const FONT_EN = '"Helvetica Neue",Arial,sans-serif';
const english = road => road.n;
const normalName = name => name.toUpperCase().replace(/\s+/g, ' ').trim();

const fit = (g, text, max, size, font, weight = 700) => {
  g.font = `${weight} ${size}px ${font}`;
  const w = g.measureText(text).width;
  if (w > max) g.font = `${weight} ${Math.floor(size * max / w)}px ${font}`;
};

// Plates and direction boards are two-colour: canvases draw ink black and sheeting white, and
// atlasMaterial maps that coverage back to the board's real colours.
const PLATE = ['#111111', '#f7f7f2'], DIRECTION = ['#0e4ea3', '#ffffff'];

function drawNamePlate(g, x, y, w, h, road) {
  g.fillStyle = '#000'; g.fillRect(x, y, w, h);
  g.fillStyle = '#fff'; g.fillRect(x + 6, y + 6, w - 12, h - 12);
  g.fillStyle = '#000'; g.textAlign = 'center';
  // Glyphs fill the board: at driving distance the plate is a few dozen pixels wide, so margin costs legibility.
  fit(g, english(road), w - 28, 48, FONT_EN, 700);
  g.fillText(english(road), x + w / 2, y + h * 0.29);
  fit(g, road.zh, w - 28, 66, FONT_ZH, 800);
  g.fillText(road.zh, x + w / 2, y + h * 0.69);
}

function meshBuilder() {
  const pos = [], uvs = [], index = [];
  return {
    // A flat board between two ground points; front faces the side given by the winding a -> b.
    quad(ax, az, bx, bz, y0, y1, [u0, v0, u1, v1]) {
      const base = pos.length / 3;
      pos.push(ax, y0, az, bx, y0, bz, bx, y1, bz, ax, y1, az);
      uvs.push(u0, v0, u1, v0, u1, v1, u0, v1);
      index.push(base, base + 1, base + 2, base, base + 2, base + 3);
    },
    // A box whose long axis is the horizontal direction (ux, uz) or vertical when ux = uz = 0.
    box(cx, cy, cz, ux, uz, halfLong, halfHigh, halfThick) {
      const base = pos.length / 3, px = ux || uz ? -uz : 1, pz = ux || uz ? ux : 0, lx = ux || uz ? ux : 0, lz = ux || uz ? uz : 1;
      for (const a of [-1, 1]) for (const b of [-1, 1]) for (const c of [-1, 1]) {
        pos.push(cx + lx * halfLong * a + px * halfThick * c, cy + halfHigh * b, cz + lz * halfLong * a + pz * halfThick * c);
        uvs.push(0, 0);
      }
      for (const [a, b, c, d] of [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]]) {
        index.push(base + a, base + b, base + c, base + a, base + c, base + d);
      }
    },
    build(material) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      geo.setIndex(index);
      geo.computeVertexNormals();
      return new THREE.Mesh(geo, material);
    },
  };
}

const srgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
const toLinear = c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
const luma = c => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

// One r8 coverage channel instead of an sRGB RGBA canvas: a quarter of the GPU bytes at the same resolution.
// The stored value is the board's linear luminance between ink and sheeting, so GPU filtering and mipmaps
// average in linear light exactly as the sRGB texture did, and full-size pixels match the canvas blend.
const boardNodes = new Map();
function atlasMaterial(canvas, [inkHex, paperHex]) {
  const { width, height } = canvas, rgba = canvas.getContext('2d').getImageData(0, 0, width, height).data;
  const inkS = srgb(inkHex), paperS = srgb(paperHex), ink = inkS.map(toLinear), paper = paperS.map(toLinear);
  const y0 = luma(ink), y1 = luma(paper), lut = new Uint8Array(256);
  for (let a = 0; a < 256; a++) lut[a] = Math.round(255 * (luma(inkS.map((c, i) => toLinear(c + (paperS[i] - c) * a / 255))) - y0) / (y1 - y0));
  const data = new Uint8Array(width * height);
  // Rows bottom-up keep the canvas-space UVs (v = 1 - y / height) that CanvasTexture's flipY used.
  for (let y = 0; y < height; y++) for (let x = 0, s = (height - 1 - y) * width * 4, d = y * width; x < width; x++) data[d + x] = lut[rgba[s + x * 4]];
  canvas.width = canvas.height = 0; // release the 2D backing store
  const map = new THREE.DataTexture(data, width, height, THREE.RedFormat, THREE.UnsignedByteType);
  map.generateMipmaps = true; map.minFilter = THREE.LinearMipmapLinearFilter; map.magFilter = THREE.LinearFilter;
  map.anisotropy = 16; map.needsUpdate = true;
  const mat = new THREE.MeshBasicNodeMaterial(); // front faces only: each board has its own back quad
  mat.userData.atlas = map; mat.map = map;
  // One node graph per palette, reading each page's own atlas through material.map: a texture node per page made
  // every page a shader of its own, built the first time its signs came into view while driving.
  const key = inkHex + paperHex;
  if (!boardNodes.has(key)) {
    const board = mix(vec3(...ink), vec3(...paper), materialReference('map', 'texture').r);
    boardNodes.set(key, board.mul(night.mul(-0.25).add(0.95))); // reflective sheeting: readable at night
  }
  mat.colorNode = boardNodes.get(key);
  return mat;
}

function addDirections(group, signs, data, steel) {
  const roadside = signs.filter(s => s.kind === 'DS'), gantries = signs.filter(s => s.kind === 'GS');
  if (!signs.length) return;
  const atlas = new Map(), pages = [];
  for (const [list, columns, cellWidth] of [[roadside, 8, 512], [gantries, 4, 1024]]) {
    const capacity = columns * 8;
    for (let start = 0; start < list.length; start += capacity) {
      const chunk = list.slice(start, start + capacity), canvas = document.createElement('canvas'), panels = meshBuilder();
      // Size the page to its signs: most cells hold one or two boards, not a full 4096-wide row.
      canvas.width = Math.min(chunk.length, columns) * cellWidth; canvas.height = Math.ceil(chunk.length / columns) * 512;
      const g = canvas.getContext('2d', { willReadFrequently: true }); pages.push({ canvas, panels });
      chunk.forEach((sign, i) => {
        const x = i % columns * cellWidth, y = Math.floor(i / columns) * 512;
        const w = Math.min(cellWidth - 16, 496 * sign.aspect), h = w / sign.aspect;
        const px = x + (cellWidth - w) / 2, py = y + (512 - h) / 2;
        g.fillStyle = '#000'; g.fillRect(px, py, w, h);
        g.strokeStyle = '#fff'; g.lineWidth = 1.5; g.lineJoin = 'round'; g.lineCap = 'round';
        // Preserve the official arrow/glyph strokes across pages; never infer destinations.
        g.beginPath();
        for (const line of sign.lines) line.forEach(([u, v], k) => {
          if (!k) g.moveTo(px + 3 + u * (w - 6), py + 3 + v * (h - 6));
          else g.lineTo(px + 3 + u * (w - 6), py + 3 + v * (h - 6));
        });
        g.stroke();
        atlas.set(sign, { panels, uv: [px / canvas.width, 1 - (py + h) / canvas.height, (px + w) / canvas.width, 1 - py / canvas.height] });
      });
    }
  }
  const mounts = new Map();
  for (const sign of signs) {
    if (!mounts.has(sign.group)) mounts.set(sign.group, []);
    mounts.get(sign.group).push(sign);
  }
  const backs = meshBuilder();
  for (const mounted of mounts.values()) {
    const sign = mounted[0], { x, z } = sign;
    let distance = Infinity, tx = 0, tz = -1;
    for (const road of data.roads) {
      if (['service', 'pedestrian'].includes(road.k)) continue;
      for (let i = 1; i < road.p.length; i++) {
        const a = road.p[i - 1], b = road.p[i], dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz);
        if (!len) continue;
        const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / len ** 2));
        const qx = a[0] + t * dx, qz = a[1] + t * dz, d = (x - qx) ** 2 + (z - qz) ** 2;
        if (d >= distance) continue;
        distance = d; tx = dx / len; tz = dz / len;
        // Face the approach on this kerb in left-hand traffic when the source road is two-way.
        if (!road.o && (x - qx) * tz - (z - qz) * tx < 0) { tx = -tx; tz = -tz; }
      }
    }
    let ux = -tz, uz = tx;
    let span = 3.4;
    if (sign.kind === 'GS' && sign.footprintAxis) {
      const [a, b] = sign.footprintAxis;
      span = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (span < 1) continue;
      ux = (b[0] - a[0]) / span; uz = (b[1] - a[1]) / span;
      if (-uz * -tx + ux * -tz < 0) { ux = -ux; uz = -uz; }
    }
    // TD gives indicative pole locations, not surveyed board dimensions/heights. These remain model approximations.
    const sumHeight = mounted.reduce((sum, s) => sum + span / s.aspect, 0);
    const factor = Math.min(1, (sign.kind === 'GS' ? 3 : 4.5) / sumHeight);
    const width = span * factor;
    let bottom = sign.kind === 'GS' ? 5.7 : 2.5;
    for (const panel of mounted) {
      const height = width / panel.aspect, half = width / 2;
      const entry = atlas.get(panel);
      entry.panels.quad(x - ux * half, z - uz * half, x + ux * half, z + uz * half, bottom, bottom + height, entry.uv);
      backs.quad(x + ux * half + uz * .04, z + uz * half - ux * .04,
        x - ux * half + uz * .04, z - uz * half - ux * .04, bottom, bottom + height, [0, 0, 1, 1]);
      bottom += height + .1;
    }
    if (sign.kind === 'GS') {
      for (const side of [-1, 1]) steel.box(x + ux * span / 2 * side, bottom / 2, z + uz * span / 2 * side, 0, 0, .12, bottom / 2, .12);
      steel.box(x, bottom, z, ux, uz, span / 2, .1, .1);
    } else steel.box(x + uz * .12, bottom / 2, z - ux * .12, 0, 0, .06, bottom / 2, .06);
  }
  for (const page of pages) group.add(page.panels.build(atlasMaterial(page.canvas, DIRECTION)));
  group.add(backs.build(new THREE.MeshStandardMaterial({ color: 0x5d6670, roughness: .65 })));
}

function addRegulatory(group, signs, data, steel) {
  const limits = [...new Set(signs.filter(s => s.kind === 'speedLimit' && Number.isFinite(s.limit)).map(s => s.limit))];
  const canvas = document.createElement('canvas'); canvas.width = 256 * (limits.length + 1); canvas.height = 256;
  const g = canvas.getContext('2d');
  g.fillStyle = '#e32124'; g.beginPath(); g.arc(128,128,127,0,Math.PI*2); g.fill();
  g.fillStyle = '#fff'; g.fillRect(47,106,162,44);
  limits.forEach((limit, i) => {
    const cx = 256 * (i + 1) + 128;
    g.fillStyle = '#fff'; g.beginPath(); g.arc(cx,128,116,0,Math.PI*2); g.fill();
    g.strokeStyle = '#e32124'; g.lineWidth = 22; g.stroke();
    g.fillStyle = '#111'; g.font = 'bold 142px Arial'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(String(limit),cx,138);
  });
  const plates = meshBuilder(), backs = meshBuilder();
  let count = 0;
  for (const sign of signs) {
    if (sign.kind !== 'noEntry' && !(sign.kind === 'speedLimit' && limits.includes(sign.limit))) continue;
    let best = Infinity, dx = 0, dz = 0;
    for (const road of data.roads) {
      if (sign.kind === 'noEntry' && !road.o) continue;
      for (let i = 1; i < road.p.length; i++) {
        const a = road.p[i-1], b = road.p[i], ux = b[0]-a[0], uz = b[1]-a[1], len = Math.hypot(ux,uz);
        if (!len) continue;
        const t = Math.max(0,Math.min(1,((sign.x-a[0])*ux+(sign.z-a[1])*uz)/(len*len)));
        const d = Math.hypot(sign.x-a[0]-ux*t,sign.z-a[1]-uz*t);
        if (d < best) { best = d; dx = ux/len; dz = uz/len; }
      }
    }
    if (best > 30) continue;
    const face = sign.kind === 'noEntry' ? 1 : -1, ux = dz*face, uz = -dx*face;
    const half = .375, { x,z } = sign, cell = 1 / (limits.length + 1);
    const u0 = sign.kind === 'noEntry' ? 0 : (limits.indexOf(sign.limit) + 1) * cell;
    plates.quad(x-ux*half,z-uz*half,x+ux*half,z+uz*half,2.025,2.775,[u0,0,u0+cell,1]);
    backs.quad(x+ux*half+uz*.04,z+uz*half-ux*.04,x-ux*half+uz*.04,z-uz*half-ux*.04,2.025,2.775,[u0,0,u0+cell,1]);
    steel.box(x,1,z,0,0,.04,1,.04); count++;
  }
  const map = new THREE.CanvasTexture(canvas); map.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.MeshBasicNodeMaterial({ alphaTest: .5 });
  mat.colorNode = texture(map,uv()).rgb.mul(night.mul(-.25).add(.95)); mat.opacityNode = texture(map,uv()).a;
  const back = new THREE.MeshBasicNodeMaterial({ alphaTest: .5, color: 0x66696e });
  back.opacityNode = texture(map,uv()).a;
  group.add(plates.build(mat),backs.build(back));
  return count;
}

export async function createRoadSigns(data) {
  const group = new THREE.Group();
  let source;
  try {
    const response = await fetch('./data/roadsigns-runtime.json');
    if (!response.ok) return group;
    source = await response.json();
  } catch { return group; }
  const roads = new Map();
  for (const road of data.roads) {
    const key = normalName(road.n);
    if (!roads.has(key)) roads.set(key, []);
    roads.get(key).push(road);
  }
  const signs = (source.streetNames || []).filter(s => Number.isFinite(s.x) && Number.isFinite(s.z) && typeof s.en === 'string').sort((a, b) => a.x * a.x + a.z * a.z - b.x * b.x - b.z * b.z);
  const names = [...new Set(signs.map(s => s.en))];
  const plateUV = new Map(), pages = [], steel = meshBuilder();
  for (let start = 0; start < names.length; start += 64) {
    const chunk = names.slice(start, start + 64), canvas = document.createElement('canvas'), plates = meshBuilder();
    canvas.width = 2048; canvas.height = Math.max(128, Math.ceil(chunk.length / 4) * 128);
    const pg = canvas.getContext('2d', { willReadFrequently: true }); pg.textBaseline = 'middle'; pages.push({ canvas, plates });
    chunk.forEach((name, i) => {
      const road = roads.get(normalName(name))?.[0], x = i % 4 * 512, y = Math.floor(i / 4) * 128;
      drawNamePlate(pg, x, y, 512, 128, { n: road?.n || name, zh: road?.zh || '' });
      plateUV.set(name, { plates, uv: [x / 2048, 1 - (y + 128) / canvas.height, (x + 512) / 2048, 1 - y / canvas.height] });
    });
  }
  for (const sign of signs) {
    const { x, z } = sign;
    let nearest = Infinity, dx = 1, dz = 0;
    // The source supplies position/name, not mounting height or facing. Keep its exact x/z.
    for (const road of roads.get(normalName(sign.en)) || []) {
      for (let i = 1; i < road.p.length; i++) {
        const a = road.p[i - 1], b = road.p[i], ux = b[0] - a[0], uz = b[1] - a[1];
        const length = Math.hypot(ux, uz);
        if (!length) continue;
        const t = Math.max(0, Math.min(1, ((x - a[0]) * ux + (z - a[1]) * uz) / length ** 2));
        const d = (x - a[0] - t * ux) ** 2 + (z - a[1] - t * uz) ** 2;
        if (d < nearest) { nearest = d; dx = ux / length; dz = uz / length; }
      }
    }
    const { uv: rect, plates } = plateUV.get(sign.en);
    plates.quad(x - dx * 1.15, z - dz * 1.15, x + dx * 1.15, z + dz * 1.15, 2.5, 3.08, rect);
    plates.quad(x + dx * 1.15, z + dz * 1.15, x - dx * 1.15, z - dz * 1.15, 2.5, 3.08, rect);
    steel.box(x, 1.25, z, 0, 0, 0.045, 1.25, 0.045);
  }
  const regulatory = addRegulatory(group, source.regulatory || [], data, steel);
  for (const page of pages) group.add(page.plates.build(atlasMaterial(page.canvas, PLATE)));
  group.add(steel.build(new THREE.MeshStandardMaterial({ color: 0x8b9199, roughness: 0.55, metalness: 0.6, side: THREE.DoubleSide })));
  group.userData = { regulatory, plates: signs.length, roadside: source.roadside, gantries: source.gantries, source: source.sources };
  // Keep rule/name plates resident; only bulky official direction glyphs stream.
  const cells = source.cells.map(c => ({ ...c, state: 'idle', object: null, distance: Infinity }));
  let loading = 0;
  function dispose(cell) {
    group.remove(cell.object);
    cell.object.traverse(o => {
      if (!o.isMesh) return;
      o.geometry.dispose(); o.material.userData.atlas?.dispose(); o.material.dispose();
    });
    cell.object = null; cell.state = 'idle';
  }
  async function load(cell) {
    cell.state = 'loading'; loading++;
    try {
      const response = await fetch('./data/roadsigns/' + cell.f);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const signs = (await response.json()).sort((a, b) => a.x * a.x + a.z * a.z - b.x * b.x - b.z * b.z);
      // A teleport may leave a request in flight; never attach its stale meshes.
      if (cell.distance > 500) { cell.state = 'idle'; return; }
      const object = new THREE.Group(), supports = meshBuilder();
      addDirections(object, signs, data, supports);
      object.add(supports.build(new THREE.MeshStandardMaterial({ color: 0x8b9199, roughness: .55, metalness: .6, side: THREE.DoubleSide })));
      cell.object = object; cell.state = 'ready'; group.add(object);
    } catch (error) {
      cell.state = 'failed';
      console.warn('Road sign cell unavailable', cell.f, error);
    } finally { loading--; }
  }
  group.update = (x, z) => {
    for (const cell of cells) {
      cell.distance = Math.hypot((cell.ix + .5) * source.cell - x, (cell.iz + .5) * source.cell - z);
      if (cell.state === 'ready' && cell.distance > 500) dispose(cell);
    }
    const near = cells.filter(c => c.state === 'idle' && c.distance < 340).sort((a, b) => a.distance - b.distance);
    for (const cell of near) { if (loading >= 2) break; load(cell); }
  };
  group.cells = cells;
  group.update(data.start.x, data.start.z);
  return group;
}
