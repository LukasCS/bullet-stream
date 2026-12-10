// Builds the page into site/. The measurements come from web/results.json (written by `npm run bench`).
import { cp, mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { build } from 'esbuild';

if (!existsSync('web/results.json')) throw new Error('web/results.json is missing: run `npm run bench` first');
await rm('site', { recursive: true, force: true });
await mkdir('site');
const result = await build({ entryPoints: ['web/main.ts'], outfile: 'site/app.js', bundle: true, format: 'esm', target: 'es2022', minify: true, metafile: true });
for (const file of ['index.html', 'style.css', 'icon.svg', 'results.json']) await cp(`web/${file}`, `site/${file}`);
const inside = Object.keys(result.metafile.inputs);
if (inside.some((file) => file.includes('node_modules'))) throw new Error('The page must not contain a library.');
console.log(`site/app.js: ${(result.metafile.outputs['site/app.js'].bytes / 1024).toFixed(1)} KB from ${inside.join(', ')}`);
