// How the traffic looks: light vertex-coloured cars (assets/vehicles, credits in DATA-LICENSES.md) plus a minibus and a
// double-decker built in code. All share one body and one glass material. Where they drive is worked out in traffic.js.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { attribute, float, mix, smoothstep, uv, vec3 } from 'three/tsl';
import { night } from './world.js';
import { buildBusGeometry } from './bus-model.js';
import { buildMinibusGeometry } from './minibus-model.js';

const MODELS = [{ file: 'harbour-s.glb' }, { file: 'ion-s.glb' }, { file: 'trail-w.glb' }, { file: 'ridge-four.glb' }, { procedural: 'minibus' }, { procedural: 'bus' }];
const KIND_MODELS = [[0], [4], [5], [0, 1, 2, 3]]; // taxi, minibus, bus, private car
const PAINT = ['#e6e5e0', '#17191c', '#8b9096', '#e6e5e0', '#3a3e44', '#223550', '#b4b8bc', '#17191c', '#5b2024'].map(c => new THREE.Color(c));
const TAXI = new THREE.Color('#b72c26'), SILVER = new THREE.Color('#b5b6ad'), CREAM = new THREE.Color('#d9cc9e'), BUS = new THREE.Color('#a5161e');
const MINIBUS_GREEN = new THREE.Color('#326b48'), MINIBUS_RED = new THREE.Color('#b72c26');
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
  return dst;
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
  const tier = makeTier(body, glass, bodyMaterial, glassMaterial, limit, kind);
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
  const paint = mix(attribute('paint', 'vec3'), attribute('roof', 'vec3'), attribute('rw', 'float'));
  body.colorNode = mix(attribute('vc', 'vec3'), attribute('vc', 'vec3').mul(paint), attribute('tw', 'float'));
  glass.colorNode = attribute('vc', 'vec3');
  if (lit) glass.emissiveNode = attribute('glow', 'vec3').mul(night);
  body.envMap = glass.envMap = envMap; body.envMapIntensity = glass.envMapIntensity = .55;
  return [body, glass];
}

// A set of up to `limit` vehicles: begin(), draw(v) for each one in view, end(). `lit` false is for parked cars.
export async function createFleet(limit, envMap, lit = true) {
  const group = new THREE.Group(), [body, glass] = materials(envMap, lit), loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const models = await Promise.all(MODELS.map(m => loadModel(m, body, glass, limit, loader))), tiers = [...new Set(models.flatMap(m => m.tiers))];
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
    draw(v, far) {
      if (n >= limit) return;
      const list = KIND_MODELS[v.kind], model = models[list[Math.floor(v.pick * list.length)]], tier = far || model.near.used >= model.near.limit ? model.far : model.near;
      if (tier.used >= tier.limit) return;
      const slot = tier.used++, s = v.length / model.length;
      const colour = v.kind === 0 ? TAXI : v.kind === 1 ? CREAM : v.kind === 2 ? BUS : PAINT[Math.floor(v.paint * PAINT.length)];
      const roof = v.kind === 0 ? SILVER : v.kind === 1 ? (v.paint < .6 ? MINIBUS_GREEN : MINIBUS_RED) : colour;
      tier.paint.setXYZ(slot, colour.r, colour.g, colour.b); tier.roof.setXYZ(slot, roof.r, roof.g, roof.b);
      for (const mesh of tier.meshes) place(mesh, slot, v, 0, 0, s, s, s);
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
    warm({ x, z }) { for (const far of [true, false]) KIND_MODELS.forEach((list, kind) => list.forEach((_, i) => this.draw({ x, y: -60, z, dx: 0, dz: 1, heading: 0, length: 4, width: 2, kind, pick: (i + .5) / list.length, paint: 0 }, far))); },
  };
}
