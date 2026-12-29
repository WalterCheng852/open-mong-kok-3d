// Licensed civilian animations are baked once; crowds share pose geometry instead of sixty skeletons.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { attribute, mix, smoothstep, step, uv, vec3 } from 'three/tsl';
import { night } from './world.js';

const FRAMES = 12;
const FILES = ['Casual_2.glb', 'Casual_Hoodie.glb', 'Women_Casual.glb'];
// Muted street palettes: tops (navy, charcoal, off-white, olive, beige, washed blue, burgundy, grey) and bottoms.
const TOPS = ['#2c3a4f', '#383b40', '#dcd8ce', '#5a624a', '#b8ab96', '#566f8a', '#63333b', '#76797d'].map(c => new THREE.Color(c));
const BOTTOMS = ['#272d38', '#33363b', '#6d6558', '#46586e', '#585b60'].map(c => new THREE.Color(c));

// Weight 1 = top, 2 = trousers/shorts, 0 = keep original colour (skin, hair, eyes, shoes).
// Shoes share material names with tops (Purple, White), so the Body/Legs group name separates them.
function clothWeight(mesh) {
  const name = mesh.material?.name || '';
  if (/^(Skin|Hair|Eye|Brown$)/i.test(name)) return 0;
  const part = mesh.name + ' ' + (mesh.parent?.name || '');
  if (/Body/i.test(part)) return 1;
  if (/Legs/i.test(part)) return 2;
  return 0;
}

// What stays on the GPU, in bytes: normals and colours at 8 bits. WebGPU wants those four wide, so the cloth weight
// (0, 1 or 2, stored halved) rides in the colour's w. Positions stay Float32, and every pose shares one index.
function pack(geometry) {
  const { normal, color, cloth } = geometry.attributes, count = color.count;
  const normals = new Int8Array(count * 4), colours = new Uint8Array(count * 4);
  for (let i = 0; i < count; i++) {
    for (let c = 0; c < 3; c++) {
      normals[i * 4 + c] = Math.round(normal.getComponent(i, c) * 127);
      colours[i * 4 + c] = Math.round(color.getComponent(i, c) * 255);
    }
    colours[i * 4 + 3] = Math.round(cloth.getX(i) * 127.5);
  }
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 4, true));
  geometry.setAttribute('color', new THREE.BufferAttribute(colours, 4, true));
  geometry.deleteAttribute('cloth');
}

function bakeCharacter(gltf) {
  const root = gltf.scene, meshes = [], vertex = new THREE.Vector3();
  root.traverse(mesh => { if (mesh.isMesh) meshes.push(mesh); });
  const weights = meshes.map(clothWeight);
  const mixer = new THREE.AnimationMixer(root);
  function snapshot() {
    root.updateMatrixWorld(true);
    const parts = meshes.map((mesh, m) => {
      const source = mesh.geometry, count = source.attributes.position.count;
      const positions = new Float32Array(count * 3), colours = new Float32Array(count * 3), cloth = new Float32Array(count);
      cloth.fill(weights[m]);
      for (let i = 0; i < count; i++) {
        vertex.fromBufferAttribute(source.attributes.position, i);
        if (mesh.isSkinnedMesh) mesh.applyBoneTransform(i, vertex);
        vertex.applyMatrix4(mesh.matrixWorld).toArray(positions, i * 3);
        mesh.material.color.toArray(colours, i * 3);
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geometry.setAttribute('color', new THREE.BufferAttribute(colours, 3));
      geometry.setAttribute('cloth', new THREE.BufferAttribute(cloth, 1));
      geometry.setIndex(source.index.clone());
      return geometry;
    });
    const geometry = mergeGeometries(parts);
    for (const part of parts) part.dispose();
    geometry.computeVertexNormals(); geometry.computeBoundingBox();
    return geometry;
  }
  function sample(name, count) {
    const clip = THREE.AnimationClip.findByName(gltf.animations, name);
    if (!clip) throw new Error('Missing civilian animation: ' + name);
    mixer.stopAllAction(); mixer.clipAction(clip).reset().play();
    const poses = [];
    for (let i = 0; i < count; i++) { mixer.setTime(clip.duration * i / count); poses.push(snapshot()); }
    return { poses, duration: clip.duration };
  }
  const idle = sample('Idle', 1), walk = sample('Walk', FRAMES), wave = sample('Wave', FRAMES);
  // The clip strides out like a march. A third of the way back towards standing is how people walk past shops.
  for (const geometry of walk.poses) {
    const to = geometry.attributes.position.array, from = idle.poses[0].attributes.position.array;
    for (let i = 0; i < to.length; i++) to[i] += (from[i] - to[i]) * .34;
    geometry.computeVertexNormals(); geometry.computeBoundingBox();
  }
  const bounds = idle.poses[0].boundingBox, scale = 1.72 / (bounds.max.y - bounds.min.y);
  const centerX = (bounds.min.x + bounds.max.x) / 2, centerZ = (bounds.min.z + bounds.max.z) / 2;
  for (const geometry of [...idle.poses, ...walk.poses, ...wave.poses]) {
    // Keep the lowest shoe on the pavement, including poses with a lifted foot.
    geometry.translate(-centerX, -geometry.boundingBox.min.y, -centerZ);
    geometry.scale(scale, scale, scale); geometry.computeBoundingSphere();
  }
  mixer.stopAllAction(); mixer.uncacheRoot(root);
  const { index } = idle.poses[0];
  for (const geometry of [...idle.poses, ...walk.poses, ...wave.poses]) { pack(geometry); geometry.setIndex(index); }
  const materials = new Set();
  for (const mesh of meshes) { mesh.geometry.dispose(); materials.add(mesh.material); }
  for (const material of materials) material.dispose();
  return { idle: idle.poses[0], walk: walk.poses, wave: wave.poses, walkDuration: walk.duration, waveDuration: wave.duration };
}

export async function loadPeople() {
  const loader = new GLTFLoader();
  const [far, ...characters] = await Promise.all([fetch('./assets/people/far.json').then(r => r.json()),
    ...FILES.map(async file => bakeCharacter(await loader.loadAsync('./assets/people/' + file)))]);
  characters.forEach((character, i) => {
    const light = far[FILES[i]];
    if (light.vertices !== character.idle.attributes.position.count) throw new Error('Run tools/build-people-far.mjs: ' + FILES[i] + ' has changed');
    character.farIndex = new THREE.BufferAttribute(new Uint16Array(light.index), 1);
  });
  // Replace (not multiply) cloth colours because the source GLBs have very dark base tones on some garments.
  // Omit vertexColors so Three.js does not multiply colorNode by the raw vertex colour a second time.
  // One node for both: r172 takes an attribute's shader type from whoever reads it first, so reading `color` as vec3
  // anywhere would lose its w.
  const colour = attribute('color', 'vec4'), cloth = colour.w.mul(2);
  const isTop = step(.5, cloth).mul(step(cloth, 1.5)), isBot = step(1.5, cloth);
  const material = new THREE.MeshStandardNodeMaterial({ roughness: .85, side: THREE.DoubleSide });
  material.colorNode = mix(mix(colour.xyz, attribute('topTint', 'vec3'), isTop), attribute('botTint', 'vec3'), isBot);
  // Shopfronts light the footway at night; without a share of that light people there are black cut-outs.
  material.emissiveNode = material.colorNode.mul(night.mul(.12));
  return {
    createCrowd(capacity, hailing = false) {
      const group = new THREE.Group(), buckets = [], entries = [], dummy = new THREE.Object3D();
      const cap = Math.max(2, Math.min(56, capacity)); // per pose: the crowd spreads over all of them, and each buffer is sent every frame
      for (const character of characters) {
        const poses = [character.idle, ...(hailing ? character.wave : character.walk)];
        // Distant people: the light body, in every other pose of the walk.
        const farPoses = hailing ? [] : poses.filter((_, i) => i === 0 || i % 2);
        buckets.push([...poses, ...farPoses].map((geometry, pose) => {
          const instances = new THREE.InstancedBufferGeometry();
          for (const name of Object.keys(geometry.attributes)) instances.setAttribute(name, geometry.attributes[name]);
          instances.setIndex(pose < poses.length ? geometry.index : character.farIndex); instances.boundingSphere = geometry.boundingSphere;
          instances.instanceCount = 0;
          const topTint = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3).fill(1), 3);
          const botTint = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3).fill(1), 3);
          topTint.setUsage(THREE.DynamicDrawUsage); botTint.setUsage(THREE.DynamicDrawUsage);
          instances.setAttribute('topTint', topTint); instances.setAttribute('botTint', botTint);
          // r172 sizes the instance UBO and caches its bindings from mesh.count. Keep that capacity stable,
          // including single passengers, and vary only the geometry's actual draw count.
          const mesh = new THREE.InstancedMesh(instances, material, cap);
          mesh.visible = false; mesh.frustumCulled = false;
          mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage); group.add(mesh);
          const entry = { mesh, topTint, botTint };
          entries.push(entry);
          return entry;
        }));
      }
      // A soft dark patch under each figure near the camera, or it floats once the sun is gone.
      const patch = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false }), disc = new THREE.InstancedBufferGeometry(), plane = new THREE.PlaneGeometry(.95, .95).rotateX(-Math.PI / 2);
      patch.colorNode = vec3(0, 0, 0); patch.opacityNode = smoothstep(.1, 1, uv().sub(.5).length().mul(2)).oneMinus().mul(.6);
      for (const name of Object.keys(plane.attributes)) disc.setAttribute(name, plane.attributes[name]);
      disc.setIndex(plane.index); disc.instanceCount = 0;
      const feet = new THREE.InstancedMesh(disc, patch, capacity); feet.frustumCulled = false; feet.renderOrder = 1; feet.instanceMatrix.setUsage(THREE.DynamicDrawUsage); group.add(feet);
      return {
        group,
        begin() { disc.instanceCount = 0; for (const entry of entries) entry.mesh.geometry.instanceCount = 0; },
        draw(id, x, z, heading, moving, time, y = 0, size = 1, far = false) {
          const variant = id % characters.length, character = characters[variant];
          const duration = hailing ? character.waveDuration : character.walkDuration;
          const frame = moving || hailing ? 1 + Math.floor((time / duration + id * .618) * FRAMES) % FRAMES : 0;
          const entry = buckets[variant][far ? FRAMES + 1 + (frame + 1 >> 1) : frame], slot = entry.mesh.geometry.instanceCount;
          if (slot >= cap) return;
          entry.mesh.geometry.instanceCount++;
          dummy.position.set(x, y, z); dummy.rotation.set(0, heading, 0);
          dummy.scale.setScalar((.96 + id % 5 * .02) * size); dummy.updateMatrix();
          entry.mesh.setMatrixAt(slot, dummy.matrix);
          if (!far && disc.instanceCount < capacity) { dummy.position.y = y + .012; dummy.updateMatrix(); feet.setMatrixAt(disc.instanceCount++, dummy.matrix); }
          const top = TOPS[(Math.imul(id + 1, 2654435761) >>> 0) % TOPS.length];
          const bot = BOTTOMS[(Math.imul(id + 18, 2654435761) >>> 0) % BOTTOMS.length];
          entry.topTint.setXYZ(slot, top.r, top.g, top.b);
          entry.botTint.setXYZ(slot, bot.r, bot.g, bot.b);
        },
        // Every pose is its own mesh with its own shader build, a visible hitch on a phone when a pose first comes into
        // view. Show one figure of no size in each of them for the first frame, behind the loading screen.
        warm() {
          dummy.scale.setScalar(0); dummy.updateMatrix();
          for (const { mesh } of entries) { mesh.setMatrixAt(0, dummy.matrix); mesh.geometry.instanceCount = 1; mesh.visible = true; }
        },
        end() {
          feet.visible = disc.instanceCount > 0; feet.instanceMatrix.needsUpdate = true;
          for (const entry of entries) {
            const visible = entry.mesh.geometry.instanceCount > 0;
            entry.mesh.visible = visible;
            if (visible) {
              entry.mesh.instanceMatrix.needsUpdate = true;
              entry.topTint.needsUpdate = true;
              entry.botTint.needsUpdate = true;
            }
          }
        },
      };
    },
  };
}
