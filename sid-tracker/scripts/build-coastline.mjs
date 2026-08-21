/**
 * Projects Natural Earth coastlines into a 4096-unit Web Mercator square and
 * emits SVG path strings that the browser turns straight into Path2D objects.
 *
 *   npm install && npm run coastline
 *
 * Output: src/coastline.json  { land110m, borders110m, land50m, borders50m }
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as topo from 'topojson-client';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const atlas = path.join(root, 'node_modules', 'world-atlas');

const W = 4096, MAXLAT = 85.05112878;

function project([lon, lat]) {
  const x = (lon + 180) / 360 * W;
  const s = Math.sin(Math.max(-MAXLAT, Math.min(MAXLAT, lat)) * Math.PI / 180);
  return [x, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * W];
}

// One decimal in a 4096-unit world is ~1 km at the equator: far finer than any
// screen will show, and it keeps the payload small.
const r = n => Math.round(n * 10) / 10;

// Rings that straddle the antimeridian (Wrangel Island, Fiji, Chukotka) arrive
// with longitudes clipped to +/-180. Projected naively, each jump draws a line
// clean across the world and the polygon fills as a band. Unwrapping the
// longitudes keeps every ring continuous; the renderer draws the world three
// times side by side, so the overhang lands where it should.
function ring(points, close) {
  let d = '', px = null, py = null, prevLon = null;
  for (const point of points) {
    let lon = point[0];
    if (prevLon !== null) {
      while (lon - prevLon > 180) lon -= 360;
      while (lon - prevLon < -180) lon += 360;
    }
    prevLon = lon;
    const [x, y] = project([lon, point[1]]);
    const rx = r(x), ry = r(y);
    if (px === null) { d += `M${rx} ${ry}`; px = rx; py = ry; continue; }
    if (rx === px && ry === py) continue;
    d += `l${r(rx - px)} ${r(ry - py)}`;
    px = rx; py = ry;
  }
  return d + (close ? 'z' : '');
}

function toPath(geom, close) {
  if (!geom) return '';
  switch (geom.type) {
    case 'FeatureCollection':  return geom.features.map(f => toPath(f.geometry, close)).join('');
    case 'GeometryCollection': return geom.geometries.map(g => toPath(g, close)).join('');
    case 'Feature':            return toPath(geom.geometry, close);
    case 'Polygon':            return geom.coordinates.map(rg => ring(rg, true)).join('');
    case 'MultiPolygon':       return geom.coordinates.flat().map(rg => ring(rg, true)).join('');
    case 'LineString':         return ring(geom.coordinates, false);
    case 'MultiLineString':    return geom.coordinates.map(l => ring(l, false)).join('');
    default:                   return '';
  }
}

const out = {};
for (const res of ['110m', '50m']) {
  const land = JSON.parse(fs.readFileSync(path.join(atlas, `land-${res}.json`)));
  const countries = JSON.parse(fs.readFileSync(path.join(atlas, `countries-${res}.json`)));
  out[`land${res}`] = toPath(topo.feature(land, land.objects.land), true);
  out[`borders${res}`] = toPath(topo.mesh(countries, countries.objects.countries, (a, b) => a !== b), false);
  console.log(`  ${res}: land ${(out[`land${res}`].length / 1024).toFixed(0)} KB, borders ${(out[`borders${res}`].length / 1024).toFixed(0)} KB`);
}

fs.writeFileSync(path.join(root, 'src', 'coastline.json'), JSON.stringify(out));
console.log('wrote src/coastline.json');
