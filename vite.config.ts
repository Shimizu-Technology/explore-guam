import { readFileSync } from 'node:fs';
import type { PhotorealMeta } from './src/detail/photoreal/assets';
import { defineConfig } from 'vite';

export default defineConfig({
  base: '/',
  plugins: [{
    name: 'street-foliage-tiles',
    apply: 'build',
    // Keep the original survey file for reproducible exports. Serve the two
    // coarse levels together and each fine 50 m tile independently.
    generateBundle() {
      const dir = 'photoreal/data';
      const meta: PhotorealMeta = JSON.parse(readFileSync(`public/${dir}/meta.json`, 'utf8'));
      const bytes = readFileSync(`public/${dir}/foliage.bin`);
      let start = 0;
      for (const [id, count] of meta.foliage[0]!.tileCounts.entries()) {
        const end = start + count * meta.foliageRecordBytes;
        if (count) this.emitFile({ type: 'asset', fileName: `${dir}/near/${id}.bin`, source: bytes.subarray(start, end) });
        start = end;
      }
      if (start !== meta.foliage[1]!.byteOffset || start >= bytes.length) throw new Error('Invalid foliage tile offsets');
      this.emitFile({ type: 'asset', fileName: `${dir}/canopy.bin`, source: bytes.subarray(start) });
    },
  }],
  server: {
    host: '127.0.0.1',
    port: 4173,
    strictPort: true,
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
    strictPort: true,
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    sourcemap: false,
    assetsInlineLimit: 4096,
  },
});
