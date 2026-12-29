// Vehicles and people on the map. Everything here is made up: the map has no record of real traffic or real people.
// Delete the one call to it in fpv/city.js for the bare map.
import * as THREE from 'three';
import { createTraffic } from './traffic.js';
import { createFleet } from './vehicles.js';
import { parkingPositions } from './parking.js';
import { loadPeople } from './people.js';
import { createFootways, createStrollers } from './street-crowd.js';
import { createCrossers } from './crossers.js';

const DETAIL = 60, DISTANT = 170, PEOPLE_NEAR = 26, PARKED_STEP = 12, ROOM = .72; // metres

export async function createStreetLife(data, signals, { reflections = null, stripes, busy = 1 } = {}) {
  const mobile = globalThis.matchMedia?.('(any-pointer: coarse)').matches, group = new THREE.Group();
  data.crossingStripes = stripes; // where nobody may park
  const traffic = createTraffic(data, signals, { density: busy });
  const parking = parkingPositions(data, traffic.lanes, signals);
  const PARKED = mobile ? 120 : 420, PEOPLE = mobile ? 90 : 340;
  const [fleet, parked, people] = await Promise.all([createFleet(mobile ? 160 : 900, reflections), createFleet(PARKED, reflections, false), loadPeople()]);
  const { inFoot, inRoad } = data.pavement, strollers = createStrollers(createFootways(data.roads, { inFoot, inRoad }), () => 1), crowd = people.createCrowd(PEOPLE);
  const crossers = createCrossers(signals, stripes, inFoot);
  group.add(fleet.group, parked.group, crowd.group);

  const view = new THREE.Frustum(), matrix = new THREE.Matrix4(), ball = new THREE.Sphere(new THREE.Vector3()), spot = { x: 0, z: 0, heading: 0, moving: true };
  const eye = new THREE.Vector3(), around = [], walkers = []; let clock = 600, px = Infinity, py = 0, pz = Infinity, first = true;
  // Not Math.hypot, and comparisons rather than a difference: both of those allocate, thousands of times a frame.
  const dist = (x, y, z) => Math.sqrt(x * x + y * y + z * z), byAway = (a, b) => a.away < b.away ? -1 : a.away > b.away ? 1 : 0;
  const sees = (x, y, z, r) => { ball.center.set(x, y, z); ball.radius = r; return view.intersectsSphere(ball); };
  const seen = (x, z) => dist(x - eye.x, 0, z - eye.z) < 500 + eye.y * 3 && sees(x, 1, z, 8);

  function update(dt, camera) {
    clock += dt;
    camera.updateMatrixWorld(); eye.copy(camera.position);
    view.setFromProjectionMatrix(matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    traffic.update(dt, seen, eye);
    // From above the streets are in view for a long way; between the buildings the next bend hides them.
    const reach = Math.min(1500, 520 + eye.y * 6);
    fleet.begin(); around.length = 0;
    for (const v of traffic.vehicles) {
      v.away = dist(v.x - eye.x, v.y - eye.y, v.z - eye.z);
      if (v.away < reach && sees(v.x, 1.5, v.z, v.away < 70 ? 24 : 10)) around.push(v); // the wide margin keeps shadows and headlamps from just outside the picture
    }
    around.sort(byAway);
    // Each step holds on a little on the way back, so a vehicle at a boundary does not flicker between two shapes.
    for (const v of around) { v.lod = v.away > (v.lod === 2 ? DISTANT - 12 : DISTANT) ? 2 : v.away > (v.lod ? DETAIL - 8 : DETAIL) ? 1 : 0; fleet.draw(v, v.lod); }
    fleet.end();
    if (Math.hypot(eye.x - px, eye.z - pz) > PARKED_STEP || Math.abs(eye.y - py) > PARKED_STEP) {
      px = eye.x; py = eye.y; pz = eye.z;
      for (const p of parking) p.away = Math.hypot(p.x - px, p.z - pz);
      const near = parking.filter(p => p.away < 700).sort((a, b) => a.away - b.away);
      // The stand-in goes by the distance from the eye, height and all: from high up even the street below is far off.
      parked.begin(); for (const p of near) { p.y = 0; parked.draw(p, dist(p.away, eye.y, 0) > DISTANT ? 2 : p.away > 34 ? 1 : 0); } parked.end();
    }
    crowd.begin();
    if (eye.y < 95) {
      let n = 0, count = 0;
      crossers.each(eye.x, eye.z, 140, signals.time, (look, x, z, heading, moving, y) => {
        if (n < PEOPLE && sees(x, 1, z, 4)) { crowd.draw(look, x, z, heading, moving, clock, y, 1, Math.hypot(x - eye.x, z - eye.z) > PEOPLE_NEAR); n++; }
      });
      for (const person of strollers.nearest(eye.x, eye.z, clock, 150, busy)) {
        if (n >= PEOPLE) break;
        const { x, z, heading, moving } = strollers.place(person, clock, spot);
        if (!sees(x, 1, z, person.away < 45 ? 8 : 1.5)) continue;
        const p = walkers[count] ||= {}; count++; n++;
        p.x = x; p.z = z; p.sx = p.sz = 0; p.heading = heading; p.moving = moving; p.person = person;
      }
      // People step aside for each other. Each pair gives way a little on both sides, across the way they walk.
      for (let i = 0; i < count && walkers[i].person.away < 70; i++) for (let j = i + 1; j < count && walkers[j].person.away < 72; j++) {
        const a = walkers[i], b = walkers[j], x = b.x - a.x, z = b.z - a.z, d = Math.hypot(x, z);
        if (d >= ROOM) continue;
        const cx = Math.cos(a.heading), cz = -Math.sin(a.heading), side = x * cx + z * cz, give = (ROOM - d) * .55 * Math.max(-1, Math.min(1, side / .12 || .01));
        a.sx -= cx * give; a.sz -= cz * give; b.sx += cx * give; b.sz += cz * give;
      }
      for (let i = 0; i < count; i++) {
        const p = walkers[i], s = Math.min(1, .8 / (Math.hypot(p.sx, p.sz) || 1)), x = p.x + p.sx * s, z = p.z + p.sz * s, free = inFoot(x, z);
        crowd.draw(p.person.look, free ? x : p.x, free ? z : p.z, p.heading, p.moving, clock, .12, 1, p.person.away > PEOPLE_NEAR);
      }
    }
    crowd.end();
    if (first) { // behind the loading screen: have every shader ready before anybody comes round a corner
      first = false; px = Infinity;
      for (const set of [fleet, parked]) { set.begin(); set.warm(eye); set.end(); }
      crowd.warm();
    }
  }
  // How far something flying at `p` has to rise to pass over the traffic under it. It begins well ahead, so a drone
  // lifts over a double-decker in one easy movement.
  function lift(p, ahead = 38) {
    let most = 0;
    for (const v of traffic.vehicles) {
      const x = v.x - p.x, z = v.z - p.z, need = v.y + v.height + 1.1 - p.y;
      if (need <= most || Math.abs(x) > ahead + 8 || Math.abs(z) > ahead + 8) continue;
      const along = Math.max(0, Math.abs(x * v.dx + z * v.dz) - v.length / 2) / ahead, across = Math.max(0, Math.abs(x * v.dz - z * v.dx) - v.width / 2 - .6) / 3.4;
      const k = Math.max(0, 1 - Math.hypot(along, across));
      most = Math.max(most, need * k * k * (3 - 2 * k));
    }
    return most;
  }
  return { group, traffic, lift, parking, strollers, crossers, update, fleet };
}
