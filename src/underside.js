// What a flyover, a canopy or a photographed overhang shows from below: stained concrete with a pour joint every few
// metres. Lit by the ground alone, one flat dark tone filled half the view and read as a lid over the street.
import { positionWorld, texture, vec2, vec3, float, fwidth, fract, min, mix, smoothstep } from 'three/tsl';
import { groundTexture } from './ground-texture.js';
import { night } from './world.js';

let tone;
export function undersideTone() { // one node for every user, so they share a shader
  if (tone) return tone;
  const at = positionWorld.xz, grain = groundTexture();
  const g = at.div(vec2(6, 6)), blur = fwidth(g).max(1e-4), f = fract(g), rim = min(f, f.oneMinus());
  const joint = smoothstep(0, blur.x.add(.004), rim.x).min(smoothstep(0, blur.y.add(.004), rim.y));
  const seen = smoothstep(.1, .35, blur.x.max(blur.y)).oneMinus();
  const stain = texture(grain, at.div(19)).b.mul(.45).add(.74);
  // Slightly blue, against the brown light that paving throws up.
  tone = vec3(.60, .65, .73).mul(stain).mul(mix(float(1), joint.mul(.2).add(.8), seen)).mul(night.mul(-.55).add(1));
  return tone;
}
