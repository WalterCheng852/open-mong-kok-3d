// Real shadows round the car on the high desktop tier: vehicles, people, posts, railings and buildings all cast them.
// The baked map in sun-shade.js still shades everything further away, and every other tier, at no cost per frame.
// The two hand over inside the shadow box, so a building's shade never appears twice with two different edges.
import * as THREE from 'three';
import { SUN } from './sun-shade.js';

const HALF = 62;      // metres from the centre of the box to its side
const AHEAD = 34;     // the box sits ahead of the driver, where the eye is
const SIZE = 2560;    // about 5 cm of street per texel
const DISTANCE = 330; // far enough up the sun's ray to include the tallest block that can shade the box

export function createSunShadow(renderer, sun, shade) {
  const shadow = sun.shadow, box = shadow.camera, texel = HALF * 2 / SIZE;
  shadow.mapSize.set(SIZE, SIZE);
  Object.assign(box, { left: -HALF, right: HALF, top: HALF, bottom: -HALF, near: 1, far: DISTANCE + 120 });
  box.updateProjectionMatrix();
  shadow.bias = -.0006; shadow.normalBias = .035; shadow.radius = 1.6;
  shadow.autoUpdate = false; // once per frame, not once more for every mirror
  // Draw the map once before anything reads it, at night and on every tier: r172 replaces the texture on the first
  // draw, and a wall already bound to the old one makes the GPU refuse every frame after that (a black street).
  shadow.needsUpdate = true;
  // The sun's own axes: the box moves in whole texels along them, or every edge would crawl while driving.
  const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), SUN).normalize();
  const up = new THREE.Vector3().crossVectors(SUN, right).normalize();
  const centre = new THREE.Vector3();
  shade.near.right.value.copy(right); shade.near.up.value.copy(up); shade.near.half.value = HALF;
  let on = false;
  return {
    get on() { return on; },
    // Turning shadows on or off rebuilds every lit shader, so the tier decides it and a slow frame never does.
    set(enabled) {
      if (enabled) renderer.shadowMap.enabled = true;
      on = enabled; sun.castShadow = enabled || sun.castShadow;
      shadow.intensity = enabled ? 1 : 0; shade.near.on.value = enabled ? 1 : 0;
    },
    update(x, y, z, heading, night) {
      if (!on || night) return;
      centre.set(x + Math.sin(heading) * AHEAD, y, z + Math.cos(heading) * AHEAD);
      const u = Math.round(centre.dot(right) / texel) * texel, v = Math.round(centre.dot(up) / texel) * texel, w = centre.dot(SUN);
      centre.set(0, 0, 0).addScaledVector(right, u).addScaledVector(up, v).addScaledVector(SUN, w);
      shade.near.centre.value.copy(centre);
      sun.target.position.copy(centre); sun.target.updateMatrixWorld();
      sun.position.copy(centre).addScaledVector(SUN, DISTANCE);
      shadow.needsUpdate = true;
    },
  };
}

// Who takes part. Everything lit receives; only what throws a shadow worth seeing casts one, because each caster is
// drawn a second time every frame. Ground-hugging and see-through parts, and everything inside a car, stay out.
const FLAT = /^(kerbs|road-beds|manhole|interchange|road-end-lamps|skyline|landcover|roadmarks|rain)|glass$/;
export function castsAndReceives(root) {
  root.traverse(o => {
    if (!o.isMesh || o.userData.shadowReady) return;
    o.userData.shadowReady = true;
    const material = Array.isArray(o.material) ? o.material[0] : o.material;
    const lit = !!(material?.isMeshStandardNodeMaterial || material?.isMeshStandardMaterial);
    o.receiveShadow = lit;
    o.castShadow = lit && !material.transparent && material.depthWrite !== false && !FLAT.test(o.name);
  });
}

// A player's car is up to a hundred meshes; its shadow comes from the wheels and the parts as long as the car itself.
export function carCasts(model) {
  const whole = new THREE.Box3().setFromObject(model), size = new THREE.Vector3(), box = new THREE.Box3();
  const length = Math.max(...whole.getSize(size).toArray());
  model.traverse(o => {
    if (!o.isMesh) return;
    o.userData.shadowReady = true; o.receiveShadow = true;
    const across = Math.max(...box.setFromObject(o).getSize(size).toArray());
    let wheel = false; for (let p = o.parent; p && !wheel; p = p.parent) wheel = /wheel/i.test(p.name) && !/steering/i.test(p.name);
    o.castShadow = !o.material.transparent && (across > length * .55 || (wheel && across > .5)) && !/interior|carpet|seat/i.test(o.name);
  });
}
