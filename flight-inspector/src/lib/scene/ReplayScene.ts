/**
 * The three.js view. buildWorld() creates static geometry for a replay (ground, graticule,
 * basemap, path, gateways) plus preallocated buffers for links and pulses; update() rewrites only
 * those buffers and a few transforms per frame, so playback allocates nothing.
 *
 * Scene units are km: x east, z south (three.js is y-up), y = altitude in km × height exaggeration.
 */
import * as THREE from 'three';
import { MapControls } from 'three/examples/jsm/controls/MapControls.js';
import { lowerBound, trackAt, upperBound } from '#lib/data/search.ts';
import { segmentTrends, type Trend } from '#lib/data/trend.ts';
import type { Gateway, Replay } from '#lib/data/types.ts';
import { azimuthalEquidistant, destination, radioHorizonKm, type Projection } from '#lib/geo/projection.ts';
import { RECENT_MS, type ActiveRx, type Trail } from '#lib/player.svelte.ts';
import { cssVar, metricRgb, sfRgb, valueRgb, type ColorBy, type Rgb } from '#lib/style.ts';
import type { Basemap } from './basemap';

export interface ViewOptions {
	colorBy: ColorBy;
	trail: Trail;
	labels: boolean;
	cities: boolean;
	horizon: boolean;
	follow: boolean;
	playing: boolean;
	speed: number;
	reduceMotion: boolean;
}

interface GwHandle {
	g: Gateway;
	mast: THREE.Mesh<THREE.ConeGeometry, THREE.MeshBasicMaterial>;
	pulse: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
	label: THREE.Sprite;
	pos: THREE.Vector3;
	idle: THREE.Color;
}

interface World {
	group: THREE.Group;
	gw: Map<string, GwHandle>;
	labels: THREE.Sprite[];
	unit: number;
	fspan: number;
	maxSeg: number;
	done: THREE.Line;
	shadow: THREE.LineSegments;
	upPts: THREE.Points;
	balloon: THREE.Mesh;
	drop: THREE.Line<THREE.BufferGeometry, THREE.LineDashedMaterial>;
	ring: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>;
	links: THREE.LineSegments;
	pulses: THREE.Points;
	/** Largest first; `dot` is the index of its point in cityDots. */
	cities: { label: THREE.Sprite; dot: number; pop: number }[];
	cityDots: THREE.Points;
	horizon: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
	horizonRing: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>;
	horizonMax: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>;
	trendCol: Record<Trend, THREE.Color>;
	trends: Trend[];
}

/** Smallest population labelled while the camera is within maxDist flight spans of its target. */
const CITY_TIERS: [pop: number, maxDist: number][] = [[50_000, 1.8], [250_000, 4], [1_000_000, Infinity]];

const MAX_PULSES = 256;
/** Vertices per geodesic circle (horizon, reach ring). */
const CIRCLE_N = 180;
const LABEL_FONT = '"Barlow Semi Condensed", "Arial Narrow", sans-serif';

/** Prefix stats of a gateway at time t: hits so far and the best values among them. */
function gwStateAt(g: Gateway, t: number) {
	const n = upperBound(g.times, t);
	return n ? { n, ...g.prefix[n - 1] } : null;
}

/** Colour of a gateway at time t: best value so far, or lowest SF that reached it. */
export function gatewayRgb(g: Gateway, t: number, by: ColorBy): Rgb | null {
	const p = gwStateAt(g, t);
	if (!p) return null;
	if (by === 'sf') return sfRgb(p.sf);
	return valueRgb(by, by === 'rssi' ? p.rssi : p.snr);
}

export class ReplayScene {
	readonly renderer: THREE.WebGLRenderer;
	readonly scene = new THREE.Scene();
	readonly camera = new THREE.PerspectiveCamera(45, 1, 0.05, 5000);
	readonly controls: MapControls;
	#world: World | null = null;
	#replay: Replay | null = null;
	#proj: Projection | null = null;
	#exag = 2;
	#height = 600;
	#lost = false;
	/** The framing set by build(); re-centre flies back to it. */
	#home = { target: new THREE.Vector3(), pos: new THREE.Vector3() };
	#tween: { t0: number; fromT: THREE.Vector3; fromP: THREE.Vector3 } | null = null;
	#ndc = new THREE.Vector3();
	#linkMat = new THREE.ShaderMaterial({
		transparent: true,
		depthWrite: false,
		vertexShader: 'attribute vec4 rgba;varying vec4 vC;void main(){vC=rgba;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
		fragmentShader: 'varying vec4 vC;void main(){gl_FragColor=vC;}'
	});

	/** Throws if WebGL is unavailable; the caller shows a message instead of a black canvas. */
	constructor(
		readonly canvas: HTMLCanvasElement,
		readonly basemap: Basemap,
		readonly onContextChange: (lost: boolean) => void
	) {
		// Colours are authored as sRGB hex and written straight through, like the original page.
		THREE.ColorManagement.enabled = false;
		this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
		this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
		this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
		// Map-style: left-drag pans across the ground, right-drag (or ctrl/shift + left) rotates.
		this.controls = new MapControls(this.camera, canvas);
		this.controls.screenSpacePanning = false;
		this.controls.enableDamping = true;
		this.controls.dampingFactor = 0.08;
		this.controls.maxPolarAngle = Math.PI * 0.495;
		canvas.addEventListener('webglcontextlost', this.#onLost);
		canvas.addEventListener('webglcontextrestored', this.#onRestored);
	}

	#onLost = (e: Event) => {
		e.preventDefault();
		this.#lost = true;
		this.onContextChange(true);
	};
	#onRestored = () => {
		this.#lost = false;
		this.onContextChange(false);
		if (this.#replay) this.build(this.#replay, this.#exag, true);
	};

	xyz(lat: number, lon: number, alt: number): THREE.Vector3 {
		const [x, y] = this.#proj!.forward(lat, lon);
		return new THREE.Vector3(x, ((alt || 0) / 1000) * this.#exag, -y);
	}

	build(replay: Replay, exag: number, keepCamera: boolean) {
		this.#replay = replay;
		this.#exag = exag;
		this.#proj = azimuthalEquidistant(replay.origin.lat0, replay.origin.lon0);
		if (this.#world) {
			this.scene.remove(this.#world.group);
			this.#dispose(this.#world.group);
		}
		const col = (n: string) => new THREE.Color(cssVar(n) || '#888888');
		this.scene.background = col('--scene-bg');
		const group = new THREE.Group();
		this.scene.add(group);
		const labels: THREE.Sprite[] = [];
		const lineGeom = (v: number[]) => {
			const g = new THREE.BufferGeometry();
			g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
			return g;
		};

		// --- extent: the track plus every gateway that heard it
		const pts = replay.track.map((p) => this.xyz(p.lat, p.lon, 0));
		for (const g of replay.gws.values()) if (g.total) pts.push(this.xyz(g.lat, g.lon, 0));
		let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
		for (const p of pts) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z); }
		if (!isFinite(x0)) { x0 = z0 = -10; x1 = z1 = 10; }
		const fm = Math.max(x1 - x0, z1 - z0, 20) * 0.12;
		x0 -= fm; x1 += fm; z0 -= fm; z1 += fm;
		// Draw the whole basemap, not just the box around the flight, so neighbouring countries
		// fill the view when zooming out or panning (e.g. for screenshots).
		const [bl0, ba0, bl1, ba1] = this.basemap.bbox;
		if (bl1 > bl0 && ba1 > ba0) for (let i = 0; i <= 40; i++) {
			const f = i / 40;
			for (const [la, lo] of [[ba0, bl0 + (bl1 - bl0) * f], [ba1, bl0 + (bl1 - bl0) * f], [ba0 + (ba1 - ba0) * f, bl0], [ba0 + (ba1 - ba0) * f, bl1]]) {
				const v = this.xyz(la, lo, 0);
				x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); z0 = Math.min(z0, v.z); z1 = Math.max(z1, v.z);
			}
		}
		const span = Math.max(x1 - x0, z1 - z0);
		let tx0 = Infinity, tx1 = -Infinity, tz0 = Infinity, tz1 = -Infinity;
		for (const p of replay.track) {
			const v = this.xyz(p.lat, p.lon, 0);
			tx0 = Math.min(tx0, v.x); tx1 = Math.max(tx1, v.x); tz0 = Math.min(tz0, v.z); tz1 = Math.max(tz1, v.z);
		}
		if (!isFinite(tx0)) { tx0 = x0; tx1 = x1; tz0 = z0; tz1 = z1; }
		const fspan = Math.max(tx1 - tx0, tz1 - tz0, 120);
		const unit = fspan / 150; // size of markers, relative to the flight rather than the whole map
		const inBox = (x: number, z: number) => x >= x0 && x <= x1 && z >= z0 && z <= z1;

		// --- ground
		// Drawn first and without depth writes: map lines lie only metres above it, and at
		// continental zoom the depth buffer can't separate them, so lines would flicker into dashes.
		const ground = new THREE.Mesh(new THREE.PlaneGeometry((x1 - x0) * 3, (z1 - z0) * 3),
			new THREE.MeshBasicMaterial({ color: col('--scene-ground'), depthWrite: false }));
		ground.renderOrder = -1;
		ground.rotation.x = -Math.PI / 2;
		ground.position.set((x0 + x1) / 2, -0.01, (z0 + z1) / 2);
		group.add(ground);

		// --- graticule: meridians and parallels are curves in this projection, so sample them
		const proj = this.#proj;
		let latA = Infinity, latB = -Infinity, lonA = Infinity, lonB = -Infinity;
		for (const [x, z] of [[x0, z0], [x1, z0], [x0, z1], [x1, z1], [(x0 + x1) / 2, z0], [(x0 + x1) / 2, z1], [x0, (z0 + z1) / 2], [x1, (z0 + z1) / 2]]) {
			const [la, lo] = proj.inverse(x, -z);
			latA = Math.min(latA, la); latB = Math.max(latB, la); lonA = Math.min(lonA, lo); lonB = Math.max(lonB, lo);
		}
		const steps = [0.05, 0.1, 0.25, 0.5, 1, 2, 5];
		const stepLon = steps.find((s) => (lonB - lonA) / s <= 9) ?? 10;
		const stepLat = steps.find((s) => (latB - latA) / s <= 7) ?? 10;
		const gv: number[] = [];
		const gridCol = cssVar('--muted');
		const fmtDeg = (v: number, s: number) => v.toFixed(s < 1 ? 2 : 0);
		const sampleLine = (fn: (f: number) => [number, number], n: number) => {
			let prev: THREE.Vector3 | null = null;
			const inside: THREE.Vector3[] = [];
			for (let i = 0; i <= n; i++) {
				const [la, lo] = fn(i / n);
				const v = this.xyz(la, lo, 0);
				const ok = inBox(v.x, v.z);
				if (ok) inside.push(v);
				if (ok && prev) gv.push(prev.x, 0.005, prev.z, v.x, 0.005, v.z);
				prev = ok ? v : null;
			}
			return inside;
		};
		for (let lo = Math.ceil(lonA / stepLon) * stepLon; lo <= lonB; lo += stepLon) {
			const inside = sampleLine((f) => [latA + (latB - latA) * f, lo], 60);
			if (!inside.length) continue;
			const south = inside.reduce((a, b) => (b.z > a.z ? b : a));
			const lb = this.#makeLabel(fmtDeg(lo, stepLon) + '°E', gridCol, 11);
			lb.position.set(south.x, 0, z1 + unit * 3);
			group.add(lb); labels.push(lb);
		}
		for (let la = Math.ceil(latA / stepLat) * stepLat; la <= latB; la += stepLat) {
			const inside = sampleLine((f) => [la, lonA + (lonB - lonA) * f], 60);
			if (!inside.length) continue;
			const west = inside.reduce((a, b) => (b.x < a.x ? b : a));
			const lb = this.#makeLabel(fmtDeg(la, stepLat) + '°N', gridCol, 11);
			lb.position.set(x0 - unit * 6, 0, west.z);
			group.add(lb); labels.push(lb);
		}
		group.add(new THREE.LineSegments(lineGeom(gv), new THREE.LineBasicMaterial({ color: col('--scene-grid') })));

		// --- basemap layers, clipped to the ground plane
		const layer = (lines: number[][], y: number, color: THREE.Color, opacity = 1) => {
			const v: number[] = [];
			for (const ln of lines) {
				let prev: THREE.Vector3 | null = null, prevIn = false;
				for (let i = 0; i + 1 < ln.length; i += 2) {
					const p = this.xyz(ln[i + 1], ln[i], 0), pin = inBox(p.x, p.z);
					if (prev && (pin || prevIn)) v.push(prev.x, y, prev.z, p.x, y, p.z);
					prev = p; prevIn = pin;
				}
			}
			if (!v.length) return;
			const mat = new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity });
			group.add(new THREE.LineSegments(lineGeom(v), mat));
		};
		layer(this.basemap.lakes, 0.008, col('--scene-lake'));
		layer(this.basemap.borders, 0.009, col('--scene-border'), 0.85);
		layer(this.basemap.coast, 0.01, col('--scene-coast'));

		// --- population centres: a dot and a label each; update() picks which are shown by zoom
		const cities: World['cities'] = [], cv: number[] = [];
		const cityCol = cssVar('--muted');
		for (const [name, lon, lat, pop] of this.basemap.cities ?? []) {
			const p = this.xyz(lat, lon, 0);
			if (!inBox(p.x, p.z)) continue;
			const big = pop >= 1_000_000;
			const label = this.#makeLabel(name, cityCol, big ? 13 : 11, big ? 700 : 500);
			label.center.set(-0.04, 0.5);
			label.position.set(p.x, 0.02, p.z);
			label.renderOrder = 8;
			group.add(label); labels.push(label);
			cities.push({ label, dot: cv.length / 3, pop });
			cv.push(p.x, 0.012, p.z);
		}
		const cityDots = new THREE.Points(lineGeom(cv), new THREE.PointsMaterial({ color: new THREE.Color(cityCol), size: 4, sizeAttenuation: false }));
		group.add(cityDots);

		// --- radio horizon under the balloon: filled disc, its edge, and the widest edge so far
		// These are geodesic circles, recomputed per frame: a scaled circle in this projection would
		// be off by up to a few percent this far from the projection centre.
		const circle = () => {
			const g = new THREE.BufferGeometry();
			g.setAttribute('position', new THREE.BufferAttribute(new Float32Array((CIRCLE_N + 1) * 3), 3));
			return g;
		};
		const discG = circle(); // vertex 0 is the centre, then CIRCLE_N rim points (fan)
		const fan: number[] = [];
		for (let i = 1; i <= CIRCLE_N; i++) fan.push(0, i, (i % CIRCLE_N) + 1);
		discG.setIndex(fan);
		const horizon = new THREE.Mesh(discG,
			new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.1, depthWrite: false, side: THREE.DoubleSide }));
		const horizonRing = new THREE.Line(circle(), new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85 }));
		const horizonMax = new THREE.Line(circle(), new THREE.LineDashedMaterial({ color: col('--scene-grid'), dashSize: 6, gapSize: 6, transparent: true, opacity: 0.9 }));
		for (const o of [horizon, horizonRing, horizonMax]) o.frustumCulled = false;
		group.add(horizon, horizonRing, horizonMax);

		// --- flight path: faint full path, solid "flown so far" path, and its ground shadow
		const pv: number[] = [];
		for (const p of replay.track) {
			const v = this.xyz(p.lat, p.lon, p.alt);
			pv.push(v.x, v.y, v.z);
		}
		const pathCol = col('--scene-path');
		group.add(new THREE.Line(lineGeom(pv), new THREE.LineBasicMaterial({ color: pathCol, transparent: true, opacity: 0.22 })));
		const done = new THREE.Line(lineGeom(pv), new THREE.LineBasicMaterial({ color: pathCol }));
		// The shadow is separate segments (2 vertices each) so the colour switches sharply between
		// climb, descent and level flight instead of fading across a segment.
		const trendCol: Record<Trend, THREE.Color> = { up: col('--scene-ascent'), down: col('--scene-descent'), level: col('--scene-shadow') };
		const sv: number[] = [], sc: number[] = [];
		const trends = segmentTrends(replay.track);
		trends.forEach((tr, i) => {
			const c = trendCol[tr];
			for (const j of [i, i + 1]) {
				sv.push(pv[j * 3], 0.02, pv[j * 3 + 2]);
				sc.push(c.r, c.g, c.b);
			}
		});
		const shadowG = lineGeom(sv);
		shadowG.setAttribute('color', new THREE.Float32BufferAttribute(sc, 3));
		const shadow = new THREE.LineSegments(shadowG, new THREE.LineBasicMaterial({ vertexColors: true }));
		group.add(done, shadow);

		// --- uplink markers on the path, coloured by SF
		const uv: number[] = [], uc: number[] = [];
		for (const u of replay.ups) {
			const v = this.xyz(u.lat!, u.lon!, u.alt!);
			uv.push(v.x, v.y, v.z); uc.push(...sfRgb(u.sf));
		}
		const upG = lineGeom(uv);
		upG.setAttribute('color', new THREE.Float32BufferAttribute(uc, 3));
		const upPts = new THREE.Points(upG, new THREE.PointsMaterial({ size: 5, sizeAttenuation: false, vertexColors: true }));
		group.add(upPts);

		// --- balloon, drop line to the ground, and reach ring (furthest gateway of the last uplink)
		const balloon = new THREE.Mesh(new THREE.SphereGeometry(unit * 1.1, 20, 14), new THREE.MeshBasicMaterial({ color: pathCol }));
		const drop = new THREE.Line(lineGeom([0, 0, 0, 0, 1, 0]),
			new THREE.LineDashedMaterial({ color: pathCol, dashSize: unit * 1.2, gapSize: unit * 1.2, transparent: true, opacity: 0.6 }));
		const ring = new THREE.Line(circle(), new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.7 }));
		ring.frustumCulled = false;
		group.add(balloon, drop, ring);

		// --- gateways
		const gw = new Map<string, GwHandle>();
		const idle = col('--gw-idle'), labelCol = cssVar('--ink');
		for (const g of replay.gws.values()) {
			const p = this.xyz(g.lat, g.lon, 0), h = unit * 3.2;
			const mast = new THREE.Mesh(new THREE.ConeGeometry(unit * 0.55, h, 10), new THREE.MeshBasicMaterial({ color: idle.clone() }));
			mast.position.set(p.x, h / 2, p.z);
			const pulse = new THREE.Mesh(new THREE.RingGeometry(0.8, 1, 40),
				new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false }));
			pulse.rotation.x = -Math.PI / 2;
			pulse.position.set(p.x, 0.04, p.z);
			const label = this.#makeLabel(g.id.replace(/@.*/, ''), labelCol, 12);
			label.position.set(p.x, h * 1.4, p.z);
			label.visible = false;
			group.add(mast, pulse, label);
			labels.push(label);
			gw.set(g.id, { g, mast, pulse, label, pos: new THREE.Vector3(p.x, h * 0.9, p.z), idle });
		}

		// --- links and pulses: preallocated for the worst case
		const total = replay.ups.reduce((n, u) => n + u.rx.length, 0);
		const maxSeg = Math.max(64, total + 16);
		const lg = new THREE.BufferGeometry();
		lg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(maxSeg * 6), 3));
		lg.setAttribute('rgba', new THREE.BufferAttribute(new Float32Array(maxSeg * 8), 4));
		const links = new THREE.LineSegments(lg, this.#linkMat);
		links.frustumCulled = false;
		const pg = new THREE.BufferGeometry();
		pg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_PULSES * 3), 3));
		pg.setAttribute('color', new THREE.BufferAttribute(new Float32Array(MAX_PULSES * 3), 3));
		const pulses = new THREE.Points(pg, new THREE.PointsMaterial({ size: 7, sizeAttenuation: false, vertexColors: true, depthTest: false }));
		pulses.frustumCulled = false;
		pulses.renderOrder = 5;
		group.add(links, pulses);

		this.#world = { group, gw, labels, unit, fspan, maxSeg, done, shadow, upPts, balloon, drop, ring, links, pulses,
			cities, cityDots, horizon, horizonRing, horizonMax, trendCol, trends };

		const cx = (tx0 + tx1) / 2, cz = (tz0 + tz1) / 2, hy = (replay.maxAlt / 1000) * exag, fs = fspan * 1.15;
		this.#home.target.set(cx, hy * 0.35, cz);
		this.#home.pos.set(cx - fs * 0.5, hy * 0.6 + fs * 0.55, cz + fs * 0.95);
		if (!keepCamera) {
			this.#tween = null;
			this.controls.target.copy(this.#home.target);
			this.camera.position.copy(this.#home.pos);
		}
		this.controls.maxDistance = span * 2.5;
		this.camera.near = fspan / 2000;
		this.camera.far = span * 8;
		this.camera.updateProjectionMatrix();
		this.#rescaleLabels();
	}

	/** Per-frame update of everything that depends on time. Returns the active receptions. */
	update(t: number, o: ViewOptions): Map<string, ActiveRx> {
		const W = this.#world, R = this.#replay, active = new Map<string, ActiveRx>();
		if (!W || !R) return active;
		const ti = upperBound(R.track, t);
		W.done.geometry.setDrawRange(0, Math.max(1, ti));
		W.shadow.geometry.setDrawRange(0, 2 * Math.max(0, ti - 1));
		const p = trackAt(R.track, t) ?? { lat: R.origin.lat0, lon: R.origin.lon0, alt: 0 };
		const bp = this.xyz(p.lat, p.lon, p.alt);
		W.balloon.position.copy(bp);
		const dp = W.drop.geometry.attributes.position as THREE.BufferAttribute;
		dp.setXYZ(0, bp.x, 0, bp.z); dp.setXYZ(1, bp.x, bp.y, bp.z); dp.needsUpdate = true;
		W.drop.computeLineDistances();
		W.drop.geometry.computeBoundingSphere();

		// radio horizon: grows on the way up, shrinks on the way down
		const hz = radioHorizonKm(p.alt);
		W.horizon.visible = W.horizonRing.visible = W.horizonMax.visible = o.horizon;
		if (o.horizon) {
			const tc = W.trendCol[W.trends[Math.min(Math.max(0, ti - 1), W.trends.length - 1)] ?? 'level'];
			this.#geoCircle(W.horizonRing.geometry, p.lat, p.lon, hz, 0.016, 0);
			W.horizon.geometry.attributes.position.array.set(W.horizonRing.geometry.attributes.position.array.subarray(0, CIRCLE_N * 3), 3);
			W.horizon.geometry.attributes.position.setXYZ(0, bp.x, 0.015, bp.z);
			W.horizon.geometry.attributes.position.needsUpdate = true;
			W.horizon.material.color.copy(tc);
			W.horizonRing.material.color.copy(tc);
			// widest horizon so far, around the point where it was reached
			let best = 0, bi = -1;
			for (let i = 0; i < ti; i++) if (R.track[i].alt > best) { best = R.track[i].alt; bi = i; }
			const mr = radioHorizonKm(best);
			if (bi >= 0 && mr > hz + 1) {
				this.#geoCircle(W.horizonMax.geometry, R.track[bi].lat, R.track[bi].lon, mr, 0.016, 0);
				W.horizonMax.computeLineDistances();
			} else W.horizonMax.visible = false;
		}

		// city labels: big cities always, smaller ones as the camera gets closer
		const camD = this.camera.position.distanceTo(this.controls.target) / W.fspan;
		const minPop = CITY_TIERS.find(([, d]) => camD <= d)![0];
		W.cityDots.visible = o.cities;
		// cities are sorted by population, so the shown ones are the first `shown` dots
		let shown = 0;
		for (const c of W.cities) {
			c.label.visible = o.cities && c.pop >= minPop;
			if (c.label.visible) shown = c.dot + 1;
		}
		W.cityDots.geometry.setDrawRange(0, shown);

		const k = upperBound(R.ups, t);
		W.upPts.geometry.setDrawRange(0, k);
		const last = k ? R.ups[k - 1] : null;

		if (last?.maxGd) {
			W.ring.visible = true;
			if (W.ring.userData.up !== last) {
				this.#geoCircle(W.ring.geometry, last.lat!, last.lon!, last.maxGd, 0.03, 0);
				W.ring.userData.up = last;
			}
			W.ring.material.color.setRGB(...sfRgb(last.sf));
		} else W.ring.visible = false;

		// links: one segment per reception in the trail window, newest brightest
		let from = k - 1;
		if (o.trail === 'recent') from = lowerBound(R.ups, t - RECENT_MS);
		else if (o.trail === 'all') from = 0;
		const pos = W.links.geometry.attributes.position.array as Float32Array;
		const rgba = W.links.geometry.attributes.rgba.array as Float32Array;
		const ppos = W.pulses.geometry.attributes.position.array as Float32Array;
		const pcol = W.pulses.geometry.attributes.color.array as Float32Array;
		let n = 0, np = 0;
		if (last) for (let i = Math.max(0, from); i < k; i++) {
			const u = R.ups[i], age = t - u.t, isLast = i === k - 1;
			const a = o.trail === 'latest' ? 0.95 : isLast ? 0.95 : o.trail === 'recent' ? 0.15 + 0.55 * (1 - age / RECENT_MS) : 0.12;
			const up = this.xyz(u.lat!, u.lon!, u.alt!);
			const realAge = age / o.speed / 1000; // seconds of wall-clock time since the uplink
			for (const r of u.rx) {
				const G = W.gw.get(r.gw);
				if (!G || n >= W.maxSeg) continue;
				const c = metricRgb(o.colorBy, r, u.sf);
				pos.set([up.x, up.y, up.z, G.pos.x, G.pos.y, G.pos.z], n * 6);
				rgba.set([c[0], c[1], c[2], a, c[0], c[1], c[2], a * 0.75], n * 8);
				n++;
				if (isLast) active.set(r.gw, { r, sf: u.sf });
				if (!o.reduceMotion && o.playing && realAge < 0.9 && np < MAX_PULSES) {
					const f = realAge / 0.9;
					ppos.set([up.x + (G.pos.x - up.x) * f, up.y + (G.pos.y - up.y) * f, up.z + (G.pos.z - up.z) * f], np * 3);
					pcol.set(c, np * 3);
					np++;
				}
			}
		}
		W.links.geometry.setDrawRange(0, n * 2);
		W.links.geometry.attributes.position.needsUpdate = true;
		W.links.geometry.attributes.rgba.needsUpdate = true;
		W.pulses.geometry.setDrawRange(0, np);
		W.pulses.geometry.attributes.position.needsUpdate = true;
		W.pulses.geometry.attributes.color.needsUpdate = true;

		// gateways: colour from history, enlarge and pulse when the latest uplink reached them
		for (const G of W.gw.values()) {
			const c = gatewayRgb(G.g, t, o.colorBy);
			if (c) G.mast.material.color.setRGB(...c);
			else G.mast.material.color.copy(G.idle);
			const act = active.get(G.g.id);
			G.label.visible = o.labels && (!!act || (!!c && o.trail === 'all'));
			G.label.material.opacity = act ? 1 : 0.55;
			const ra = act && last ? (t - last.t) / o.speed / 1000 : 99;
			if (act && !o.reduceMotion && ra < 1.6) {
				const f = ra / 1.6, s = W.unit * (2 + 7 * f);
				G.pulse.material.opacity = 0.8 * (1 - f);
				G.pulse.scale.set(s, s, s);
				G.pulse.material.color.setRGB(...metricRgb(o.colorBy, act.r, last!.sf));
			} else G.pulse.material.opacity = 0;
			G.mast.scale.setScalar(act ? 1.35 : 1);
		}

		if (o.follow && !this.#tween) {
			const d = bp.clone().sub(this.controls.target).multiplyScalar(0.08);
			this.controls.target.add(d);
			this.camera.position.add(d);
		}
		return active;
	}

	render() {
		if (this.#lost) return;
		if (this.#tween) {
			const f = Math.min(1, (performance.now() - this.#tween.t0) / 700), e = f * f * (3 - 2 * f);
			this.controls.target.lerpVectors(this.#tween.fromT, this.#home.target, e);
			this.camera.position.lerpVectors(this.#tween.fromP, this.#home.pos, e);
			if (f >= 1) this.#tween = null;
		}
		this.controls.update();
		this.renderer.render(this.scene, this.camera);
	}

	resize(w: number, h: number) {
		if (!w || !h) return;
		this.#height = h;
		this.renderer.setSize(w, h, false);
		this.camera.aspect = w / h;
		this.camera.updateProjectionMatrix();
		this.#rescaleLabels();
	}

	/** Write a closed geodesic circle of radius rKm around (lat, lon) into g, starting at vertex `from`. */
	#geoCircle(g: THREE.BufferGeometry, lat: number, lon: number, rKm: number, y: number, from: number) {
		const a = g.attributes.position as THREE.BufferAttribute;
		for (let i = 0; i <= CIRCLE_N; i++) {
			const [la, lo] = destination(lat, lon, (i / CIRCLE_N) * Math.PI * 2, rKm);
			const [x, yN] = this.#proj!.forward(la, lo);
			a.setXYZ(from + i, x, y, -yN);
		}
		a.needsUpdate = true;
	}

	/** Fly back to the framing of the whole flight. */
	recenter() {
		this.#tween = { t0: performance.now(), fromT: this.controls.target.clone(), fromP: this.camera.position.clone() };
	}

	/** True when the balloon is off screen or the camera has wandered far from the flight. */
	get outOfView(): boolean {
		const W = this.#world;
		if (!W || this.#tween) return false;
		const n = this.#ndc.copy(W.balloon.position).project(this.camera);
		const far = this.camera.position.distanceTo(this.controls.target) > this.#home.pos.distanceTo(this.#home.target) * 3;
		return far || n.z > 1 || Math.abs(n.x) > 1 || Math.abs(n.y) > 1;
	}

	/** Centre the view on a gateway, keeping the camera's offset. */
	focusGateway(id: string) {
		const G = this.#world?.gw.get(id);
		if (!G) return;
		const d = G.pos.clone().sub(this.controls.target);
		this.controls.target.add(d);
		this.camera.position.add(d);
	}

	dispose() {
		this.canvas.removeEventListener('webglcontextlost', this.#onLost);
		this.canvas.removeEventListener('webglcontextrestored', this.#onRestored);
		if (this.#world) this.#dispose(this.#world.group);
		this.#linkMat.dispose();
		this.controls.dispose();
		this.renderer.dispose();
	}

	#makeLabel(text: string, color: string, px = 13, weight = 600): THREE.Sprite {
		const c = document.createElement('canvas'), ctx = c.getContext('2d')!, dpr = 2;
		ctx.font = `${weight} ${px * dpr}px ${LABEL_FONT}`;
		const w = Math.ceil(ctx.measureText(text).width) + 10 * dpr, h = (px + 8) * dpr;
		c.width = w; c.height = h;
		ctx.font = `${weight} ${px * dpr}px ${LABEL_FONT}`;
		ctx.textBaseline = 'middle';
		ctx.fillStyle = color;
		ctx.fillText(text, 5 * dpr, h / 2);
		const tex = new THREE.CanvasTexture(c);
		tex.minFilter = THREE.LinearFilter;
		const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true, sizeAttenuation: false }));
		sp.renderOrder = 10;
		sp.userData = { ratio: w / h, hpx: h / dpr };
		return sp;
	}

	/** Keep labels a constant size in pixels. */
	#rescaleLabels() {
		if (!this.#world) return;
		const k = Math.tan((this.camera.fov * Math.PI) / 360) * 2;
		for (const lb of this.#world.labels) {
			const h = (lb.userData.hpx / this.#height) * k;
			lb.scale.set(h * lb.userData.ratio, h, 1);
		}
	}

	#dispose(g: THREE.Object3D) {
		g.traverse((o) => {
			const m = o as THREE.Mesh;
			m.geometry?.dispose();
			const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
			for (const mat of mats) {
				(mat as THREE.SpriteMaterial).map?.dispose();
				if (mat !== this.#linkMat) mat.dispose();
			}
		});
	}
}
