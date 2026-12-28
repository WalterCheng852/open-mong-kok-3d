// The survey behind the picture: outside a growing circle the city is drawn as measured points and outlines, inside
// it as the finished map. Worked out from the picture and its depth alone, so no material of the map is touched.
import * as THREE from 'three';
import { float, Fn, fract, fwidth, getViewPosition, length, max, min, mix, screenSize, screenUV, sin, smoothstep, uniform, vec2, vec3, vec4 } from 'three/tsl';

export function createScan(color, depth, finished, camera, haze, night) {
  const distant = uniform(haze);
  const centre = uniform(new THREE.Vector2()), radius = uniform(1e5), wave = uniform(0);
  const toWorld = uniform(camera.matrixWorld), unproject = uniform(camera.projectionMatrixInverse), eye = uniform(camera.position);
  const node = Fn(() => {
    const at = screenUV, solid = getViewPosition(at, depth.sample(at).r, unproject);
    const ray = toWorld.mul(vec4(getViewPosition(at, float(.5), unproject).normalize(), 0)).xyz;
    // Roads and pavements write no depth: where the ground comes first, the point is on the ground.
    const toGround = eye.y.div(ray.y.negate()), toSolid = length(solid);
    const onGround = ray.y.lessThan(0).and(toGround.lessThan(toSolid));
    const far = onGround.select(toGround, toSolid), point = eye.add(ray.mul(far));
    // Past the edge of the map and in the sky there is nothing to measure: all of it turns together.
    const EDGE = 1600, out = min(length(point.xz.sub(centre)), EDGE);
    const edge = radius.sub(out);

    const px = vec2(1).div(screenSize), lum = o => color.sample(at.add(px.mul(o))).rgb.dot(vec3(.3, .6, .1)).max(0).pow(.45);
    const away = o => float(1).div(getViewPosition(at.add(px.mul(o)), depth.sample(at.add(px.mul(o))).r, unproject).z.negate());
    const gx = lum(vec2(1, 0)).sub(lum(vec2(-1, 0))), gy = lum(vec2(0, 1)).sub(lum(vec2(0, -1)));
    const bend = away(vec2(1, 0)).add(away(vec2(-1, 0))).add(away(vec2(0, 1))).add(away(vec2(0, -1))).sub(away(vec2(0)).mul(4)).abs().mul(toSolid);
    const line = smoothstep(.10, .42, length(vec2(gx, gy))).mul(.55).max(onGround.select(float(0), smoothstep(.02, .10, bend)));
    // Returns on a one-metre lattice; past the distance where they would merge they become an even tone.
    const cell = point.div(1.0), blur = max(fwidth(cell.x), max(fwidth(cell.y), fwidth(cell.z)));
    const q = fract(cell).sub(.5).abs(), near2 = min(length(q.xy), min(length(q.yz), length(q.xz)));
    const dots = mix(smoothstep(.10, .20, near2).oneMinus(), float(.16), smoothstep(.18, .5, blur));
    const tone = mix(vec3(.20, .52, .60), vec3(.95, .80, .52), smoothstep(0, 95, point.y));
    const fade = smoothstep(350, 1500, far).oneMinus();
    const sky = far.greaterThan(2400);
    const drawn = tone.mul(line.mul(1.1).add(dots.mul(lum(vec2(0)).mul(.55).add(.10)))).mul(fade);
    const survey = vec3(.008, .012, .017).add(sky.select(vec3(0), drawn));

    const front = smoothstep(-30, 0, edge).mul(smoothstep(0, 3, edge).oneMinus()).mul(sky.select(float(0), float(1))).mul(wave);
    const beyond = sky.or(out.greaterThan(EDGE - 1));
    const opened = smoothstep(600, 2000, radius), shown = beyond.select(opened, smoothstep(-1.5, 1.5, edge.add(sin(point.y.mul(1.7).add(point.x)).mul(1.2))));
    // The map ends about 1.5 km out; haze closes it instead of an edge. From high up at night the glow on the clouds,
    // painted for eyes in the street, would outshine the city.
    const up = smoothstep(20, 110, eye.y), high = up.mul(night), light = dot => dot.dot(vec3(.2126, .7152, .0722));
    const near = finished.rgb.max(sky.select(float(0), night.mul(onGround.select(float(.035), float(.008)))));
    // From above, streets and windows carry the night: walls and roofs the lamps do not reach fall back.
    const unlit = smoothstep(6, 45, point.y).mul(smoothstep(.10, .34, light(near)).oneMinus()).mul(high).mul(.5);
    // Coloured lamps too far away to resolve would sparkle as single pixels.
    const calm = mix(near, vec3(light(near)), smoothstep(380, 850, far).mul(high).mul(.85));
    const scene = mix(sky.select(near, calm.mul(unlit.oneMinus())), distant, sky.select(smoothstep(12, 60, eye.y).mul(night).mul(.86), smoothstep(700, mix(2100, 1500, night), far).mul(.94)));
    const grey = scene.dot(vec3(.2126, .7152, .0722)), day = night.oneMinus();
    const graded = mix(vec3(grey), scene, day.mul(.10).add(1.06)).max(0).div(.22).pow(day.mul(.03).add(1.03)).mul(.22).mul(mix(vec3(1), vec3(1.05, 1, .95), day))
      .mul(high.mul(.8).add(1)); // eyes adjust once the shop lights are far below
    return vec4(mix(mix(survey, distant, opened.mul(smoothstep(600, 1400, far))), graded, shown).add(vec3(1, .72, .38).mul(front).mul(dots.mul(1.2).add(.02))), 1);
  });
  return { node: node(), centre: centre.value, radius, wave };
}
