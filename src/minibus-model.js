// Original procedural Hong Kong-style public light bus: no asset, no operator livery, no text.
// Built at real proportions (6.4 x 2.0 x 2.6 m) so instance scale stays ~1 and wheels stay round.
// Returns two merged geometries: `body` (cream stays as is at `tw` = 0; the roof takes instance colour at `tw` = 1
// so red and green minibuses read apart) and `glass` (panes, lamps and blank destination box, lit via `glow`).
// Origin at ground centre, +z forward, +x the kerb (left) side.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const HL = 3.16, HW = .96; // half length and half width of the cream core (bumpers/trim reach 3.20 / 1.00)
const AXLES = [1.9, -1.4]; // 3.3 m wheelbase, single rear axle
const DOOR = [.72, 1.4];   // folding passenger door z range on the left (+x) side behind the front wheel

const hex = (value) => new THREE.Color(value);

// Rounded-corner plan outline extruded upright; rf / rb round the front and back corners (0 = square).
function slab(hw, y0, y1, z0, z1, rf, rb) {
  const points = [], arc = (cx, cz, a0, r) => {
    if (r <= 0) { points.push(new THREE.Vector2(cx, -cz)); return; }
    for (let i = 0; i <= 3; i++) {
      const a = a0 + i * Math.PI / 6;
      points.push(new THREE.Vector2(cx + Math.cos(a) * r, -(cz + Math.sin(a) * r)));
    }
  };
  // Counter-clockwise seen from above, front (+z) first on the right side.
  arc(hw - rf, z1 - rf, 0, rf);
  arc(-hw + rf, z1 - rf, Math.PI / 2, rf);
  arc(-hw + rb, z0 + rb, Math.PI, rb);
  arc(hw - rb, z0 + rb, Math.PI * 1.5, rb);
  const g = new THREE.ExtrudeGeometry(new THREE.Shape(points), { depth: y1 - y0, bevelEnabled: false, curveSegments: 1 });
  g.rotateX(-Math.PI / 2).translate(0, y0, 0);
  return g;
}

// Side profile in (z, y) extruded evenly across [-hw, +hw]; u = -z keeps the rotated winding outward.
function profile(hw, zyPoints) {
  const shape = new THREE.Shape(zyPoints.map(([z, y]) => new THREE.Vector2(-z, y)));
  return new THREE.ExtrudeGeometry(shape, { depth: hw * 2, bevelEnabled: false })
    .translate(0, 0, -hw)
    .rotateY(Math.PI / 2);
}

const box = (x0, x1, y0, y1, z0, z1) =>
  new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0).translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
// A box hugging one side: inner and outer distance from the centre line, mirrored for sign = -1.
const side = (sign, inner, outer, y0, y1, z0, z1) =>
  sign > 0 ? box(inner, outer, y0, y1, z0, z1) : box(-outer, -inner, y0, y1, z0, z1);

export function buildMinibusGeometry() {
  const bodyParts = [], glassParts = [];
  // tw: 1 takes the instance paint multiplied by `colour`; 0 keeps `colour` as is. glow: emissive colour at night.
  const add = (list, geometry, colour, tw = 0, glow = [0, 0, 0]) => {
    const g = geometry.index ? geometry.toNonIndexed() : geometry;
    g.deleteAttribute('uv');
    const n = g.attributes.position.count, vc = new Float32Array(n * 3), t = new Float32Array(n), e = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      vc[i * 3] = colour.r; vc[i * 3 + 1] = colour.g; vc[i * 3 + 2] = colour.b; t[i] = tw;
      e[i * 3] = glow[0]; e[i * 3 + 1] = glow[1]; e[i * 3 + 2] = glow[2];
    }
    g.setAttribute('vc', new THREE.BufferAttribute(vc, 3));
    g.setAttribute('tw', new THREE.BufferAttribute(t, 1));
    g.setAttribute('glow', new THREE.BufferAttribute(e, 3));
    list.push(g);
  };
  const white = hex('#ffffff'), cream = hex('#f2ebd9'), roofCap = hex('#d4d6d8');
  const dark = hex('#2c2f34'), skirt = hex('#1c1e22'), tyre = hex('#101011'), hub = hex('#6e7276'), grille = hex('#222428');
  const pane = hex('#263642'), amber = hex('#e0a020'), lampFront = hex('#fff0d0'), lampRear = hex('#a01008');
  const lit = [.09, .055, .025];

  // Lower skirt and cream waist, split around the front and single rear wheel arches.
  const RF = .2, RB = .2;
  const gaps = [[AXLES[0] - .46, AXLES[0] + .46], [AXLES[1] - .46, AXLES[1] + .46]];
  const spans = [[gaps[0][1], HL, RF, 0], [gaps[1][1], gaps[0][0], 0, 0], [-HL, gaps[1][0], 0, RB]];
  for (const [z0, z1, rf, rb] of spans) {
    add(bodyParts, slab(HW, .44, .82, z0, z1, rf, rb), cream);
    add(bodyParts, slab(HW + .012, .26, .44, z0, z1, rf, rb), skirt);
  }
  for (const [a, b] of gaps) add(bodyParts, box(-.76, .76, .26, .82, a, b), skirt); // arch well inside the tyre
  add(bodyParts, box(-.82, .82, .22, .36, -HL + .25, HL - .25), skirt);            // underframe
  add(bodyParts, box(-.97, .97, .28, .46, HL - .12, 3.2), skirt);                 // front bumper
  add(bodyParts, box(-.97, .97, .28, .44, -3.2, -HL + .12), skirt);               // rear bumper

  // Continuous waist above the arches, sloping bonnet and raked cabin front, and rounded rear cabin body.
  add(bodyParts, slab(HW, .82, .94, -HL, HL, RF, RB), cream);
  add(bodyParts, profile(HW - .02, [
    [2.24, .94], [2.98, .94], [2.66, 1.14], [2.32, 2.06], [2.24, 2.06],
  ]), cream);
  add(bodyParts, slab(HW, .94, 2.06, -HL, 2.32, 0, RB), cream);

  // Painted roof (tw = 1): stepped rounded slabs give the curved dome that distinguishes red vs green minibuses.
  add(bodyParts, slab(HW - .01, 2.04, 2.26, -HL + .02, 2.34, .30, .22), white, 1);
  add(bodyParts, slab(HW - .06, 2.26, 2.44, -HL + .10, 2.24, .32, .24), white, 1);
  add(bodyParts, slab(HW - .16, 2.44, 2.54, -HL + .24, 2.08, .30, .24), white, 1);
  add(bodyParts, slab(.46, 2.54, 2.6, -1.25, .55, .14, .14), roofCap); // low roof vent / air-con pod

  // Side windows: 5 even panes on the offside (-x); front pane, folding door and 4 panes on the kerb side (+x).
  const rightWindows = [[-2.86, -1.92], [-1.82, -.88], [-.78, .16], [.26, 1.2], [1.3, 2.24]];
  for (const [z0, z1] of rightWindows) add(glassParts, side(-1, HW - .01, HW + .014, 1.18, 1.96, z0, z1), pane, 0, lit);
  const leftWindows = [[-2.86, -2.08], [-1.98, -1.2], [-1.1, -.32], [-.22, .56], [1.52, 2.24]];
  for (const [z0, z1] of leftWindows) add(glassParts, side(1, HW - .01, HW + .014, 1.18, 1.96, z0, z1), pane, 0, lit);

  // Folding passenger door on the left (+x) kerb side behind the front wheel arch.
  const [da, db] = DOOR, dm = (da + db) / 2;
  add(bodyParts, side(1, HW - .02, HW + .03, .34, 2.02, da, db), dark);
  add(glassParts, side(1, HW + .022, HW + .038, .9, 1.92, da + .06, dm - .03), pane, 0, lit);
  add(glassParts, side(1, HW + .022, HW + .038, .9, 1.92, dm + .03, db - .06), pane, 0, lit);
  add(bodyParts, side(1, HW + .024, HW + .044, .36, 2.0, dm - .015, dm + .015), dark);

  // Front: large raked windscreen following (2.66, 1.14) -> (2.32, 2.06), blank lit roof destination box, grille and lamps.
  const rake = Math.atan2(.34, .92);
  add(glassParts, box(-.84, .84, -.4, .4, -.02, .025).rotateX(-rake).translate(0, 1.607, 2.509), pane, 0, lit);
  add(bodyParts, box(-.56, .56, 2.06, 2.34, 2.26, 2.39), grille);
  add(glassParts, box(-.5, .5, 2.11, 2.29, 2.38, 2.41), amber, 0, [1.2, .62, .1]);
  add(bodyParts, box(-.52, .52, .56, .78, HL - .04, HL + .03), grille);
  for (const s of [-1, 1]) {
    add(glassParts, box(s * .72 - .14, s * .72 + .14, .6, .76, HL - .08, HL + .03), lampFront, 0, [1.5, 1.3, .9]);
  }

  // Rear: plain window and compact vertical tail lamps.
  const zr = -HL - .01;
  add(glassParts, box(-.68, .68, 1.24, 1.94, zr - .02, zr + .02), pane, 0, lit);
  for (const s of [-1, 1]) {
    add(glassParts, box(s * .78 - .07, s * .78 + .07, .64, 1.04, zr - .025, zr + .02), lampRear, 0, [1.1, .06, .03]);
  }

  // Wheels: single front and rear axles tucked inside the arches.
  for (const s of [-1, 1]) for (const z of AXLES) {
    const x = s * .85;
    add(bodyParts, new THREE.CylinderGeometry(.38, .38, .22, 12).rotateZ(Math.PI / 2).translate(x, .38, z), tyre);
    add(bodyParts, new THREE.CylinderGeometry(.2, .2, .24, 12).rotateZ(Math.PI / 2).translate(x, .38, z), hub);
  }

  const body = mergeGeometries(bodyParts), glass = mergeGeometries(glassParts);
  body.computeBoundingBox(); glass.computeBoundingBox();
  const bounds = body.boundingBox.clone().union(glass.boundingBox);
  const triangles = (body.attributes.position.count + glass.attributes.position.count) / 3;
  return { body, glass, length: bounds.max.z - bounds.min.z, width: bounds.max.x - bounds.min.x, height: bounds.max.y, triangles };
}
