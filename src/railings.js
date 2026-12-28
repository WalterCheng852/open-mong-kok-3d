// Kerb-side pedestrian railings on TD's surveyed Railing Line alignments (data/td-railings.json).
// The form (posts, top and bottom rails, vertical bars, painted grey steel) and its dimensions are game values
// in the style of Hong Kong roadside railings; TD supplies positions only. Visual only: the road kerb
// (createKerb in world.js) already keeps the car off the pavement.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildBarrierLayout } from './barrier-layout.js';

const HEIGHT = 1.05, POST_STEP = 2, BAR_STEP = .12, CELL = 150, VISIBLE = 260;

export async function createRailings(city) {
  const response = await fetch('./data/td-railings.json');
  if (!response.ok) throw new Error('Unable to load TD railing alignments');
  return buildRailings((await response.json()).railings, city);
}

function barTexture() {
  // One bar per texel row repeat; mipmaps fade the bars into a see-through grey at distance instead of shimmering.
  const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 4;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff'; ctx.fillRect(26, 0, 12, 4);
  const map = new THREE.CanvasTexture(canvas);
  map.wrapS = THREE.RepeatWrapping; map.anisotropy = 4;
  return map;
}

export function buildRailings(sources, city) {
  const group = new THREE.Group(); group.name = 'td-railings';
  const steel = new THREE.MeshStandardNodeMaterial({ color: 0x8f989c, roughness: .45, metalness: .35 });
  const bars = new THREE.MeshStandardNodeMaterial({ color: 0x8f989c, roughness: .45, metalness: .35,
    alphaMap: barTexture(), alphaTest: .5, side: THREE.DoubleSide });
  bars.alphaToCoverage = true;
  const layout = buildBarrierLayout(city, sources.map(r => ({ id: r.id, kind: 'railing', lines: r.lines })), .1);
  const cells = new Map(), post = new THREE.BoxGeometry(.05, HEIGHT, .05).translate(0, HEIGHT / 2, 0);
  const matrix = new THREE.Matrix4(), turn = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
  const at = new THREE.Vector3(), size = new THREE.Vector3();
  for (const { a, b } of layout.segments) {
    const dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz);
    const x = (a[0] + b[0]) / 2, z = (a[1] + b[1]) / 2, key = `${Math.floor(x / CELL)},${Math.floor(z / CELL)}`;
    if (!cells.has(key)) cells.set(key, { x, z, steel: [], bars: [] });
    const cell = cells.get(key), angle = Math.atan2(dx, dz);
    turn.setFromAxisAngle(up, angle);
    for (const [y, h] of [[HEIGHT - .03, .05], [.12, .04]]) {
      const rail = new THREE.BoxGeometry(.04, h, len);
      cell.steel.push(rail.applyMatrix4(matrix.compose(at.set(x - cell.x, y, z - cell.z), turn, size.set(1, 1, 1))));
    }
    const posts = Math.max(1, Math.ceil(len / POST_STEP));
    for (let i = 0; i <= posts; i++) {
      const t = i / posts;
      cell.steel.push(post.clone().translate(a[0] + dx * t - cell.x, 0, a[1] + dz * t - cell.z));
    }
    const panel = new THREE.PlaneGeometry(len, HEIGHT - .22).rotateY(Math.PI / 2);
    const uv = panel.attributes.uv;
    for (let v = 0; v < uv.count; v++) uv.setX(v, uv.getX(v) * len / BAR_STEP);
    cell.bars.push(panel.applyMatrix4(matrix.compose(at.set(x - cell.x, .14 + (HEIGHT - .22) / 2, z - cell.z), turn, size.set(1, 1, 1))));
  }
  let triangles = 0;
  for (const [key, cell] of cells) {
    const chunk = new THREE.Group(); chunk.name = `railings-${key}`; chunk.position.set(cell.x, 0, cell.z);
    for (const [parts, material] of [[cell.steel, steel], [cell.bars, bars]]) {
      const geometry = mergeGeometries(parts); parts.forEach(p => p.dispose());
      geometry.computeBoundingSphere(); triangles += geometry.index.count / 3;
      chunk.add(new THREE.Mesh(geometry, material));
    }
    group.add(chunk);
  }
  post.dispose();
  group.userData.metrics = { ...layout.metrics, cells: cells.size, triangles };
  return { group, layout, update(x, z) {
    for (const cell of group.children) cell.visible = Math.hypot(cell.position.x - x, cell.position.z - z) < VISIBLE;
  } };
}
