// How the traffic looks: light vertex-coloured cars (assets/vehicles, credits in DATA-LICENSES.md) plus a minibus and a
// double-decker built in code, and plain stand-ins for all of them seen from far off. All share one body and one glass material. Where they drive is worked out in traffic.js.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { attribute, float, mix, smoothstep, step, uv, vec3 } from 'three/tsl';
import { night } from './world.js';
import { buildBusGeometry } from './bus-model.js';
import { buildMinibusGeometry } from './minibus-model.js';

const MODELS = [
  { file: 'harbour-s.glb', distant: 'car' }, { file: 'ion-s.glb', distant: 'car' }, { file: 'trail-w.glb', distant: 'estate' }, { file: 'ridge-four.glb', distant: 'car' },
  { procedural: 'minibus', distant: 'minibus' }, { procedural: 'bus', distant: 'bus' },
];
const KIND_MODELS = [[0], [4], [5], [0, 1, 2, 3]]; // taxi, minibus, bus, private car
const PAINT = ['#e6e5e0', '#17191c', '#8b9096', '#e6e5e0', '#3a3e44', '#223550', '#b4b8bc', '#17191c', '#5b2024'].map(c => new THREE.Color(c));
const TAXI = new THREE.Color('#b72c26'), SILVER = new THREE.Color('#b5b6ad'), CREAM = new THREE.Color('#d9cc9e'), BUS = new THREE.Color('#a5161e');
const MINIBUS_GREEN = new THREE.Color('#326b48'), MINIBUS_RED = new THREE.Color('#b72c26');
const SAME = [1, 1, 1];
const CUSTOM_ATTRS = [['_vc', 'vc'], ['_tw', 'tw'], ['_rw', 'rw'], ['_glow', 'glow']];

// Draw only the instances in use: r172 sizes the instance buffer from mesh.count, so that stays at the
// limit and the geometry's instanceCount varies (same trick as people.js). Unused slots cost nothing.
function instanced(geometry) {
  const out = new THREE.InstancedBufferGeometry();
  for (const name of Object.keys(geometry.attributes)) out.setAttribute(name, geometry.attributes[name]);
  if (geometry.index) out.setIndex(geometry.index);
  out.instanceCount = 0;
  return out;
}

// What stays on the GPU, in bytes. Every tier goes through here, so all have the same vertex layout (and pipeline).
// WebGPU wants 8-bit attributes four wide, so which paint a vertex takes rides in the colour's w: 0 none, half the body
// paint, 1 the roof paint. `glow` reaches 1.5, hence stored halved; only glass shines, only the body is painted.
function pack(geometry, glass) {
  const { normal, vc, tw, rw, glow } = geometry.attributes, count = vc.count;
  const normals = new Int8Array(count * 4), colours = new Uint8Array(count * 4), lamps = glass && new Uint8Array(count * 4);
  for (let i = 0; i < count; i++) {
    for (let c = 0; c < 3; c++) {
      normals[i * 4 + c] = Math.round(normal.getComponent(i, c) * 127);
      colours[i * 4 + c] = Math.round(vc.getComponent(i, c) * 255);
      if (glass) lamps[i * 4 + c] = Math.round(glow.getComponent(i, c) * 127.5);
    }
    if (!glass && tw.getX(i) > .5) colours[i * 4 + 3] = rw.getX(i) > .5 ? 255 : 128;
  }
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 4, true));
  geometry.setAttribute('vc', new THREE.BufferAttribute(colours, 4, true));
  if (glass) geometry.setAttribute('glow', new THREE.BufferAttribute(lamps, 4, true)); else geometry.deleteAttribute('glow');
  geometry.deleteAttribute('tw'); geometry.deleteAttribute('rw');
  return geometry;
}

// Vehicles far off are a few pixels long: one plain shape of under a hundred triangles per kind, in the same colours.
// A `look` is [part, colour, paint weight, roof weight, night glow].
const rgb = (hex) => new THREE.Color(hex);
const PAINTED = ['body', new THREE.Color(.96, .96, .96), 1], ROOF = ['body', PAINTED[1], 1, 1], BLACK = ['body', new THREE.Color(.01, .01, .01)];
const SILL = ['body', new THREE.Color(.18, .2, .22)], PANE = ['glass', new THREE.Color(.01, .02, .04)], HEAD = ['glass', new THREE.Color(.89, .85, .69), 0, 0, [1.5, 1.3, .9]], TAIL = ['glass', new THREE.Color(.26, 0, 0), 0, 0, [1.1, .1, 0]];

function shape(build) {
  const parts = { body: { position: [], vc: [], tw: [], rw: [], glow: [] }, glass: { position: [], vc: [], tw: [], rw: [], glow: [] } };
  const a = new THREE.Vector3(), b = new THREE.Vector3();
  // A flat four-cornered face, turned so that it looks towards `out`.
  function quad([part, colour, tw = 0, rw = 0, glow = [0, 0, 0]], corners, out) {
    const [p, q, r] = corners, to = parts[part];
    a.set(q[0] - p[0], q[1] - p[1], q[2] - p[2]); b.set(r[0] - p[0], r[1] - p[1], r[2] - p[2]); a.cross(b);
    const order = a.x * out[0] + a.y * out[1] + a.z * out[2] < 0 ? [0, 2, 1, 0, 3, 2] : [0, 1, 2, 0, 2, 3];
    for (const i of order) { to.position.push(...corners[i]); to.vc.push(colour.r, colour.g, colour.b); to.tw.push(tw); to.rw.push(rw); to.glow.push(...glow); }
  }
  // Cross sections along the vehicle, [z, bottom, top, half width at the bottom, at the top], skinned with both sides,
  // the tops and the two ends. No underside: nobody sees it.
  function loft(sections, side, top = () => side) {
    for (let i = 0; i < sections.length - 1; i++) {
      const [z0, b0, t0, w0, u0] = sections[i], [z1, b1, t1, w1, u1] = sections[i + 1];
      for (const s of [-1, 1]) quad(side, [[s * w0, b0, z0], [s * w1, b1, z1], [s * u1, t1, z1], [s * u0, t0, z0]], [s, 0, 0]);
      quad(top(i), [[-u0, t0, z0], [u0, t0, z0], [u1, t1, z1], [-u1, t1, z1]], [0, 1, 0]);
    }
    for (const [[z, y0, y1, w, u], out] of [[sections[0], -1], [sections.at(-1), 1]]) quad(side, [[-w, y0, z], [w, y0, z], [u, y1, z], [-u, y1, z]], [0, 0, out]);
  }
  const block = (look, z0, z1, y0, y1, hw) => loft([[z0, y0, y1, hw, hw], [z1, y0, y1, hw, hw]], look);
  // A face across the front or back, and a pair along both sides.
  const across = (look, x0, x1, y0, y1, z) => quad(look, [[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]], [0, 0, Math.sign(z)]);
  const along = (look, x, y0, y1, z0, z1) => { for (const s of [-1, 1]) quad(look, [[s * x, y0, z0], [s * x, y0, z1], [s * x, y1, z1], [s * x, y1, z0]], [s, 0, 0]); };
  const lamps = (look, x0, x1, y0, y1, z) => { across(look, x0, x1, y0, y1, z); across(look, -x1, -x0, y0, y1, z); };
  build({ loft, block, across, along, lamps });
  const out = {};
  for (const [name, data] of Object.entries(parts)) {
    const geometry = new THREE.BufferGeometry();
    for (const [key, values] of Object.entries(data)) geometry.setAttribute(key, new THREE.Float32BufferAttribute(values, key === 'tw' || key === 'rw' ? 1 : 3));
    geometry.computeVertexNormals();
    out[name] = pack(geometry, name === 'glass');
  }
  return out;
}

// A car: the lower body, then the cabin, whose tops are rear window, roof and windscreen.
const car = (lower, cabin, hw) => ({ loft, block, along, lamps }) => {
  loft(lower, PAINTED);
  along(SILL, hw + .005, .2, .42, -1.6, 1.6);
  loft(cabin, PANE, i => i === 1 ? ROOF : PANE);
  const [tail, nose] = [lower[0], lower.at(-1)];
  for (const z of [-1.35, 1.4]) block(BLACK, z - .3, z + .3, 0, .56, hw + .01);
  lamps(HEAD, .3, nose[4], nose[2] - .18, nose[2] - .05, nose[0] + .01);
  lamps(TAIL, .4, tail[4], tail[2] - .2, tail[2] - .05, tail[0] - .01);
};
// Each with the size it was drawn at, so that it can be stretched to the model it stands in for.
const DISTANT_SHAPES = {
  car: { width: 1.73, height: 1.36, length: 4.4, build: car(
    [[-2.2, .28, .96, .76, .72], [-1.75, .2, 1, .86, .84], [1.15, .2, .94, .86, .84], [2.2, .25, .72, .68, .62]],
    [[-1.75, .98, 1.02, .82, .8], [-.95, .95, 1.36, .8, .66], [.35, .95, 1.36, .8, .66], [1.15, .92, .96, .82, .8]], .86) },
  estate: { width: 1.9, height: 1.47, length: 4.7, build: car(
    [[-2.35, .3, 1.1, .84, .82], [-2, .2, 1.12, .95, .92], [.95, .2, 1.02, .95, .92], [2.35, .25, .78, .76, .7]],
    [[-2.25, 1.08, 1.13, .9, .88], [-1.85, 1.08, 1.46, .9, .74], [.3, 1, 1.46, .9, .74], [1, .98, 1.04, .9, .88]], .95) },
  minibus: { width: 1.94, height: 2.54, length: 6.33, build: ({ loft, block, across, along, lamps }) => {
    const cream = ['body', rgb('#f2ebd9')];
    loft([[-3.16, .44, 2.06, .96, .96], [2.3, .44, 2.06, .96, .96], [2.66, .44, 1.14, .96, .96], [3.16, .44, .94, .94, .94]], cream, i => i === 1 ? PANE : cream);
    loft([[-3.05, 2.06, 2.52, .95, .8], [2.25, 2.06, 2.52, .95, .8]], ROOF);
    block(['body', rgb('#1c1e22')], -3.18, 3.18, .26, .44, .97);
    for (const z of [-1.4, 1.9]) block(BLACK, z - .38, z + .38, 0, .7, .98);
    along(PANE, .972, 1.18, 1.96, -2.86, 2.24);
    across(PANE, -.68, .68, 1.24, 1.94, -3.17);
    across(['glass', rgb('#e0a020'), 0, 0, [1.2, .62, .1]], -.5, .5, 2.11, 2.29, 2.31);
    lamps(HEAD, .58, .86, .6, .76, 3.17); lamps(TAIL, .71, .85, .64, 1.04, -3.17);
  } },
  bus: { width: 2.4, height: 4.1, length: 10.3, build: ({ loft, block, across, along, lamps }) => {
    const pane = ['glass', rgb('#2a3a46'), 0, 0, [.4, .35, .27]], band = ['body', rgb('#aeb1b5')], skirt = ['body', rgb('#141416')];
    loft([[-5.15, 1.05, 3.9, 1.19, 1.19], [4.75, 1.05, 3.9, 1.19, 1.19], [5.15, 1.05, 3.9, .95, .95]], PAINTED);
    block(band, -5.15, 5.15, .55, 1.05, 1.19);
    block(skirt, -5.13, 5.13, .3, .55, 1.2);
    block(['body', rgb('#c4c7cb')], -5, 4.8, 3.9, 4.08, 1.08);
    for (const z of [-3.5, -2.3, 3.1]) block(BLACK, z - .5, z + .5, 0, .9, 1.21);
    along(PAINTED, 1.205, 2.07, 2.33, -4.8, 4.8);
    along(pane, 1.2, 1.1, 2.05, -4.6, 4.6); along(pane, 1.2, 2.35, 3.6, -4.6, 4.6);
    across(pane, -.92, .92, .9, 2.1, 5.16); across(pane, -.92, .92, 2.37, 3.65, 5.16); across(pane, -.7, .7, 2.37, 3.6, -5.16);
    across(['glass', rgb('#e0a020'), 0, 0, [1.2, .62, .1]], -.92, .92, 2.12, 2.3, 5.16);
    lamps(HEAD, .66, .94, .72, .84, 5.16); lamps(TAIL, .9, 1.07, .62, .98, -5.16);
  } },
};

// Convert quantized GLB attributes to plain Float32 buffers and apply the node's world transform.
function readPartGeometry(part) {
  const src = part.geometry, dst = new THREE.BufferGeometry();
  for (const name of ['position', 'normal']) {
    const attr = src.attributes[name]; if (!attr) continue;
    const values = new Float32Array(attr.count * attr.itemSize);
    for (let i = 0; i < attr.count; i++) for (let c = 0; c < attr.itemSize; c++) values[i * attr.itemSize + c] = attr.getComponent(i, c);
    dst.setAttribute(name, new THREE.BufferAttribute(values, attr.itemSize));
  }
  for (const [from, to] of CUSTOM_ATTRS) {
    const attr = src.attributes[from]; if (!attr) continue;
    const values = new Float32Array(attr.count * attr.itemSize);
    for (let i = 0; i < attr.count; i++) for (let c = 0; c < attr.itemSize; c++) values[i * attr.itemSize + c] = attr.getComponent(i, c);
    dst.setAttribute(to, new THREE.BufferAttribute(values, attr.itemSize));
  }
  if (src.index) dst.setIndex(src.index.clone());
  dst.applyMatrix4(part.matrixWorld);
  src.dispose();
  return pack(dst, part.name.endsWith('_glass'));
}

function makeTier(body, glass, bodyMaterial, glassMaterial, limit, label) {
  const paint = new THREE.InstancedBufferAttribute(new Float32Array(limit * 3).fill(1), 3);
  const roof = new THREE.InstancedBufferAttribute(new Float32Array(limit * 3).fill(1), 3);
  paint.setUsage(THREE.DynamicDrawUsage);
  roof.setUsage(THREE.DynamicDrawUsage);
  body.setAttribute('paint', paint);
  body.setAttribute('roof', roof);
  const bodyMesh = new THREE.InstancedMesh(instanced(body), bodyMaterial, limit);
  const glassMesh = new THREE.InstancedMesh(instanced(glass), glassMaterial, limit);
  bodyMesh.name = label + ':body'; glassMesh.name = label + ':glass';
  for (const mesh of [bodyMesh, glassMesh]) {
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  }
  return { meshes: [bodyMesh, glassMesh], paint, roof, limit, used: 0 };
}

function loadProcedural(kind, bodyMaterial, glassMaterial, limit) {
  const built = kind === 'minibus' ? buildMinibusGeometry() : buildBusGeometry();
  const { body, glass, length, width, height } = built;
  const n = body.attributes.position.count;
  // Minibus puts tw = 1 on its roof dome; mirror that into rw so paint stays cream and roof switches green/red.
  const rw = kind === 'minibus'
    ? new Float32Array(body.attributes.tw.array)
    : new Float32Array(n);
  body.setAttribute('rw', new THREE.BufferAttribute(rw, 1));
  const tier = makeTier(pack(body, false), pack(glass, true), bodyMaterial, glassMaterial, limit, kind);
  return { near: tier, far: tier, tiers: [tier], length, width, height };
}

async function loadModel(spec, bodyMaterial, glassMaterial, limit, loader) {
  if (spec.procedural) return loadProcedural(spec.procedural, bodyMaterial, glassMaterial, limit);
  const gltf = await loader.loadAsync('./assets/vehicles/' + spec.file);
  gltf.scene.updateMatrixWorld(true);
  const parts = {};
  gltf.scene.traverse(node => {
    if (node.isMesh && /^(near|far)_(body|glass)$/.test(node.name)) parts[node.name] = readPartGeometry(node);
  });
  const label = spec.file.replace(/\.glb$/, '');
  const near = makeTier(parts.near_body, parts.near_glass, bodyMaterial, glassMaterial, Math.min(limit, 64), label + ':near');
  const far = makeTier(parts.far_body, parts.far_glass, bodyMaterial, glassMaterial, limit, label + ':far');
  parts.near_body.computeBoundingBox(); parts.near_glass.computeBoundingBox();
  const box = parts.near_body.boundingBox.clone().union(parts.near_glass.boundingBox);
  return { near, far, tiers: [near, far], length: box.max.z - box.min.z, width: box.max.x - box.min.x, height: box.max.y };
}

function materials(envMap, lit) {
  const body = new THREE.MeshStandardNodeMaterial({ roughness: .48, metalness: .12 }), glass = new THREE.MeshStandardNodeMaterial({ roughness: .12, metalness: .5 });
  // Where `pack` put them: which paint in vc.w, glow at half strength.
  const vc = attribute('vc', 'vec4'), paint = mix(attribute('paint', 'vec3'), attribute('roof', 'vec3'), step(.75, vc.w));
  body.colorNode = mix(vc.xyz, vc.xyz.mul(paint), step(.25, vc.w));
  glass.colorNode = attribute('vc', 'vec3');
  if (lit) glass.emissiveNode = attribute('glow', 'vec3').mul(night).mul(2);
  body.envMap = glass.envMap = envMap; body.envMapIntensity = glass.envMapIntensity = .55;
  return [body, glass];
}

// A set of up to `limit` vehicles: begin(), draw(v) for each one in view, end(). `lit` false is for parked cars.
export async function createFleet(limit, envMap, lit = true) {
  const group = new THREE.Group(), [body, glass] = materials(envMap, lit), loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const models = await Promise.all(MODELS.map(m => loadModel(m, body, glass, limit, loader)));
  // Stand-ins are shared by the models that look alike from far off, to keep the draw calls down.
  const distant = Object.fromEntries(Object.entries(DISTANT_SHAPES).map(([name, { build }]) => {
    const parts = shape(build);
    return [name, makeTier(parts.body, parts.glass, body, glass, limit, name + ':distant')];
  }));
  models.forEach((model, i) => {
    const name = MODELS[i].distant, size = DISTANT_SHAPES[name];
    model.distant = distant[name]; model.stretch = [model.width / size.width, model.height / size.height, model.length / size.length];
    model.tiers.push(model.distant);
  });
  const tiers = [...new Set(models.flatMap(m => m.tiers))];
  for (const tier of tiers) group.add(...tier.meshes);
  const flat = (material, order) => {
    const mesh = new THREE.InstancedMesh(instanced(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)), material, limit);
    mesh.frustumCulled = false; mesh.renderOrder = order; mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage); mesh.userData.flat = true; group.add(mesh); return mesh;
  };
  const light = colour => { const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }); m.colorNode = colour.mul(night); m.opacityNode = float(1); return m; };
  const dark = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false });
  // Darkest under the middle, soft past the sills.
  const rim = uv().sub(.5).abs().mul(2); dark.colorNode = vec3(0, 0, 0);
  dark.opacityNode = smoothstep(.55, 1, rim.x).oneMinus().mul(smoothstep(.8, 1, rim.y).oneMinus()).mul(.62);
  const shadows = flat(dark, 1);
  // Dipped headlamps: two beams that open out and run into one, brightest a few metres ahead of the bumper.
  const on = uv().y, across = uv().x.sub(.5).abs(), spread = on.mul(.26).add(.075);
  const beam = across.sub(.11).div(spread).pow(2).negate().exp().mul(smoothstep(0, .12, on)).mul(on.mul(-3.4).exp()).mul(smoothstep(1, .6, on));
  const tail = uv().sub(.5).mul(2).length().oneMinus().max(0).pow(2);
  const beams = lit && flat(light(vec3(1, .9, .74).mul(beam).mul(.34)), 2), tails = lit && flat(light(vec3(1, .07, .035).mul(tail).mul(.32)), 2);

  // The lit box on a taxi's roof.
  const sign = new THREE.MeshStandardNodeMaterial({ color: 0xe9e4d2, roughness: .5 }); sign.emissiveNode = vec3(1, .86, .55).mul(night).mul(lit ? 1.3 : 0);
  const signs = new THREE.InstancedMesh(instanced(new THREE.BoxGeometry(.52, .15, .2)), sign, Math.min(limit, 400)); signs.frustumCulled = false; signs.instanceMatrix.setUsage(THREE.DynamicDrawUsage); group.add(signs); let taxis = 0;
  const dummy = new THREE.Object3D(), flats = [shadows, beams, tails].filter(Boolean); let n = 0;
  const place = (mesh, index, v, y, z, sx, sy, sz) => {
    dummy.position.set(v.x + v.dx * z, y + v.y, v.z + v.dz * z); dummy.rotation.set(0, v.heading, 0); dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix(); mesh.setMatrixAt(index, dummy.matrix);
  };
  return {
    group,
    begin() { n = taxis = 0; for (const tier of tiers) tier.used = 0; },
    // `level`: 0 (or false) the full car, 1 (or true) the light one, 2 the far-off stand-in.
    draw(v, level) {
      if (n >= limit) return;
      const list = KIND_MODELS[v.kind], model = models[list[Math.floor(v.pick * list.length)]], tier = level === 2 ? model.distant : level || model.near.used >= model.near.limit ? model.far : model.near;
      if (tier.used >= tier.limit) return;
      const slot = tier.used++, s = v.length / model.length;
      const colour = v.kind === 0 ? TAXI : v.kind === 1 ? CREAM : v.kind === 2 ? BUS : PAINT[Math.floor(v.paint * PAINT.length)];
      const roof = v.kind === 0 ? SILVER : v.kind === 1 ? (v.paint < .6 ? MINIBUS_GREEN : MINIBUS_RED) : colour;
      tier.paint.setXYZ(slot, colour.r, colour.g, colour.b); tier.roof.setXYZ(slot, roof.r, roof.g, roof.b);
      const [sx, sy, sz] = level === 2 ? model.stretch : SAME;
      for (const mesh of tier.meshes) place(mesh, slot, v, 0, 0, s * sx, s * sy, s * sz);
      if (v.kind === 0 && taxis < signs.count) place(signs, taxis++, v, model.height * s + .06, -.25, 1, 1, 1);
      place(shadows, n, v, .055, 0, v.width * 1.3, 1, v.length * 1.1);
      if (lit) { place(beams, n, v, .085, v.length / 2 + 8.8, 7, 1, 18); place(tails, n, v, .085, -v.length / 2 - .9, v.width * 1.3, 1, 3.4); }
      n++;
    },
    end() {
      signs.geometry.instanceCount = taxis; signs.visible = taxis > 0; signs.instanceMatrix.needsUpdate = taxis > 0;
      for (const tier of tiers) {
        for (const mesh of tier.meshes) { mesh.geometry.instanceCount = tier.used; mesh.visible = tier.used > 0; mesh.instanceMatrix.needsUpdate = tier.used > 0; }
        tier.paint.needsUpdate = tier.roof.needsUpdate = tier.used > 0;
      }
      for (const mesh of flats) { mesh.geometry.instanceCount = n; mesh.visible = n > 0; mesh.instanceMatrix.needsUpdate = true; }
    },
    // One of every model and size, out of sight below the ground, so that the first bus round a corner costs no stall.
    warm({ x, z }) { for (const level of [2, 1, 0]) KIND_MODELS.forEach((list, kind) => list.forEach((_, i) => this.draw({ x, y: -60, z, dx: 0, dz: 1, heading: 0, length: 4, width: 2, kind, pick: (i + .5) / list.length, paint: 0 }, level))); },
  };
}
