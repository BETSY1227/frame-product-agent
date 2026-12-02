import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const output = new URL('dist/', root);
await rm(output, { recursive: true, force: true });
await mkdir(new URL('vendor/', output), { recursive: true });

// Publish only these static assets. Never copy the project root or runtime data.
for (const name of ['app.js', 'style.css', 'favicon.svg']) {
  await copyFile(new URL(`public/${name}`, root), new URL(name, output));
}
const html = await readFile(new URL('public/index.html', root), 'utf8');
const marker = '<meta name="frame-mode" content="local" />';
if (!html.includes(marker)) throw new Error('Missing local/preview mode marker.');
await writeFile(new URL('index.html', output), html.replace(marker, '<meta name="frame-mode" content="preview" />'));
await copyFile(new URL('images.jpeg', root), new URL('sample.jpg', output));
await copyFile(new URL('node_modules/heic-to/dist/csp/heic-to.js', root), new URL('vendor/heic-to.js', output));
await copyFile(new URL('node_modules/heic-to/LICENSE', root), new URL('vendor/heic-to.LICENSE', output));
await writeFile(new URL('.nojekyll', output), '');
console.log('GitHub Pages preview built in dist/ (no server, secrets, or user data).');
