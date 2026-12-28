// One shared CC0 broadleaf asset; leaf cutouts replace opaque ball-shaped crowns without per-tree objects.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { texture, vec3, mix } from 'three/tsl';
import { night } from './world.js';

// The source trunk is about 0.8 m across under a 5.7 m crown. HyD's surveyed trees have a median trunk diameter of
// 3.4% of the crown width (DBH / SPREAD), about 0.2 m here, so the trunk narrows to a quarter and the limbs widen
// back out inside the foliage, where they still have to reach the leaves.
function slimTrunk(geometry) {
  const position = geometry.attributes.position;
  for (let i = 0; i < position.count; i++) {
    const k = THREE.MathUtils.lerp(.25, .7, THREE.MathUtils.smoothstep(position.getY(i), 2, 4));
    position.setX(i, position.getX(i) * k).setZ(i, position.getZ(i) * k);
  }
  geometry.computeVertexNormals();
}

export async function loadParkTree() {
  const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync('./assets/trees/broadleaf.glb');
  gltf.scene.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(gltf.scene), parts = [];
  gltf.scene.traverse(mesh => {
    if (!mesh.isMesh) return;
    const geometry = mesh.geometry.clone();
    // Meshopt quantization must be expanded before baking transforms into shared geometry.
    for (const name of ['position', 'normal']) {
      const a = geometry.attributes[name]; if (!a) continue;
      const values = new Float32Array(a.count * a.itemSize);
      for (let i = 0; i < a.count; i++) for (let c = 0; c < a.itemSize; c++) values[i * a.itemSize + c] = a.getComponent(i, c);
      geometry.setAttribute(name, new THREE.BufferAttribute(values, a.itemSize));
    }
    geometry.applyMatrix4(mesh.matrixWorld).translate(0, -bounds.min.y, 0).scale(1.35, .9, 1.35);
    const source = mesh.material, leaf = source.name.includes('Leaves');
    if (!leaf) slimTrunk(geometry);
    if (!geometry.attributes.normal) geometry.computeVertexNormals();
    const material = new THREE.MeshStandardNodeMaterial({ color: source.color, roughness: .95, side: leaf ? THREE.DoubleSide : THREE.FrontSide, alphaTest: leaf ? .45 : 0 });
    const tint = vec3(...source.color.toArray()).mul(mix(1, .55, night));
    if (leaf) {
      source.map.anisotropy = 2;
      material.colorNode = texture(source.map).rgb.mul(tint);
      material.opacityNode = texture(source.map).a;
    } else material.colorNode = tint;
    parts.push({ geometry, material, name: leaf ? 'broadleaf-leaves' : 'broadleaf-branches' });
  });
  return parts;
}
