// Build the basemap drawn under the flight: coastlines, national borders and large lakes from
// Natural Earth (public domain), clipped to a bounding box and simplified.
//
// Usage: node scripts/build-basemap.mjs
// Writes static/basemap/north-europe.json:
//   { bbox: [lon0, lat0, lon1, lat1], coast: [[lon, lat, lon, lat, ...], ...], borders: [...],
//     land / lakeAreas: [[outerRing, holeRing, ...], ...] filled polygons (rings flat [lon, lat, ...]),
//     cities: [[name, lon, lat, population], ...] }
// Change BBOX if a flight (or the gateways it reaches) goes outside it.
import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/';
const LAYERS = {
	coast: 'ne_10m_coastline.geojson',
	borders: 'ne_10m_admin_0_boundary_lines_land.geojson'
};
// Covers the radio horizon of a balloon at ~35 km (~770 km) around Denmark: Brittany to the
// Baltics, the Alps to central Norway/Sweden.
const BBOX = [-5, 44, 30, 66]; // lon0, lat0, lon1, lat1
const EPS = 0.004; // simplification tolerance in degrees (~300-450 m)
const MIN_LAKE_POINTS = 12; // drop tiny lakes after simplification
const MIN_CITY_POP = 10_000; // smallest town kept; the settings pane picks the label threshold
const OUT = resolve(dirname(fileURLToPath(import.meta.url)), '../static/basemap/north-europe.json');

const inBox = ([lon, lat]) => lon >= BBOX[0] && lon <= BBOX[2] && lat >= BBOX[1] && lat <= BBOX[3];

/** Ramer–Douglas–Peucker, iterative so long coastlines can't overflow the stack. */
function simplify(pts, eps) {
	if (pts.length < 3) return pts;
	const keep = new Uint8Array(pts.length);
	keep[0] = keep[pts.length - 1] = 1;
	const stack = [[0, pts.length - 1]];
	while (stack.length) {
		const [i0, i1] = stack.pop();
		const [ax, ay] = pts[i0], [bx, by] = pts[i1];
		const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy);
		let best = -1, bestD = 0;
		for (let i = i0 + 1; i < i1; i++) {
			const [px, py] = pts[i];
			const d = len ? Math.abs(dy * px - dx * py + bx * ay - by * ax) / len : Math.hypot(px - ax, py - ay);
			if (d > bestD) { bestD = d; best = i; }
		}
		if (bestD > eps) { keep[best] = 1; stack.push([i0, best], [best, i1]); }
	}
	return pts.filter((_, i) => keep[i]);
}

/** All line strings of a feature: LineString, MultiLineString, and polygon rings. */
function lines(geom) {
	switch (geom.type) {
		case 'LineString': return [geom.coordinates];
		case 'MultiLineString':
		case 'Polygon': return geom.coordinates;
		case 'MultiPolygon': return geom.coordinates.flat();
		default: return [];
	}
}

/** Split each line where it leaves the box, simplify the pieces, flatten to [lon, lat, ...]. */
function clip(features, minPoints = 2) {
	const out = [];
	for (const f of features) {
		if (!f.geometry) continue;
		for (const ln of lines(f.geometry)) {
			let seg = [];
			const flush = () => {
				if (seg.length > 1) {
					const s = simplify(seg, EPS);
					if (s.length >= minPoints) out.push(s.flatMap(([lon, lat]) => [+lon.toFixed(3), +lat.toFixed(3)]));
				}
				seg = [];
			};
			for (const p of ln) (inBox(p) ? seg.push(p) : flush());
			flush();
		}
	}
	return out;
}

/** Sutherland–Hodgman: clip a closed ring (open list of [lon, lat]) to BBOX. Result may be empty. */
function clipRing(ring) {
	const edges = [
		(p) => p[0] >= BBOX[0], (p) => p[0] <= BBOX[2], (p) => p[1] >= BBOX[1], (p) => p[1] <= BBOX[3]
	];
	const cut = [
		(a, b) => [BBOX[0], a[1] + ((b[1] - a[1]) * (BBOX[0] - a[0])) / (b[0] - a[0])],
		(a, b) => [BBOX[2], a[1] + ((b[1] - a[1]) * (BBOX[2] - a[0])) / (b[0] - a[0])],
		(a, b) => [a[0] + ((b[0] - a[0]) * (BBOX[1] - a[1])) / (b[1] - a[1]), BBOX[1]],
		(a, b) => [a[0] + ((b[0] - a[0]) * (BBOX[3] - a[1])) / (b[1] - a[1]), BBOX[3]]
	];
	let out = ring;
	for (let e = 0; e < 4 && out.length; e++) {
		const inp = out, inside = edges[e];
		out = [];
		for (let i = 0; i < inp.length; i++) {
			const a = inp[(i + inp.length - 1) % inp.length], b = inp[i];
			if (inside(b)) {
				if (!inside(a)) out.push(cut[e](a, b));
				out.push(b);
			} else if (inside(a)) out.push(cut[e](a, b));
		}
	}
	return out;
}

/** Filled areas: [[outer, hole, ...], ...], each ring flat [lon, lat, ...], clipped and simplified. */
function polygons(features, minPoints = 4) {
	const out = [];
	for (const f of features) {
		const g = f.geometry;
		if (!g) continue;
		const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
		for (const poly of polys) {
			const rings = [];
			for (const ring of poly) {
				const c = clipRing(ring.slice(0, -1));
				if (c.length < 3) continue;
				const sm = simplify([...c, c[0]], EPS).slice(0, -1);
				if (sm.length >= minPoints) rings.push(sm.flatMap(([lon, lat]) => [+lon.toFixed(3), +lat.toFixed(3)]));
				else if (!rings.length) break; // outer ring vanished: drop the polygon
			}
			if (rings.length) out.push(rings);
		}
	}
	return out;
}

const result = { bbox: BBOX, source: 'Natural Earth 10m (public domain)' };
for (const [key, file] of Object.entries({ land: 'ne_10m_land.geojson', lakeAreas: 'ne_10m_lakes.geojson' })) {
	const res = await fetch(BASE + file);
	if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
	result[key] = polygons((await res.json()).features, key === 'lakeAreas' ? MIN_LAKE_POINTS : 4);
	console.log(`${key}: ${result[key].length} polygons, ${result[key].flat().reduce((n, r) => n + r.length / 2, 0)} points`);
}
for (const [key, file] of Object.entries(LAYERS)) {
	const res = await fetch(BASE + file);
	if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
	const gj = await res.json();
	result[key] = clip(gj.features);
	console.log(`${key}: ${result[key].length} polylines, ${result[key].reduce((n, l) => n + l.length / 2, 0)} points`);
}
// Population centres for map labels: [name, lon, lat, population], largest first.
const places = await fetch(BASE + 'ne_10m_populated_places_simple.geojson');
if (!places.ok) throw new Error(`places: HTTP ${places.status}`);
result.cities = (await places.json()).features
	.map((f) => [f.properties.name, +f.geometry.coordinates[0].toFixed(3), +f.geometry.coordinates[1].toFixed(3), Math.round(f.properties.pop_max)])
	.filter(([, lon, lat, pop]) => pop >= MIN_CITY_POP && inBox([lon, lat]))
	.sort((a, b) => b[3] - a[3]);
console.log(`cities: ${result.cities.length} with population >= ${MIN_CITY_POP}`);

await mkdir(dirname(OUT), { recursive: true });
const json = JSON.stringify(result);
await writeFile(OUT, json);
console.log(`${(json.length / 1024).toFixed(0)} KB -> ${OUT}`);
