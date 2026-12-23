import { build } from 'esbuild';

// Sandboxed preload scripts must be a single CommonJS file, so both are bundled.
for (const [entry, out] of [
  ['electron/main/main.ts', 'dist/main.js'],
  ['electron/preload/preload.ts', 'dist/preload.js'],
]) {
  await build({
    entryPoints: [entry],
    outfile: out,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: ['electron'],
    alias: { '@droplink/shared': '../../packages/shared/src/index.ts' },
  });
}
