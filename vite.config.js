import { defineConfig } from 'vite';
import { viteStaticCopy } from 'vite-plugin-static-copy';

export default defineConfig({
  base: './',
  server: { host: '127.0.0.1' },
  preview: { host: '127.0.0.1' },
  resolve: { alias: [{ find: /^three$/, replacement: 'three/webgpu' }] },
  build: { assetsDir: 'bundles' },
  plugins: [
    // In dev Vite serves assets/ and data/ from the root itself; the copy is for the build only.
    viteStaticCopy({ targets: [{ src: 'assets', dest: '.' }, { src: 'data', dest: '.' }] }).filter(p => !p.name.endsWith(':serve')),
    viteStaticCopy({ targets: [
      { src: 'node_modules/three/examples/jsm/libs/basis/basis_transcoder.*', dest: 'decoders/basis', rename: { stripBase: true } },
      { src: 'node_modules/three/examples/jsm/libs/meshopt_decoder.module.js', dest: 'decoders/meshopt', rename: { stripBase: true } },
    ] }),
  ],
});
