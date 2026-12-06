/**
 * locatormap.js — a small "where is it?" map for each country page.
 *
 * Built at build time from assets/world.svg: the map is cropped to the region
 * around the country, every outline in that window is simplified to the
 * resolution it will actually be drawn at, and the country itself is
 * highlighted. The result is a few kilobytes of inline SVG per page instead of
 * the 1.2 MB world map, and it needs no JavaScript.
 *
 * Countries too small to see at regional scale (Monaco, Nauru, most of the
 * Caribbean) also get a ring marker so the reader can find them.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, esc } from './layout.js';
import { subpaths } from './mapgeo.js';

const OUT_W = 600; // output viewBox width
const ASPECT = 1.6; // width / height of the map window
const MIN_SPAN = 40; // smallest window width, in world-map units

let cache = null;

function loadWorld() {
  if (cache) return cache;
  const svg = readFileSync(join(ROOT, 'assets', 'world.svg'), 'utf8');
  const width = Number(/\swidth="([\d.]+)"/.exec(svg)?.[1] || 0);
  const height = Number(/\sheight="([\d.]+)"/.exec(svg)?.[1] || 0);
  const shapes = [];
  for (const match of svg.matchAll(/<path\b[^>]*?d="([^"]*)"[^>]*?>/gs)) {
    const id = /\sid="([^"]*)"/.exec(match[0])?.[1];
    if (!id) continue;
    const parts = subpaths(match[1]).map((points) => {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      let shoelace = 0;
      for (let i = 0; i < points.length; i += 1) {
        const [x, y] = points[i];
        const [x2, y2] = points[(i + 1) % points.length];
        shoelace += x * y2 - x2 * y;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
      return { points, minX, minY, maxX, maxY, area: Math.abs(shoelace) / 2 };
    });
    shapes.push({ id: id.toUpperCase(), parts });
  }
  cache = { width, height, shapes, byId: new Map(shapes.map((s) => [s.id, s])) };
  return cache;
}

/**
 * The country's core: its largest landmass plus any parts close enough to read
 * as one group (Indonesia's islands, Alaska), but not far-flung territories
 * (the Galápagos, the Azores) that would zoom the map out to uselessness.
 */
function clusterBox(shape) {
  const main = shape.parts.reduce((a, b) => (b.area > a.area ? b : a));
  const box = { minX: main.minX, minY: main.minY, maxX: main.maxX, maxY: main.maxY };
  const rest = shape.parts.filter((p) => p !== main);
  let added = true;
  while (added) {
    added = false;
    const span = Math.max(box.maxX - box.minX, box.maxY - box.minY);
    for (let i = rest.length - 1; i >= 0; i -= 1) {
      const p = rest[i];
      const gapX = Math.max(0, p.minX - box.maxX, box.minX - p.maxX);
      const gapY = Math.max(0, p.minY - box.maxY, box.minY - p.maxY);
      if (Math.max(gapX, gapY) <= span * 0.5) {
        box.minX = Math.min(box.minX, p.minX);
        box.minY = Math.min(box.minY, p.minY);
        box.maxX = Math.max(box.maxX, p.maxX);
        box.maxY = Math.max(box.maxY, p.maxY);
        rest.splice(i, 1);
        added = true;
      }
    }
  }
  return box;
}

/** Does any other country have land inside this window? */
function hasNeighbours(world, code, x, y, w, h) {
  return world.shapes.some(
    (s) => s.id !== code && s.parts.some((p) => p.maxX > x && p.minX < x + w && p.maxY > y && p.minY < y + h && p.area > 1)
  );
}

/** The window to draw, centred on the country's core. */
function frameFor(shape, world, code) {
  const core = clusterBox(shape);
  const cw = core.maxX - core.minX;
  const ch = core.maxY - core.minY;
  const cx = (core.minX + core.maxX) / 2;
  const cy = (core.minY + core.maxY) / 2;
  // Width and height are sized separately so tall, thin countries (Chile)
  // are not framed as if they were as wide as they are long.
  // Smaller countries get proportionally more surrounding context, so a
  // mid-sized country still shows its region and a giant does not fill the world.
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const kw = clamp(6 - cw / 40, 2.4, 6);
  const kh = clamp(3 - ch / 80, 1.4, 3);
  let w = Math.max(MIN_SPAN, cw * kw, ch * kh * ASPECT);
  // Remote islands: widen until there is other land for context.
  for (let i = 0; i < 3 && !hasNeighbours(world, code, cx - w / 2, cy - w / ASPECT / 2, w, w / ASPECT); i += 1) w *= 2;
  w = Math.min(world.width, w);
  const h = Math.min(world.height, w / ASPECT);
  const x = Math.min(Math.max(cx - w / 2, 0), world.width - w);
  const y = Math.min(Math.max(cy - h / 2, 0), world.height - h);
  return { x, y, w, h, cx, cy, main: core };
}

/** Douglas–Peucker line simplification on already-projected points. */
function simplify(points, eps) {
  if (points.length < 4) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [first, last] = stack.pop();
    const [ax, ay] = points[first];
    const [bx, by] = points[last];
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy) || 1;
    let maxD = 0;
    let idx = -1;
    for (let i = first + 1; i < last; i += 1) {
      const [px, py] = points[i];
      const d = Math.abs(dy * px - dx * py + bx * ay - by * ax) / len;
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (maxD > eps && idx !== -1) {
      keep[idx] = 1;
      stack.push([first, idx], [idx, last]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

/**
 * One subpath, projected into the output window, simplified to ~1px detail and
 * written as integer relative moves (short, and drift-free because deltas are
 * taken between already-rounded points).
 */
function pathData(part, f, s, keepTiny) {
  if (part.maxX < f.x || part.minX > f.x + f.w || part.maxY < f.y || part.minY > f.y + f.h) return '';
  const size = Math.max(part.maxX - part.minX, part.maxY - part.minY) * s;
  if (size < 1.5 && !keepTiny) return '';
  const projected = part.points.map(([x, y]) => [(x - f.x) * s, (y - f.y) * s]);
  const pts = simplify(projected, 0.6).map(([x, y]) => [Math.round(x), Math.round(y)]);
  const dedup = pts.filter((p, i) => i === 0 || p[0] !== pts[i - 1][0] || p[1] !== pts[i - 1][1]);
  if (dedup.length < 3) {
    if (!keepTiny) return '';
    const px = Math.round(((part.minX + part.maxX) / 2 - f.x) * s);
    const py = Math.round(((part.minY + part.maxY) / 2 - f.y) * s);
    return `M${px} ${py}h2v2h-2z`;
  }
  let d = `M${dedup[0][0]} ${dedup[0][1]}l`;
  for (let i = 1; i < dedup.length; i += 1) {
    const dx = dedup[i][0] - dedup[i - 1][0];
    const dy = dedup[i][1] - dedup[i - 1][1];
    d += `${i > 1 && dx >= 0 ? ' ' : ''}${dx}${dy >= 0 ? ' ' : ''}${dy}`;
  }
  return `${d}z`;
}

/**
 * @param {{code:string,name:string}} country
 * @param {string} regionLabel  e.g. "Northern Europe"
 * @returns {string} a <figure> with inline SVG, or '' if the country is not on the map
 */
export function locatorMap(country, regionLabel) {
  const world = loadWorld();
  const target = world.byId.get(country.code);
  if (!target) return '';

  const f = frameFor(target, world, country.code);
  const s = OUT_W / f.w;
  const outH = Math.round(f.h * s);

  const land = [];
  for (const shape of world.shapes) {
    if (shape.id === country.code) continue;
    const d = shape.parts.map((p) => pathData(p, f, s, false)).join('');
    if (d) land.push(d);
  }
  const highlight = target.parts.map((p) => pathData(p, f, s, true)).join('');

  // Small on screen? Add a ring so the eye can find it.
  const mainSize = Math.max(f.main.maxX - f.main.minX, f.main.maxY - f.main.minY) * s;
  const marker =
    mainSize < 14
      ? `<circle class="lm-marker" cx="${((f.cx - f.x) * s).toFixed(1)}" cy="${((f.cy - f.y) * s).toFixed(1)}" r="${Math.max(10, mainSize).toFixed(1)}"/>`
      : '';

  const label = `Map showing the location of ${country.name}${regionLabel ? ` in ${regionLabel}` : ''}`;
  return `<figure class="locator-map">
    <svg viewBox="0 0 ${OUT_W} ${outH}" role="img" aria-labelledby="lm-title" preserveAspectRatio="xMidYMid meet">
      <title id="lm-title">${esc(label)}</title>
      <rect class="lm-sea" width="${OUT_W}" height="${outH}"/>
      <path class="lm-land" d="${land.join('')}"/>
      <path class="lm-target" d="${highlight}"/>
      ${marker}
    </svg>
    <figcaption>Location of ${esc(country.name)}${regionLabel ? ` · ${esc(regionLabel)}` : ''}</figcaption>
  </figure>`;
}
