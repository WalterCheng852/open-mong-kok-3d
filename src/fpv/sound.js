// Everything heard is made here with Web Audio, no files: four motors, the wind past the drone and the city below.
// createGraph is kept apart from the page so that an OfflineAudioContext can render and measure the very same sound.
const SAVED = 'omk-sound';
const HARMONICS = [.45, .2, 1, .1, .08, .35, .04, .04, .12]; // of the shaft turning; the third is the three blades passing
const DETUNE = [1, 1.013, .989, 1.006];
const clamp = v => Math.max(0, Math.min(1, v));

export function createGraph(ctx) {
  const node = (type, to, options) => {
    const n = ctx['create' + type]();
    for (const key in options) if (n[key] instanceof AudioParam) n[key].value = options[key]; else n[key] = options[key];
    if (to) n.connect(to);
    return n;
  };
  // A limiter last: nothing that follows from the flying may ever clip.
  const level = node('Gain', ctx.destination, { gain: .6 }); // about -20 dB on average in ordinary flying
  const limiter = node('DynamicsCompressor', level, { threshold: -10, knee: 6, ratio: 12, attack: .004, release: .25 });
  const master = node('Gain', limiter, { gain: 0 });

  // White noise repeats without a seam, so one short buffer feeds wind, city and motor hiss.
  const noise = ctx.createBuffer(1, ctx.sampleRate * 3, ctx.sampleRate), data = noise.getChannelData(0);
  for (let i = 0, seed = 1; i < data.length; i++) { seed = (seed * 16807) % 2147483647; data[i] = seed / 1073741823.5 - 1; }
  const hiss = (to, from) => { const s = node('BufferSource', to, { buffer: noise, loop: true }); s.start(0, from); };
  // A slow swing added to a parameter, so that nothing holds perfectly still.
  const sway = (param, rate, depth) => node('Oscillator', node('Gain', param, { gain: depth }), { frequency: rate }).start();

  const motors = node('Gain', master, { gain: 0 });
  const soften = node('BiquadFilter', motors, { type: 'lowpass', frequency: 1500, Q: .4 });
  const wave = ctx.createPeriodicWave(new Float32Array(HARMONICS.length + 1), new Float32Array([0, ...HARMONICS]));
  const rotors = DETUNE.map((_, i) => {
    const o = node('Oscillator', node('Gain', soften, { gain: .13 }), { frequency: 160 });
    o.setPeriodicWave(wave); o.start();
    sway(o.detune, .43 + i * .29, 9);
    return o;
  });
  const wash = node('BiquadFilter', node('Gain', soften, { gain: .16 }), { type: 'bandpass', frequency: 1000, Q: .9 });
  hiss(wash, 0);

  const wind = node('Gain', master, { gain: 0 });
  const windTop = node('BiquadFilter', wind, { type: 'lowpass', frequency: 300, Q: .3 });
  const windBottom = node('BiquadFilter', windTop, { type: 'highpass', frequency: 90, Q: .3 });
  hiss(windBottom, 1);
  sway(wind.gain, .31, .012);

  const city = node('Gain', master, { gain: 0 });
  const rumble = node('BiquadFilter', city, { type: 'lowpass', frequency: 260, Q: .5 });
  const traffic = node('Gain', city, { gain: .22 });
  const passing = node('BiquadFilter', traffic, { type: 'bandpass', frequency: 750, Q: .7 });
  hiss(rumble, 2); hiss(passing, .5);
  sway(traffic.gain, .11, .1); sway(traffic.gain, .073, .07);

  const to = (param, value, time, lag = .12) => param.setTargetAtTime(value, time, lag);
  return {
    master,
    // effort 0..1 is how hard the motors work, turn 0..1 how fast the view swings, speed in m/s, height in m.
    set(time, effort, turn, speed, height, night, tour) {
      const shaft = 130 + 170 * effort;
      for (let i = 0; i < 4; i++) to(rotors[i].frequency, shaft * DETUNE[i] * (1 + (i < 2 ? .05 : -.05) * turn), time);
      to(wash.frequency, shaft * 6, time);
      to(soften.frequency, (tour ? 800 : 1200) + 1000 * effort, time);
      to(motors.gain, (tour ? .3 : .62) * (.65 + .35 * effort), time, .25);
      const air = clamp(speed / 36);
      to(windTop.frequency, 250 + 1500 * air, time, .3);
      to(wind.gain, .04 + .65 * air * air, time, .3);
      const street = 1 - clamp((height - 3) / 140);
      to(rumble.frequency, 260 - 80 * night, time, .5);
      to(passing.frequency, 750 - 200 * night, time, .5);
      to(city.gain, (.12 + .5 * street * street) * (1 - .35 * night), time, .5);
    },
  };
}

export function createSound(button) {
  let on = true, ctx = null, graph = null, wait = 0, effort = .3, turn = 0, rise = 0, pull = 0, lastSpeed = 0, lastY = null, resting = 0;
  let qx = 0, qy = 0, qz = 0, qw = 1;
  try { on = localStorage.getItem(SAVED) !== 'off'; } catch { /* no storage: sound starts on */ }
  button.setAttribute('aria-pressed', on);

  // Bring the context in line with the button and the tab. Fading first means no click either way.
  function follow() {
    if (!ctx) return;
    clearTimeout(resting);
    const heard = on && !document.hidden;
    graph.master.gain.setTargetAtTime(heard ? 1 : 0, ctx.currentTime, heard ? .25 : .04);
    if (heard) ctx.resume().catch(() => {});
    else if (document.hidden) ctx.suspend().catch(() => {});
    else resting = setTimeout(() => ctx.suspend().catch(() => {}), 300);
  }
  // Only inside a real gesture, or the browser warns about autoplay. Escape or a finger still down is not one.
  function wake() {
    if (!on || ctx?.state === 'running' || navigator.userActivation?.isActive === false) return;
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) return;
    if (!ctx) { ctx = new Context(); graph = createGraph(ctx); wait = 0; }
    follow();
  }
  // The button and M speak for themselves in toggle(), or the gesture that turns sound on would at once turn it off.
  for (const type of ['pointerdown', 'pointerup', 'touchend', 'keydown']) addEventListener(type, e => { if (e.target !== button && e.code !== 'KeyM') wake(); }, { capture: true, passive: true });
  document.addEventListener('visibilitychange', follow);

  function toggle() {
    if (on && !ctx) { wake(); return; }
    on = !on; button.setAttribute('aria-pressed', on);
    try { localStorage.setItem(SAVED, on ? 'on' : 'off'); } catch { /* not remembered, still works */ }
    if (on && !ctx) wake(); else follow();
  }

  // Read from the camera alone, so the guided flight and both ways of flying sound alike.
  function update(dt, camera, speed, night, tour) {
    const { y } = camera.position, q = camera.quaternion;
    if (dt > 0 && lastY !== null) {
      const ease = 1 - Math.exp(-dt * 5);
      const swung = 2 * Math.acos(Math.min(1, Math.abs(q.x * qx + q.y * qy + q.z * qz + q.w * qw)));
      // A jump (the tour starting over, a change of mode) is not flying: the limits keep it from being heard as such.
      turn += (clamp(swung / dt / 2.5) - turn) * ease;
      rise += (Math.max(-12, Math.min(12, (y - lastY) / dt)) - rise) * ease;
      pull += (Math.max(-12, Math.min(12, (speed - lastSpeed) / dt)) - pull) * ease;
      effort = clamp(.22 + .5 * clamp(speed / 36) + .03 * rise + .025 * pull + .25 * turn);
    }
    qx = q.x; qy = q.y; qz = q.z; qw = q.w; lastY = y; lastSpeed = speed;
    if (!ctx || ctx.state !== 'running' || (wait -= dt) > 0) return;
    wait = .05;
    graph.set(ctx.currentTime, effort, turn, speed, y, night, tour);
  }
  return { toggle, update, get context() { return ctx; } };
}
