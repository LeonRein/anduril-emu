// Build dist/ for publishing as a claude.ai Artifact: the page body without
// the document skeleton (the host adds it), plus the JS modules it loads.
import { readFileSync, writeFileSync, mkdirSync, cpSync, rmSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const dist = new URL('../dist/', import.meta.url);
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

let html = readFileSync(new URL('index.html', root), 'utf8');
html = html
  .replace(/<!doctype html>\s*/i, '')
  .replace(/<html[^>]*>\s*/i, '')
  .replace(/<\/html>\s*/i, '')
  .replace(/<head>\s*/i, '')
  .replace(/<\/head>\s*/i, '')
  .replace(/<body>\s*/i, '')
  .replace(/<\/body>\s*/i, '')
  .replace(/<meta charset="utf-8">\s*/i, '')
  .replace(/<meta name="viewport"[^>]*>\s*/i, '');
writeFileSync(new URL('index.html', dist), html);
cpSync(new URL('app.js', root), new URL('app.js', dist));
cpSync(new URL('src', root), new URL('src', dist), { recursive: true });
mkdirSync(new URL('firmware', dist), { recursive: true });
cpSync(new URL('firmware/default.js', root), new URL('firmware/default.js', dist));
console.log('built dist/');
