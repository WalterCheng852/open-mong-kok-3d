// All glTF consumers share one renderer-specific Basis worker pool and capability detection.
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
const loaders = new WeakMap();
export function modelTranscoder(renderer) {
  let loader = loaders.get(renderer);
  if (!loader) {
    loader = new KTX2Loader()
      .setWorkerLimit(matchMedia('(any-pointer: coarse)').matches ? 1 : 2)
      .setTranscoderPath('./decoders/basis/')
      .detectSupport(renderer);
    loaders.set(renderer, loader);
  }
  return loader;
}
