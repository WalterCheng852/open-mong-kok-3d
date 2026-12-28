// The guided flight: way points in map metres, flown as one smooth line at the speeds given.
// x = east, y = height, z = south. The last number is metres per second.
import * as THREE from 'three';

export const TOUR = [
  [-150, 262, -760, 22], [-122, 226, -655, 30], [-90, 158, -545, 42], [-56, 74, -430, 48], [-31, 20, -330, 40],
  [-9.5, 5, -250, 34], [6.5, 3.6, -172, 31], [25.5, 3.4, -92, 31], [42.5, 3.8, 10, 31], [59, 4.6, 100, 25],
  [70, 5.6, 155, 16], [84, 6, 176, 11.5], [104, 5.8, 176.5, 11.5], [124, 5.2, 173, 11], [133, 4.8, 160, 11.5], [129, 4.4, 137, 17],
  [119.5, 4, 93, 25], [110, 3.6, 50, 28], [98, 3.6, -14, 30], [87, 3.8, -76, 30], [72, 4.2, -150, 30], [57, 7, -228, 30],
  [44, 22, -298, 29], [30, 56, -364, 28], [0, 96, -436, 27], [-52, 128, -486, 25],
  [-108, 146, -480, 22], [-120, 152, -428, 18], [-106, 154, -376, 14], [-92, 155, -324, 10],
];
const AHEAD = .7, G = 9.81, UP = .16; // UP: the camera never looks higher than this, or a climb shows nothing but sky
export const CORNER = 13; // the way point where the line leaves Dundas Street for Sai Yeung Choi Street South

export function createTour(points = TOUR) {
  const curve = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(p[0], p[1], p[2])), false, 'centripetal');
  const N = 4000, at = [], time = new Float32Array(N + 1), speedAt = new Float32Array(N + 1);
  for (let i = 0; i <= N; i++) at.push(curve.getPoint(i / N));
  const soft = v => (v + Math.sqrt(v * v + .01)) / 2; // never below zero, without a corner
  const smooth = k => k * k * (3 - 2 * k);
  for (let i = 0; i <= N; i++) {
    const f = i / N * (points.length - 1), j = Math.min(points.length - 2, Math.floor(f));
    speedAt[i] = points[j][3] + (points[j + 1][3] - points[j][3]) * smooth(f - j);
    if (i) time[i] = time[i - 1] + at[i].distanceTo(at[i - 1]) / ((speedAt[i] + speedAt[i - 1]) / 2);
  }
  const duration = time[N];
  function position(t, out) {
    // Beyond either end the line runs on straight, so the view never snaps there.
    if (t <= 0 || t >= duration) {
      const [p, q, d] = t <= 0 ? [at[0], at[1], t] : [at[N], at[N - 1], t - duration];
      const v = (t <= 0 ? speedAt[0] : -speedAt[N]) / p.distanceTo(q);
      return out.set(p.x + (q.x - p.x) * v * d, p.y + (q.y - p.y) * v * d, p.z + (q.z - p.z) * v * d);
    }
    let lo = 0, hi = N;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (time[mid] <= t) lo = mid; else hi = mid; }
    return out.lerpVectors(at[lo], at[hi], (t - time[lo]) / (time[hi] - time[lo]));
  }
  const p = new THREE.Vector3(), q = new THREE.Vector3(), r = new THREE.Vector3(), sum = new THREE.Vector3(), side = new THREE.Vector3();
  const euler = new THREE.Euler(0, 0, 0, 'YXZ');
  function pose(t, camera) {
    position(t, p);
    // Heading looks ahead over a short window rather than at one point, so it eases into every bend.
    sum.set(0, 0, 0);
    for (let i = 1; i <= 8; i++) sum.add(position(t + AHEAD * i / 5, q)).sub(p);
    const yaw = Math.atan2(-sum.x, -sum.z), rise = Math.atan2(sum.y, Math.hypot(sum.x, sum.z));
    // High up it leans over the edge to keep the streets in view.
    const top = UP - smooth(Math.min(1, Math.max(0, (p.y - 18) / 90))) * .64, pitch = top - soft(top - rise);
    // Lean into the turn by the sideways pull, like a real quad: measured over almost a second to stay calm.
    const h = .6;
    position(t - h, q); position(t + h, r);
    r.add(q).addScaledVector(p, -2).divideScalar(h * h);
    side.set(Math.cos(yaw), 0, -Math.sin(yaw));
    camera.position.copy(p);
    // A picture that stays crooked for long reads as a mistake, so the lean is capped, more so high up.
    const most = .47 - .23 * smooth(Math.min(1, Math.max(0, (p.y - 18) / 60)));
    camera.quaternion.setFromEuler(euler.set(pitch, yaw, -Math.tanh(Math.atan(r.dot(side) / G) * .8 / most) * most));
    position(t + .05, q); position(t - .05, r);
    return q.distanceTo(r) / .1;
  }
  return { duration, position, pose, timeAt: i => time[Math.round(i / (points.length - 1) * N)] };
}
