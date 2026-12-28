// r172 assumes 64 KB uniform blocks; WebGL2 devices may support only 16 KB.
import { InstanceNode, REVISION } from 'three/webgpu';
export const INSTANCE_BACKEND_REVISION = '172';
const limits = new WeakMap();
let installed = false;
export function installWebGLInstanceLimit(renderer) {
  if (!renderer.backend.isWebGLBackend || REVISION !== INSTANCE_BACKEND_REVISION) return;
  const gl = renderer.backend.gl;
  limits.set(renderer, Math.floor(gl.getParameter(gl.MAX_UNIFORM_BLOCK_SIZE) / 64));
  if (installed) return;
  installed = true;
  const setup = InstanceNode.prototype.setup;
  InstanceNode.prototype.setup = function(builder) {
    const count = this.count, limit = limits.get(builder.renderer);
    // Select r172's existing instanced-attribute path, without changing mesh draw counts or matrices.
    if (limit !== undefined && count > limit && count <= 1000) this.count = 1001;
    try { return setup.call(this, builder); }
    finally { this.count = count; }
  };
}
