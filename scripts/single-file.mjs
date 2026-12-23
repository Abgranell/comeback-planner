// Bundles the sample-data version into one HTML file for sharing a preview.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
const f = (n) => readFile(new URL(`../public/${n}`, import.meta.url), 'utf8');
const strip = (s) => s.replace(/^import .*$/gm, '').replace(/^export /gm, '');
const js = (await Promise.all(['engine.js', 'sample.js', 'csv.js', 'app.js'].map(f))).map(strip).join('\n');
const css = await f('styles.css');
const html = (await f('index.html')).replace('<html lang="en">', '<html lang="en" data-preview>')
  .split('<link rel="stylesheet" href="styles.css">').join(`<style>${css}</style>`)
  .split('<script type="module" src="app.js"></script>').join(`<script type="module">${js}</script>`);
await mkdir(new URL('../dist/', import.meta.url), { recursive: true });
await writeFile(new URL('../dist/index.html', import.meta.url), html);
