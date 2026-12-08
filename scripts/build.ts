import { build } from 'esbuild';
import { copyFile, mkdir } from 'node:fs/promises';

await mkdir('dist', { recursive: true });
for (const asset of ['manifest.json', 'options.html', 'options.css']) {
  await copyFile(`extension/${asset}`, `dist/${asset}`);
}
await build({
  entryPoints: { background: 'src/background.ts', content: 'src/content.ts', options: 'src/options.ts' },
  bundle: true,
  outdir: 'dist',
  target: 'chrome120',
  format: 'iife',
});
await build({
  entryPoints: ['mail/native.ts'], bundle: true, outfile: 'dist-mail/mail-host.mjs',
  platform: 'node', target: 'node24', format: 'esm',
});
