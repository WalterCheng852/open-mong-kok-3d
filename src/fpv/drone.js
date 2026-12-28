// The drone a visitor flies. "Fly" holds height and levels itself; "Acro" is the real thing: rates, thrust along the
// body and gravity. Sticks follow Mode 2 (left: throttle and yaw, right: pitch and roll), so a radio in USB joystick
// mode, a gamepad, touch sticks and the keyboard all feed the same four values.
import * as THREE from 'three';

const TILT = 24 * Math.PI / 180; // the camera sits tipped up in the frame, as on every FPV quad
const RATE = { yaw: 2.6, pitch: 5, roll: 6 }, BODY = 1.7;
const shape = v => Math.abs(v) < .04 ? 0 : v * (.45 + .55 * v * v);

export function createDrone(voxels) {
  const position = new THREE.Vector3(), velocity = new THREE.Vector3(), body = new THREE.Quaternion();
  const stick = { throttle: 0, yaw: 0, pitch: 0, roll: 0 }, held = new Set(), touch = { throttle: 0, yaw: 0, pitch: 0, roll: 0 };
  const v = new THREE.Vector3(), away = new THREE.Vector3(), turn = new THREE.Quaternion(), euler = new THREE.Euler(0, 0, 0, 'YXZ');
  const mount = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), TILT);
  let yaw = 0, lean = 0, nose = 0, acro = false, hit = 0;
  addEventListener('keydown', e => { if (!e.metaKey && !e.ctrlKey) { held.add(e.code); if (/^(Arrow|Space)/.test(e.code)) e.preventDefault(); } });
  addEventListener('keyup', e => held.delete(e.code));
  addEventListener('blur', () => held.clear());
  const axis = (plus, minus) => (plus.some(k => held.has(k)) ? 1 : 0) - (minus.some(k => held.has(k)) ? 1 : 0);

  function read(dt) {
    const pad = [...(navigator.getGamepads?.() || [])].find(Boolean);
    const want = acro
      ? { throttle: axis(['KeyW'], ['KeyS']), yaw: axis(['KeyD'], ['KeyA']), pitch: axis(['ArrowUp'], ['ArrowDown']), roll: axis(['ArrowRight'], ['ArrowLeft']) }
      : { throttle: axis(['Space', 'KeyE'], ['ShiftLeft', 'ShiftRight', 'KeyQ']), yaw: axis(['KeyD', 'ArrowRight'], ['KeyA', 'ArrowLeft']), pitch: axis(['KeyW', 'ArrowUp'], ['KeyS', 'ArrowDown']), roll: 0 };
    for (const name of Object.keys(stick)) {
      let to = want[name] || touch[name];
      if (!to && pad) to = shape(({ throttle: -pad.axes[1], yaw: pad.axes[0], pitch: -pad.axes[3], roll: pad.axes[2] })[name] || 0);
      stick[name] += (to - stick[name]) * (1 - Math.exp(-dt * 9)); // a key is all or nothing; a thumb is not
    }
    return Object.values(want).some(Boolean) || Object.values(touch).some(Boolean) || (pad?.axes.some(a => Math.abs(a) > .3) ?? false);
  }

  function step(dt) {
    if (acro) {
      turn.setFromEuler(euler.set(-stick.pitch * RATE.pitch * dt, -stick.yaw * RATE.yaw * dt, -stick.roll * RATE.roll * dt));
      body.multiply(turn).normalize();
      const thrust = 9.81 * (stick.throttle >= 0 ? 1 + stick.throttle * 2.6 : 1 + stick.throttle);
      velocity.addScaledVector(v.set(0, 1, 0).applyQuaternion(body), thrust * dt);
      velocity.y -= 9.81 * dt;
      velocity.multiplyScalar(Math.exp(-dt * .28));
    } else {
      yaw -= stick.yaw * 1.7 * dt;
      const ahead = stick.pitch * (stick.pitch > 0 ? 27 : 12), across = stick.roll * 14, ease = 1 - Math.exp(-dt * 1.7);
      velocity.x += (-Math.sin(yaw) * ahead + Math.cos(yaw) * across - velocity.x) * ease;
      velocity.z += (-Math.cos(yaw) * ahead - Math.sin(yaw) * across - velocity.z) * ease;
      velocity.y += (stick.throttle * 13 - velocity.y) * (1 - Math.exp(-dt * 3));
      const speed = Math.hypot(velocity.x, velocity.z);
      lean += (-stick.yaw * Math.min(1, speed / 22) * .55 - stick.roll * .4 - lean) * (1 - Math.exp(-dt * 4));
      nose += (-stick.pitch * .16 + velocity.y * .012 - nose) * (1 - Math.exp(-dt * 4));
      body.setFromEuler(euler.set(nose, yaw, lean));
    }
    // Short steps so a wall one metre thick cannot be jumped at full speed.
    const parts = Math.max(1, Math.ceil(velocity.length() * dt / .5));
    hit = Math.max(0, hit - dt);
    for (let i = 0; i < parts; i++) {
      position.addScaledVector(velocity, dt / parts);
      if (position.y < .7) { position.y = .7; if (velocity.y < 0) velocity.y *= -.2; }
      const near = voxels.clearance(position, BODY, away);
      if (near < BODY && away.lengthSq()) {
        away.normalize(); position.addScaledVector(away, BODY - near);
        const into = velocity.dot(away);
        if (into < 0) { velocity.addScaledVector(away, -1.25 * into).multiplyScalar(.9); if (into < -5) hit = .25; }
      }
    }
  }
  return {
    position, velocity, touch, read, step, get hit() { return hit; },
    get acro() { return acro; },
    set acro(on) {
      if (on === acro) return;
      euler.setFromQuaternion(body); yaw = euler.y; lean = nose = 0; acro = on;
      if (!on) body.setFromEuler(euler.set(0, yaw, 0));
    },
    // Take over from wherever the guided flight is, at its speed.
    takeOver(camera, speed) {
      position.copy(camera.position); camera.getWorldDirection(v); velocity.copy(v).multiplyScalar(speed);
      yaw = Math.atan2(-v.x, -v.z); lean = nose = 0; body.setFromEuler(euler.set(0, yaw, 0));
    },
    view(camera) { camera.position.copy(position); camera.quaternion.copy(body); if (acro) camera.quaternion.multiply(mount); },
  };
}
