/**
 * Inlines the coastline into the template and writes the deployable page.
 * The result is one self-contained HTML file with no build step at deploy time.
 *
 *   npm run build   ->  public/index.html + public/assets/coastline-50m.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const coast = JSON.parse(fs.readFileSync(path.join(root, 'src', 'coastline.json'), 'utf8'));

const template = fs.readFileSync(path.join(root, 'src', 'index.template.html'), 'utf8');
const marker = '/*__COASTLINE__*/{}';
if (!template.includes(marker)) throw new Error(`template is missing the ${marker} marker`);

const inline = JSON.stringify({ land110m: coast.land110m, borders110m: coast.borders110m });
const html = template.replace(marker, inline);

/*
 * Two outputs from the same source. The template is written head-first as a bare
 * fragment because that is what an Artifact publish wants; a hosted page needs a
 * real document around it or the browser drops into quirks mode.
 */
const split = html.lastIndexOf('</style>') + '</style>'.length;
const page = [
  '<!doctype html>',
  '<html lang="en">',
  '<head>',
  '<meta charset="utf-8">',
  html.slice(0, split),
  '</head>',
  '<body>',
  html.slice(split),
  '</body>',
  '</html>'
].join('\n');

fs.mkdirSync(path.join(root, 'public', 'assets'), { recursive: true });
fs.mkdirSync(path.join(root, 'artifact'), { recursive: true });
fs.writeFileSync(path.join(root, 'public', 'index.html'), page);
fs.writeFileSync(path.join(root, 'artifact', 'where-the-hell-is-sid.html'), html);
fs.writeFileSync(
  path.join(root, 'public', 'assets', 'coastline-50m.json'),
  JSON.stringify({ land50m: coast.land50m, borders50m: coast.borders50m })
);

const kb = n => (n / 1024).toFixed(0) + ' KB';
console.log(`public/index.html                  ${kb(page.length)}`);
console.log(`artifact/where-the-hell-is-sid.html ${kb(html.length)}`);
console.log(`public/assets/coastline-50m.json   ${kb(coast.land50m.length + coast.borders50m.length)}`);
