// Far trees: the park tree model is photographed once at boot from many sides, and every planted tree beyond the model
// range is a single card showing the nearest of those photos. One quad per tree, one draw call for the whole city.
import * as THREE from 'three';
import {
  asin, atan, attribute, cameraViewMatrix, clamp, cos, cross, dFdx, dFdy, dot, faceDirection, float, floor, Fn, fract, length, log2, max,
  mix, mod, normalGeometry, normalize, normalLocal, positionGeometry, positionWorld, screenCoordinate, sin, smoothstep, step,
  texture, uniform, varyingProperty, vec2, vec3, vec4,
} from 'three/tsl';
import { night } from './world.js';

const YAWS = 12, PITCHES = 5, CELL = 128; // every 30 degrees round, every 22.5 degrees from level to straight down
const BAND = 30; // metres over which the model gives way to its card
// Leaves cover less of each smaller mip; without a lift the far crowns would thin away to twigs.
const COVER = .18;
// One averaged normal catches more sun than the scatter of leaves it stands for; matched to the model by eye.
const TONE = .76;

export async function createTreeImpostors(renderer, parts, trees) {
  const bounds = new THREE.Box3();
  for (const p of parts) { p.geometry.computeBoundingBox(); bounds.union(p.geometry.boundingBox); }
  const middle = (bounds.min.y + bounds.max.y) / 2;
  let radius = 0;
  for (const { geometry } of parts) {
    const at = geometry.attributes.position;
    for (let i = 0; i < at.count; i++) radius = Math.max(radius, Math.hypot(at.getX(i), at.getY(i) - middle, at.getZ(i)));
  }
  radius *= 1.04; // a clear rim keeps neighbouring photos out of each other's mips

  const [albedo, normals] = await bake(renderer, parts, middle, radius);

  // Model and card split the screen pixels between them by the same noise, so the hand-over needs no sorting.
  const eye = uniform(new THREE.Vector3()), end = uniform(130);
  const noise = fract(fract(dot(screenCoordinate.xy, vec2(.06711056, .00583715))).mul(52.9829189));
  const fade = smoothstep(end.sub(BAND), end, length(positionWorld.sub(eye))), model = step(fade, noise);
  for (const { material, alpha } of parts) {
    material.opacityNode = alpha.mul(model);
    material.alphaTest ||= .5;
  }

  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  geometry.setAttribute('tree', new THREE.InstancedBufferAttribute(new Float32Array(trees.flatMap(t => [t.x, t.z, t.size, t.tall])), 4));
  geometry.setAttribute('turn', new THREE.InstancedBufferAttribute(new Float32Array(trees.map(t => t.angle)), 1));
  geometry.instanceCount = trees.length;

  const tree = attribute('tree', 'vec4'), turn = attribute('turn', 'float');
  const uvAt = varyingProperty('vec2', 'vCardUv'), turned = varyingProperty('vec2', 'vCardTurn'), shrunk = varyingProperty('vec3', 'vCardScale');
  // Turns a vector about the vertical, as the model instances are turned; `by` is (cos, sin).
  const spin = (v, by) => vec3(v.x.mul(by.x).add(v.z.mul(by.y)), v.y, v.z.mul(by.x).sub(v.x.mul(by.y)));

  const material = new THREE.MeshStandardNodeMaterial({ roughness: .95, alphaTest: .5 });
  material.positionNode = Fn(() => {
    const by = vec2(cos(turn), sin(turn)), scale = vec3(tree.z, tree.w, tree.z);
    const centre = vec3(tree.x, tree.w.mul(middle), tree.y), away = eye.sub(centre);
    // Stretching a tree and looking at it is the same as looking at the unstretched tree from a shifted angle, so
    // the direction is taken in the model's own space and the card stretched along with it.
    const seen = normalize(spin(away, vec2(by.x, by.y.negate())).div(scale));
    const view = normalize(vec3(seen.x, max(seen.y, 0), seen.z));
    const yaw = atan(view.x, view.z), pitch = asin(clamp(view.y, 0, 1));
    const column = mod(floor(yaw.div(Math.PI * 2 / YAWS).add(.5)), YAWS), row = floor(pitch.div(Math.PI / 2 / (PITCHES - 1)).add(.5));
    const right = vec3(cos(yaw), 0, sin(yaw).negate()), up = cross(view, right);
    const corner = right.mul(positionGeometry.x).add(up.mul(positionGeometry.y)).mul(radius);
    // Cards wholly inside the model range fold to a point and cost no pixels.
    const shown = step(end.sub(BAND).sub(tree.z.mul(radius)), length(away));
    uvAt.assign(vec2(column, row).add(vec2(positionGeometry.x, positionGeometry.y.negate()).mul(.5).add(.5)).div(vec2(YAWS, PITCHES)));
    turned.assign(by); shrunk.assign(scale);
    // The street lamps and the shade read this normal; facing the eye is how most of a crown's seen leaves lie.
    normalLocal.assign(normalize(away));
    return spin(corner.add(vec3(0, middle, 0)).mul(scale), by).mul(shown).add(mix(centre, vec3(tree.x, 0, tree.y), shown));
  })();

  const seen = texture(albedo, uvAt), covered = max(seen.a, .002);
  // Stored as a square root (dark greens band in eight bits) over black, so dividing by cover undoes the filtering.
  const colour = seen.rgb.div(covered);
  material.colorNode = colour.mul(colour).mul(TONE).mul(mix(1, .55, night));
  const texel = uvAt.mul(vec2(YAWS * CELL, PITCHES * CELL));
  const lod = max(log2(max(length(dFdx(texel)), length(dFdy(texel)))), 0);
  material.opacityNode = step(.5, seen.a.mul(lod.mul(COVER).add(1))).mul(float(1).sub(model));
  const leaning = texture(normals, uvAt).rgb.div(covered).mul(2).sub(1);
  material.normalNode = cameraViewMatrix.mul(vec4(normalize(spin(leaning.div(shrunk), turned)), 0)).xyz.normalize();

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'tree-cards'; mesh.frustumCulled = false; // thousands of quads are cheaper drawn than sorted into blocks
  mesh.userData.shadowReady = true; // never a shadow caster or receiver: they stand far outside the shadow box
  return { mesh, eye, end };
}

// Every view is one more copy of the tree, turned to face a single flat camera, so one render makes the whole sheet.
async function bake(renderer, parts, middle, radius) {
  const size = radius * 2;
  const camera = new THREE.OrthographicCamera(0, YAWS * size, 0, -PITCHES * size, 1, radius * 4);
  camera.position.z = radius * 2;
  const sheet = async (name, paint) => {
    const scene = new THREE.Scene(), materials = [];
    const meshes = parts.map(part => {
      const material = new THREE.MeshBasicNodeMaterial({ side: part.material.side, alphaTest: part.material.alphaTest });
      material.colorNode = paint(part); material.opacityNode = part.alpha;
      materials.push(material);
      const mesh = new THREE.InstancedMesh(part.geometry, material, YAWS * PITCHES);
      mesh.frustumCulled = false; scene.add(mesh); return mesh;
    });
    const view = new THREE.Vector3(), right = new THREE.Vector3(), up = new THREE.Vector3(), turn = new THREE.Matrix4(), place = new THREE.Matrix4();
    const sink = new THREE.Matrix4().makeTranslation(0, -middle, 0);
    for (let row = 0; row < PITCHES; row++) for (let column = 0; column < YAWS; column++) {
      const yaw = column / YAWS * Math.PI * 2, pitch = row / (PITCHES - 1) * Math.PI / 2;
      view.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
      right.set(Math.cos(yaw), 0, -Math.sin(yaw)); up.crossVectors(view, right);
      turn.makeBasis(right, up, view).transpose();
      place.makeTranslation((column + .5) * size, -(row + .5) * size, 0).multiply(turn).multiply(sink);
      for (const mesh of meshes) mesh.setMatrixAt(row * YAWS + column, place);
    }
    const target = new THREE.RenderTarget(YAWS * CELL, PITCHES * CELL, { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
    target.texture.name = name; target.texture.anisotropy = 2;
    renderer.setRenderTarget(target);
    await renderer.renderAsync(scene, camera);
    for (const material of materials) material.dispose();
    return target.texture;
  };
  const before = renderer.getRenderTarget(), clear = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha();
  renderer.setClearColor(0, 0);
  const albedo = await sheet('tree-cards-albedo', part => part.albedo.sqrt());
  const normals = await sheet('tree-cards-normal', () => normalGeometry.mul(faceDirection).mul(.5).add(.5));
  renderer.setRenderTarget(before); renderer.setClearColor(clear, alpha);
  return [albedo, normals];
}
