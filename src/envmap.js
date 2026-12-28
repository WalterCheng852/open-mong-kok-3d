// What glossy paint, glass and cabin trim reflect. Night: dark sky over a warm horizon, sodium lamp strips and a few
// cool LED shop lights. Day: blue sky between two rows of buildings. Both are drawn into the same texture, so
// switching the hour never touches a material.
import * as THREE from 'three';

export function createStreetEnvironment(renderer) {
  // One generator for good: a new one cannot draw into a target it did not size itself.
  const generator = new THREE.PMREMGenerator(renderer);
  let target = null, shown = null;
  return {
    get texture() { return target?.texture; },
    light(night) {
      if (shown === night) return;
      shown = night;
      const scene = night ? nightStreet() : dayStreet();
      target = generator.fromScene(scene, .02, .1, 100, target);
      scene.traverse(mesh => { if (mesh.isMesh) { mesh.material.map?.dispose(); mesh.geometry.dispose(); mesh.material.dispose(); } });
    },
  };
}

function gradientSphere(stops) {
  const sky = document.createElement('canvas'); sky.width = 4; sky.height = 256;
  const g = sky.getContext('2d'), fill = g.createLinearGradient(0, 0, 0, 256);
  for (const [at, colour] of stops) fill.addColorStop(at, colour);
  g.fillStyle = fill; g.fillRect(0, 0, 4, 256);
  const map = new THREE.CanvasTexture(sky); map.colorSpace = THREE.SRGBColorSpace;
  return new THREE.Mesh(new THREE.SphereGeometry(50, 32, 16), new THREE.MeshBasicMaterial({ map, side: THREE.BackSide }));
}

function dayStreet() {
  const scene = new THREE.Scene();
  scene.add(gradientSphere([[0, '#5c8fd0'], [.36, '#9fc2e6'], [.5, '#dfe9f0'], [.53, '#6d6a66'], [1, '#4a4845']]));
  // Building rows either side, leaving the strip of sky a street really has.
  for (const [x, colour] of [[-16, 0x8b8178], [16, 0x5c6068]]) {
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(90, 17), new THREE.MeshBasicMaterial({ color: colour, side: THREE.DoubleSide }));
    wall.position.set(x, 6, 0); wall.rotation.y = Math.PI / 2; scene.add(wall);
  }
  const sun = new THREE.Mesh(new THREE.SphereGeometry(3, 12, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(1, .93, .8).multiplyScalar(14) }));
  sun.position.set(-20, 36, 13); scene.add(sun);
  return scene;
}

function nightStreet() {
  const scene = new THREE.Scene();
  scene.add(gradientSphere([[0, '#05070e'], [.42, '#141826'], [.5, '#2c2a30'], [.56, '#120f10'], [1, '#060606']]));

  const strip = (colour, strength, x, y, z, w, h) => {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(colour).multiplyScalar(strength), side: THREE.DoubleSide }));
    mesh.position.set(x, y, z); mesh.lookAt(0, y * .6, 0); scene.add(mesh);
  };
  // Lamp heads on both kerbs, running away along the street axis (z).
  for (let i = -3; i <= 3; i++) {
    strip(0xffb060, 3.2, -9, 9, i * 12, 1.6, .5);
    strip(0xffb060, 3.2, 9, 9, i * 12 + 6, 1.6, .5);
  }
  // Shop-front LEDs and signs at street level, cooler and dimmer than the lamps.
  strip(0xdce8ff, 2.2, -14, 4, -8, 10, 1.2); strip(0xdce8ff, 2.2, 14, 3.5, 10, 12, 1);
  strip(0x7fe0ff, 1.6, 14, 6, -14, 4, 2.5); strip(0xff6a8a, 1.4, -14, 7, 16, 3, 3);
  return scene;
}
