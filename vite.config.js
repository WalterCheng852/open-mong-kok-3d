import { readdirSync } from 'node:fs';
import { defineConfig } from 'vite';
import { viteStaticCopy } from 'vite-plugin-static-copy';

// KTX2Loader carries a 40 kB zstd decoder for textures that are not Basis; every texture here is Basis (which unpacks
// zstd itself), so in the build it is fetched only if one ever turns up.
const lazyZstd = {
  name: 'lazy-zstd', apply: 'build', enforce: 'pre',
  resolveId(id) { return id === '../libs/zstddec.module.js' ? '\0lazy-zstd' : null; },
  load(id) {
    if (id !== '\0lazy-zstd') return null;
    return `export class ZSTDDecoder {
      async init() { const real = await import('three/addons/libs/zstddec.module.js'); this.real = new real.ZSTDDecoder(); await this.real.init(); }
      decode(data, size) { return this.real.decode(data, size); }
    }`;
  },
};

export default defineConfig({
  base: './',
  // The sharp building cells installed when Vite starts, so src/fpv/city.js never asks for one that is not there.
  define: { __SHARP_CELLS__: JSON.stringify(readdirSync(new URL('./assets/real/', import.meta.url)).filter(name => name.endsWith('.glb'))) },
  server: { host: '127.0.0.1' },
  preview: { host: '127.0.0.1' },
  resolve: { alias: [{ find: /^three$/, replacement: 'three/webgpu' }] },
  build: {
    assetsDir: 'bundles',
    // three rarely changes: in its own file a new release of the map does not make a returning visitor fetch it again.
    rolldownOptions: { output: { codeSplitting: { groups: [{ name: 'three', test: /node_modules[\\/]three[\\/](?!.*zstddec)/ }] } } },
    chunkSizeWarningLimit: 1100,
  },
  plugins: [
    lazyZstd,
    // In dev Vite serves assets/ and data/ from the root itself; the copy is for the build only.
    viteStaticCopy({ targets: [{ src: 'assets', dest: '.' }, { src: 'data', dest: '.' }] }).filter(p => !p.name.endsWith(':serve')),
    viteStaticCopy({ targets: [
      { src: 'node_modules/three/examples/jsm/libs/basis/basis_transcoder.*', dest: 'decoders/basis', rename: { stripBase: true } },
      { src: 'node_modules/three/examples/jsm/libs/meshopt_decoder.module.js', dest: 'decoders/meshopt', rename: { stripBase: true } },
    ] }),
  ],
});
