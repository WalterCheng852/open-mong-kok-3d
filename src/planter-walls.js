// HyD wall alignments are authoritative; the accepted pale wall / dark base is a visual approximation.
import * as THREE from 'three';
import { buildBarrierLayout } from './barrier-layout.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export async function createPlanterWalls(city) {
  const [data, concrete] = await Promise.all(['planter-walls', 'road-barriers'].map(async name => {
    const response = await fetch('./data/' + name + '.json');
    if (!response.ok) throw new Error('Unable to load sourced barrier alignments');
    return response.json();
  }));
  return buildPlanterWalls(data, city, concrete);
}

export function buildPlanterWalls(data, city, concrete = { walls: [] }) {
  const group = new THREE.Group(); group.name = 'sourced-planter-walls';
  const canvas = document.createElement('canvas'); canvas.width = 256; canvas.height = 128;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#c6c5bc'; ctx.fillRect(0, 0, 256, 128);
  let seed = 8137;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < 6000; i++) {
    ctx.fillStyle = `rgba(64,59,45,${random() * .09})`;
    ctx.fillRect(random() * 256, random() * 128, 1, 1);
  }
  const stain = ctx.createLinearGradient(0, 75, 0, 128);
  stain.addColorStop(0, 'rgba(55,52,42,0)'); stain.addColorStop(1, 'rgba(55,52,42,.24)');
  ctx.fillStyle = stain; ctx.fillRect(0, 0, 256, 128);
  ctx.fillStyle = '#96988f'; ctx.fillRect(0, 0, 2, 128);
  const map = new THREE.CanvasTexture(canvas); map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping; map.anisotropy = 2;
  const materials = [new THREE.MeshStandardNodeMaterial({ map, roughness: .9 }),
    new THREE.MeshStandardNodeMaterial({ color: 0x50534e, roughness: .98 })];
  const cells = new Map();
  const layout = buildBarrierLayout(city, [...data.walls, ...concrete.walls]);
  for (const segment of layout.segments) {
    const { a, b, kind } = segment, dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz);
    const x = (a[0] + b[0]) / 2, z = (a[1] + b[1]) / 2, key = `${Math.floor(x / 150)},${Math.floor(z / 150)}`;
    if (!cells.has(key)) cells.set(key, { x, z, parts: [[], []] });
    const cell = cells.get(key), angle = Math.atan2(dx, dz);
    for (let m = 0; m < (kind === 'concrete' ? 1 : 2); m++) {
      const height = kind === 'concrete' ? .81 : m ? .35 : .57;
      const geo = new THREE.BoxGeometry(kind === 'concrete' ? .54 : m ? .25 : .18, height, len);
      const pos = geo.attributes.position, uv = geo.attributes.uv;
      for (let v = 0; v < pos.count; v++) {
        if (kind === 'concrete' && pos.getY(v) > 0) pos.setX(v, pos.getX(v) * .37);
        uv.setXY(v, pos.getZ(v) / 1.5, pos.getY(v) / height + .5);
      }
      geo.computeVertexNormals();
      geo.rotateY(angle).translate(x - cell.x, kind === 'concrete' ? height / 2 : m ? .2 : .66, z - cell.z);
      cell.parts[m].push(geo);
    }
  }
  const blocks = [];
  let geometryMB = 0, triangles = 0;
  for (const [key, cell] of cells) {
    const chunk = new THREE.Group(); chunk.position.set(cell.x, 0, cell.z); chunk.name = `planter-${key}`;
    const pieces = [];
    for (let m = 0; m < 2; m++) {
      if (!cell.parts[m].length) continue;
      const geometry = mergeGeometries(cell.parts[m]); cell.parts[m].forEach(p => p.dispose());
      geometry.computeBoundingSphere();
      for (const attr of Object.values(geometry.attributes)) geometryMB += attr.array.byteLength / 1e6;
      geometryMB += geometry.index.array.byteLength / 1e6; triangles += geometry.index.count / 3;
      chunk.add(new THREE.Mesh(geometry, materials[m])); pieces.push(geometry);
    }
    group.add(chunk);
    const vertices = new Float32Array(pieces.reduce((n, g) => n + g.attributes.position.array.length, 0));
    const indices = new Uint32Array(pieces.reduce((n, g) => n + g.index.count, 0));
    let vo = 0, io = 0, minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const g of pieces) {
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i) + cell.x, z = p.getZ(i) + cell.z;
        vertices.set([x, p.getY(i), z], vo + i * 3);
        minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
      }
      for (let i = 0; i < g.index.count; i++) indices[io + i] = g.index.array[i] + vo / 3;
      vo += p.array.length; io += g.index.count;
    }
    blocks.push({ vertices, indices, parapets: [], minX, maxX, minZ, maxZ });
  }
  group.userData.metrics = { ...layout.metrics, cells: cells.size, meshes: group.children.reduce((n, g) => n + g.children.length, 0),
    triangles, geometryMB, textureMB: 256 * 128 * 4 * 4 / 3 / 1e6, surveyedHeight: false, collision: true };
  return { group, blocks, layout, update(x, z) {
    for (const cell of group.children) cell.visible = Math.hypot(cell.position.x - x, cell.position.z - z) < 500;
  } };
}
