// One shared CC0 broadleaf asset; leaf cutouts replace opaque ball-shaped crowns without per-tree objects.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { float, mix, positionGeometry, smoothstep, texture, vec3 } from 'three/tsl';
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
    geometry.computeBoundingBox();
    const middle = geometry.boundingBox.getCenter(new THREE.Vector3()), half = geometry.boundingBox.getSize(new THREE.Vector3()).multiplyScalar(.5);
    if (!geometry.attributes.normal) geometry.computeVertexNormals();
    const material = new THREE.MeshStandardNodeMaterial({ color: source.color, roughness: .95, side: leaf ? THREE.DoubleSide : THREE.FrontSide, alphaTest: leaf ? .45 : 0 });
    // Daylight colour and cover, shared with the far-tree cards (tree-impostor.js), which photograph them.
    // The leaf picture is one flat, loud green, so only its outline is used. The colour is the olive of a Hong Kong
    // street tree, darker inside and under the crown, where less sky gets in.
    const depth = smoothstep(.35, 1, positionGeometry.sub(middle).div(half).length()).mul(smoothstep(-1.1, .7, positionGeometry.y.sub(middle.y).div(half.y)));
    const albedo = leaf ? mix(vec3(.028, .043, .017), vec3(.126, .168, .058), depth) : vec3(...source.color.toArray());
    const alpha = leaf ? texture(source.map).a : float(1);
    if (leaf) source.map.anisotropy = 2;
    material.colorNode = albedo.mul(mix(1, .55, night)); material.opacityNode = alpha;
    parts.push({ geometry, material, albedo, alpha, name: leaf ? 'broadleaf-leaves' : 'broadleaf-branches' });
  });
  return parts;
}
