// A distant skyline band that follows the camera, so streets that run out of map data end in haze and towers
// rather than bare ground and sky. One mesh and one canvas texture; it is invented backdrop, not real buildings.
import * as THREE from 'three';
import { texture, uv, vec3, mix, uniform, float } from 'three/tsl';
import { night } from './world.js';

const RADIUS = 600, HEIGHT = 120, REPEAT = 4;

function drawBand(width = 2048, height = 256) {
  const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
  const g = canvas.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, width, height);
  let seed = 9173;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  // Two depths: the far row is lower and fainter (red = coverage, blue = depth), windows in green.
  for (const [layer, minH, maxH, depth] of [[0, .18, .5, 120], [1, .25, .85, 255]]) {
    for (let x = -20; x < width;) {
      const w = 18 + random() * (layer ? 46 : 60), h = height * (minH + random() * (maxH - minH));
      g.fillStyle = `rgb(255,0,${depth})`; g.fillRect(x, height - h, w, h);
      if (layer && random() < .3) g.fillRect(x + w * .4, height - h - 10 - random() * 16, 2, 26); // rooftop mast
      if (layer) for (let y = height - h + 6; y < height - 4; y += 7) for (let wx = x + 3; wx < x + w - 3; wx += 5)
        if (random() < .22) { g.fillStyle = `rgb(255,${140 + random() * 115 | 0},${depth})`; g.fillRect(wx, y, 2, 3); }
      x += w + (random() < .2 ? random() * 24 : 0);
    }
  }
  const map = new THREE.CanvasTexture(canvas);
  map.wrapS = THREE.RepeatWrapping; map.colorSpace = THREE.NoColorSpace; map.generateMipmaps = false;
  map.minFilter = map.magFilter = THREE.LinearFilter;
  return map;
}

export function createSkyline() {
  const geometry = new THREE.CylinderGeometry(RADIUS, RADIUS, HEIGHT, 96, 1, true).translate(0, HEIGHT / 2 - 4, 0);
  const uvs = geometry.attributes.uv; for (let i = 0; i < uvs.count; i++) uvs.setX(i, uvs.getX(i) * REPEAT);
  const sky = uniform(new THREE.Color());
  const band = texture(drawBand(), uv());
  const material = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, fog: false });
  // Far row sits deeper in the haze than the near row; both stay close to the sky colour.
  const haze = mix(float(.55), float(.78), band.b.oneMinus());
  const tower = mix(vec3(.10, .12, .15), sky.mul(.42), night);
  const lit = vec3(1.0, .72, .38).mul(band.g).mul(night).mul(.16);
  material.colorNode = mix(tower, sky, haze.add(night.mul(-.12))).add(lit);
  material.opacityNode = band.r; material.alphaTest = .5;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'skyline'; mesh.frustumCulled = false; mesh.renderOrder = -3;
  return {
    mesh,
    update(camera, background) { mesh.position.set(camera.position.x, 0, camera.position.z); if (background?.isColor) sky.value.copy(background); },
  };
}
