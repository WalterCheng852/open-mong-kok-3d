// r172's WebGPU backend rebuilds every render-target pass descriptor on every pass, and each rebuild
// adds a 'dispose' listener to the target that is never removed: with bloom on, the heap grows without end.
import { REVISION } from 'three';
export const PASS_CACHE_REVISION = '172';
export function keepRenderPassDescriptors(renderer) {
  const backend = renderer.backend;
  if (!backend.isWebGPUBackend || REVISION !== PASS_CACHE_REVISION) return;
  const build = backend._getRenderPassDescriptor;
  backend._getRenderPassDescriptor = function(context, config) {
    const target = context.renderTarget, data = this.get(target);
    // The backend stores the context's mip level but compares it with renderTarget.activeMipmapLevel,
    // which does not exist, so its cache never hits. Make that comparison reflect a real mip change.
    data.activeMipmapLevel = data.passMip === context.activeMipmapLevel ? target.activeMipmapLevel : NaN;
    data.passMip = context.activeMipmapLevel;
    return build.call(this, context, config);
  };
}
