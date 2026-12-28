// Original procedural Hong Kong-style tri-axle double-decker for the traffic: no asset, no operator livery, no text.
// Built at the traffic size (traffic.js: 10.3 x 2.45 x 4.1 m) so the instance scale stays ~1 and wheels stay round.
// Returns two merged geometries: `body` (painted by instance colour where `tw` = 1) and `glass` (dark panes, lamps and
// the blank destination box, lit at night through `glow`). Origin at ground centre, +z forward, +x the kerb (left) side.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const HL = 5.15, HW = 1.19; // half length, half width of the painted core
const AXLES = [3.1, -2.3, -3.5];
const ENTRANCE = [1.0, 2.0], EXIT = [-1.05, .05]; // door z ranges on the left (+x) side only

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

const box = (x0, x1, y0, y1, z0, z1) =>
  new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0).translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
// A box hugging one side: inner and outer distance from the centre line, mirrored for sign = -1.
const side = (sign, inner, outer, y0, y1, z0, z1) =>
  sign > 0 ? box(inner, outer, y0, y1, z0, z1) : box(-outer, -inner, y0, y1, z0, z1);

export function buildBusGeometry() {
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
  const white = hex('#ffffff'), band = hex('#aeb1b5'), roof = hex('#c4c7cb');
  const dark = hex('#3a3d42'), skirt = hex('#141416'), tyre = hex('#101011'), hub = hex('#6e7276'), grille = hex('#26282b');
  const pane = hex('#2a3a46'), amber = hex('#e0a020'), lampFront = hex('#fff0d0'), lampRear = hex('#a01008');
  const lit = [.40, .35, .27], rib = hex('#5c666e'); // saloon lights are on at night

  // Painted core: lower skirt panel with a gap for each wheel arch, then the upper body set back slightly at the front.
  const RF = .62; // large front corner radius for the modern rounded nose
  const gaps = [[AXLES[0] - .62, AXLES[0] + .62], [AXLES[2] - .62, AXLES[1] + .62]];
  const spans = [[gaps[0][1], HL, RF, 0], [gaps[1][1], gaps[0][0], 0, 0], [-HL, gaps[1][0], 0, .45]];
  for (const [z0, z1, rf, rb] of spans) {
    add(bodyParts, slab(HW, .55, 1.05, z0, z1, rf, rb), band);        // silver lower band (untinted)
    add(bodyParts, slab(HW + .012, .3, .55, z0, z1, rf, rb), skirt);        // charcoal skirt
  }
  for (const [a, b] of gaps) add(bodyParts, box(-.95, .95, .3, 1.05, a, b), skirt); // arch interior seen past the tyre
  add(bodyParts, box(-1, 1, .25, .4, -HL + .4, HL - .4), skirt);                   // underframe
  add(bodyParts, slab(HW, 1.05, 2.25, -HL, HL, RF, .45), white, 1);
  add(bodyParts, slab(HW, 2.25, 3.9, -HL, HL - .12, RF, .45), white, 1);            // upper front set back: reads as raked
  add(bodyParts, slab(1.12, 3.9, 4.02, -HL + .12, HL - .3, .6, .5), roof);       // one chamfer row rounds the roof edge
  add(bodyParts, slab(.7, 4.02, 4.1, -2.9, 1.4, .25, .25), roof);                // air-conditioning pod

  // Thin silver belt between decks (untinted), above the lower glazing and below the upper.
  for (const s of [-1, 1]) add(bodyParts, side(s, HW - .02, HW + .02, 2.07, 2.33, -4.8, 4.8), white, 1);
  // Flush side glazing: one continuous dark band per deck on both sides, no visible pillars.
  const doors = [ENTRANCE, EXIT];
  for (const s of [-1, 1]) {
    add(glassParts, side(s, HW - .01, HW + .015, 1.1, 2.05, -4.6, 4.6), pane, 0, lit);
    add(glassParts, side(s, HW - .01, HW + .015, 2.35, 3.6, -4.6, 4.6), pane, 0, lit);
  }
  // Window pillars, evenly spaced as on the real ones, a little lighter than the glass.
  for (const s of [-1, 1]) for (let z = -3.25; z < 4.5; z += 1.36) {
    add(bodyParts, side(s, HW, HW + .022, 2.35, 3.6, z - .035, z + .035), rib);
    add(bodyParts, side(s, HW, HW + .022, 1.1, 2.05, z - .035, z + .035), rib);
  }
  // Doors on the left kerb side: dark frame, glass panel, centre seam. The right side stays plain glass.
  for (const [a, b] of doors) {
    add(bodyParts, side(1, HW - .02, HW + .04, .35, 2.07, a, b), dark);
    add(glassParts, side(1, HW + .03, HW + .048, .6, 2.0, a + .07, b - .07), pane, 0, lit);
    add(bodyParts, side(1, HW + .03, HW + .055, .45, 2.0, (a + b) / 2 - .015, (a + b) / 2 + .015), dark);
  }

  // Front: deep driver windscreen, wide blank amber destination band, big upper window; slim lamps low at the corners.
  const zf = HL + .012, zu = HL - .12 + .012, fw = HW - RF - .03;
  add(glassParts, box(-fw, fw, .9, 2.1, zf - .02, zf + .015), pane, 0, lit);
  add(glassParts, box(-fw, fw, 2.37, 3.65, zu - .02, zu + .015), pane, 0, lit);
  add(glassParts, box(-fw, fw, 2.12, 2.3, zf - .02, zf + .02), amber, 0, [1.2, .62, .1]);
  for (const s of [-1, 1]) {
    add(glassParts, box(s * .86 - .17, s * .86 + .17, .72, .84, HL - .25, HL - .05), lampFront, 0, [1.5, 1.3, .9]);
  }

  // Rear: plain, low battery panel, upper window, vertical tail lamp strips.
  const zr = -HL - .012;
  add(bodyParts, box(-.7, .7, .5, 1.12, zr - .02, zr + .02), grille);
  add(glassParts, box(-.7, .7, 2.37, 3.6, zr - .015, zr + .02), pane, 0, lit);
  add(glassParts, box(-.5, .5, 2.1, 2.3, zr - .02, zr + .025), amber, 0, [1.2, .62, .1]); // blank route box
  add(bodyParts, box(-.26, .26, .62, .74, zr - .04, zr), hex('#d8b62a'));             // yellow rear plate, no number
  add(bodyParts, box(-.26, .26, .40, .52, HL, HL + .035), hex('#dcdcd4'));
  add(bodyParts, box(-1, 1, 1.14, 1.18, zr - .02, zr + .02), rib);
  for (const s of [-1, 1]) {
    add(glassParts, box(s * .98 - .09, s * .98 + .09, .62, .98, -HL + .02, -HL + .2), lampRear, 0, [1.3, .07, .03]);
    add(glassParts, box(s * .72 - .05, s * .72 + .05, 1.2, 2.1, zr - .02, zr + .02), lampRear, 0, [1.1, .06, .03]);
  }

  // Wheels: dark tyre, lighter hub, tucked inside the arches (outer face just inside the body line).
  for (const s of [-1, 1]) for (const z of AXLES) {
    const x = s * 1.03;
    add(bodyParts, new THREE.CylinderGeometry(.5, .5, .3, 12).rotateZ(Math.PI / 2).translate(x, .5, z), tyre);
    add(bodyParts, new THREE.CylinderGeometry(.27, .27, .32, 12).rotateZ(Math.PI / 2).translate(x, .5, z), hub);
  }

  const body = mergeGeometries(bodyParts), glass = mergeGeometries(glassParts);
  body.computeBoundingBox(); glass.computeBoundingBox();
  const bounds = body.boundingBox.clone().union(glass.boundingBox);
  const triangles = (body.attributes.position.count + glass.attributes.position.count) / 3;
  return { body, glass, length: bounds.max.z - bounds.min.z, width: bounds.max.x - bounds.min.x, height: bounds.max.y, triangles };
}
