/**
 * The three.js view. buildWorld() creates static geometry for a replay (ground, graticule,
 * basemap, path, gateways) plus preallocated buffers for links and pulses; update() rewrites only
 * those buffers and a few transforms per frame, so playback allocates nothing.
 *
 * Scene units are km: x east, z south (three.js is y-up), y = altitude in km × height exaggeration.
 */
import * as THREE from 'three';
import { MapControls } from 'three/examples/jsm/controls/MapControls.js';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { lowerBound, trackAt, upperBound } from '#lib/data/search.ts';
import { segmentTrends, type Trend } from '#lib/data/trend.ts';
import type { Gateway, Replay } from '#lib/data/types.ts';
import { azimuthalEquidistant, bearing, destination, radioHorizonKm, type Projection } from '#lib/geo/projection.ts';
import type { ActiveRx, AnnotationId, Settings, Trail } from '#lib/player.svelte.ts';
import { cssVar, fmtAlt, fmtKm, metricRgb, sfRgb, valueRgb, type ColorBy, type Rgb } from '#lib/style.ts';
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
	s: Settings;
	/** Show only this gateway and its links. */
	solo: string | null;
}

/** Label on one of the circles, anchored at a bearing from the circle's centre. */
export interface Annotation {
	/** A circle label (draggable along its circle) or the label on a soloed gateway's link (fixed at its midpoint). */
	id: AnnotationId | 'link';
	text: string;
	lat: number;
	lon: number;
	/** Point on the circle where the label sits. */
	pos: THREE.Vector3;
}

interface GwHandle {
	g: Gateway;
	mast: THREE.Mesh<THREE.ConeGeometry, THREE.MeshBasicMaterial>;
	pulse: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
	label: THREE.Sprite;
	/** Ground position; masts stand on it. */
	base: THREE.Vector3;
	/** Top of the mast, where links end. Its height follows the on-screen icon size. */
	pos: THREE.Vector3;
	/** Mast height in km this frame. */
	h: number;
	idle: THREE.Color;
}

interface World {
	group: THREE.Group;
	gw: Map<string, GwHandle>;
	labels: THREE.Sprite[];
	unit: number;
	fspan: number;
	maxSeg: number;
	/** Flight path so far and its ground shadow: "fat" lines, so they can be wider than 1 px. */
	done: Line2;
	shadow: LineSegments2;
	/** Faint full path, path so far (flight line), ground track: widths follow the settings and canvas size. */
	fatMats: [full: LineMaterial, done: LineMaterial, track: LineMaterial];
	full: Line2;
	upPts: THREE.Points;
	balloon: THREE.Mesh;
	drop: THREE.Line<THREE.BufferGeometry, THREE.LineDashedMaterial>;
	ring: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>;
	links: THREE.LineSegments;
	/** Links to a soloed gateway, drawn thick so a single reception reads in print. */
	soloLinks: LineSegments2;
	pulses: THREE.Points;
	/** Largest first; `dot` is the index of its point in cityDots. */
	cities: { label: THREE.Sprite; dot: number; pop: number }[];
	cityDots: THREE.Points;
	horizon: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
	horizonRing: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>;
	horizonMax: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>;
	trendCol: Record<Trend, THREE.Color>;
	trends: Trend[];
	layers: Record<'coast' | 'borders' | 'lakes' | 'grid', THREE.Object3D[]>;
}

/** Icon sizes in CSS pixels at icon scale 1; icons keep this size on screen at any zoom. */
const MAST_PX = 20, BALLOON_PX = 7, PULSE_PX = 9;

/** With "fewer towns when zoomed out": smallest population labelled within maxDist flight spans. */
const CITY_TIERS: [pop: number, maxDist: number][] = [[50_000, 1.8], [250_000, 4], [1_000_000, Infinity]];

const MAX_PULSES = 256;
/** Vertices per geodesic circle (horizon, reach ring). */
const CIRCLE_N = 180;
const LABEL_FONT = '"Barlow Semi Condensed", "Arial Narrow", sans-serif';
/** Theme font for labels (--scene-font, e.g. serif in the paper theme), read at build time. */
let labelFont = LABEL_FONT;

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
	#width = 800;
	#lost = false;
	/** The framing set by build(); re-centre flies back to it. */
	#home = { target: new THREE.Vector3(), pos: new THREE.Vector3() };
	#tween: { t0: number; fromT: THREE.Vector3; fromP: THREE.Vector3; toT: THREE.Vector3; toP: THREE.Vector3 } | null = null;
	/** Device pixels per CSS pixel for icon and label sizes; raised while exporting a print image. */
	#cssScale = 1;
	/** Image aspect the camera was framed for by fitGateways, until the user moves the camera. */
	#framedFor: number | null = null;
	#lastSettings: Settings | null = null;
	#soloLinkCss = '#000';
	#lastTi = 0;
	/** Segments of the highlighted (solo) links in the last update, for placing the legend clear of them. */
	#soloSegs: [THREE.Vector3, THREE.Vector3][] = [];
	#ndc = new THREE.Vector3();
	#labelScale = 1;
	#flat = false;
	#ray = new THREE.Raycaster();
	#ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
	/** Circle labels of the last update(); the view positions them on screen. */
	annotations: Annotation[] = [];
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
		this.controls.addEventListener('start', () => (this.#framedFor = null)); // the user moved the camera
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
		labelFont = cssVar('--scene-font') || LABEL_FONT;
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
			new THREE.MeshBasicMaterial({ color: col('--scene-sea'), depthWrite: false }));
		ground.renderOrder = -3;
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
		const gv: number[] = [], grid: THREE.Object3D[] = [];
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
			group.add(lb); labels.push(lb); grid.push(lb);
		}
		for (let la = Math.ceil(latA / stepLat) * stepLat; la <= latB; la += stepLat) {
			const inside = sampleLine((f) => [la, lonA + (lonB - lonA) * f], 60);
			if (!inside.length) continue;
			const west = inside.reduce((a, b) => (b.x < a.x ? b : a));
			const lb = this.#makeLabel(fmtDeg(la, stepLat) + '°N', gridCol, 11);
			lb.position.set(x0 - unit * 6, 0, west.z);
			group.add(lb); labels.push(lb); grid.push(lb);
		}
		// faint, and drawn before coast and borders so it never reads as one of them
		const gridLines = new THREE.LineSegments(lineGeom(gv), new THREE.LineBasicMaterial({ color: col('--scene-grid'), transparent: true, opacity: 0.6, depthWrite: false }));
		gridLines.renderOrder = -1;
		group.add(gridLines); grid.push(gridLines);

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
			if (!v.length) return [];
			const obj = new THREE.LineSegments(lineGeom(v), new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity }));
			group.add(obj);
			return [obj];
		};
		// filled land on the sea-coloured ground, then lakes cut out in sea colour; the coastline is the
		// edge between the two, and borders are lighter so they never look like coast
		const fill = (polys: number[][][] | undefined, y: number, color: THREE.Color, order: number) => {
			const pos: number[] = [], idx: number[] = [];
			for (const rings of polys ?? []) {
				const pts = rings.map((r) => {
					const out: THREE.Vector2[] = [];
					for (let i = 0; i + 1 < r.length; i += 2) { const v = this.xyz(r[i + 1], r[i], 0); out.push(new THREE.Vector2(v.x, v.z)); }
					return out;
				});
				const base = pos.length / 3;
				for (const f of THREE.ShapeUtils.triangulateShape(pts[0], pts.slice(1))) idx.push(base + f[0], base + f[1], base + f[2]);
				for (const p of pts.flat()) pos.push(p.x, y, p.y);
			}
			const g = lineGeom(pos);
			g.setIndex(idx);
			const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color, depthWrite: false, side: THREE.DoubleSide }));
			m.renderOrder = order;
			group.add(m);
			return m;
		};
		fill(this.basemap.land, 0.001, col('--scene-land'), -2);
		const lakeOutlines = (this.basemap.lakeAreas ?? []).flatMap((rings) => rings.map((r) => [...r, r[0], r[1]]));
		const layers: World['layers'] = {
			grid,
			lakes: [fill(this.basemap.lakeAreas, 0.002, col('--scene-sea'), -1), ...layer(lakeOutlines, 0.008, col('--scene-lake'), 0.7)],
			borders: layer(this.basemap.borders, 0.009, col('--scene-border'), 0.75),
			coast: layer(this.basemap.coast, 0.01, col('--scene-coast'))
		};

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
		const fullMat = new LineMaterial({ color: pathCol.getHex(), transparent: true, opacity: 0.22 });
		const doneMat = new LineMaterial({ color: pathCol.getHex() });
		// ground track dashed, flight line solid, so the two stay distinct where they overlap (top-down, 2D)
		const shadowMat = new LineMaterial({ vertexColors: true, dashed: true });
		const fatMats: World['fatMats'] = [fullMat, doneMat, shadowMat];
		const fullG = new LineGeometry(), doneG = new LineGeometry();
		fullG.setPositions(pv); doneG.setPositions(pv);
		const done = new Line2(doneG, doneMat), full = new Line2(fullG, fullMat);
		group.add(full);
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
		const shadowG = new LineSegmentsGeometry();
		shadowG.setPositions(sv);
		shadowG.setColors(sc);
		const shadow = new LineSegments2(shadowG, shadowMat);
		shadow.computeLineDistances();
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
		const balloon = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 14), new THREE.MeshBasicMaterial({ color: pathCol }));
		const drop = new THREE.Line(lineGeom([0, 0, 0, 0, 1, 0]),
			new THREE.LineDashedMaterial({ color: pathCol, dashSize: unit * 1.2, gapSize: unit * 1.2, transparent: true, opacity: 0.6 }));
		const ring = new THREE.Line(circle(), new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.7 }));
		ring.frustumCulled = false;
		group.add(balloon, drop, ring);

		// --- gateways
		const gw = new Map<string, GwHandle>();
		const idle = col('--gw-idle'), labelCol = cssVar('--ink');
		const mastGeom = new THREE.ConeGeometry(0.17, 1, 10).translate(0, 0.5, 0);
		for (const g of replay.gws.values()) {
			const p = this.xyz(g.lat, g.lon, 0), h = unit * 3.2;
			// unit-height cone with its base at the origin; update() scales it to a fixed pixel size
			const mast = new THREE.Mesh(mastGeom, new THREE.MeshBasicMaterial({ color: idle.clone() }));
			mast.position.set(p.x, 0, p.z);
			const pulse = new THREE.Mesh(new THREE.RingGeometry(0.8, 1, 40),
				new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false }));
			pulse.rotation.x = -Math.PI / 2;
			pulse.position.set(p.x, 0.04, p.z);
			const label = this.#makeLabel(g.id.replace(/@.*/, ''), labelCol, 12);
			label.position.set(p.x, h * 1.4, p.z);
			label.visible = false;
			group.add(mast, pulse, label);
			labels.push(label);
			gw.set(g.id, { g, mast, pulse, label, base: new THREE.Vector3(p.x, 0, p.z), pos: new THREE.Vector3(p.x, h * 0.9, p.z), h, idle });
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
		const soloLinks = new LineSegments2(new LineSegmentsGeometry(), new LineMaterial({ vertexColors: true }));
		soloLinks.frustumCulled = false;
		soloLinks.renderOrder = 4;
		group.add(links, pulses, soloLinks);

		this.#world = { group, gw, labels, unit, fspan, maxSeg, done, shadow, upPts, balloon, drop, ring, links, pulses,
			cities, cityDots, horizon, horizonRing, horizonMax, trendCol, trends, layers, fatMats, full, soloLinks };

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
		const S = o.s;
		this.#lastSettings = S;
		// Label culling and icon sizes project through the camera; its matrices are otherwise only
		// refreshed at render time, which is too late right after the camera was moved (fit, export).
		this.camera.updateMatrixWorld();
		if (S.labelScale !== this.#labelScale) { this.#labelScale = S.labelScale; this.#rescaleLabels(); }
		for (const [k, objs] of Object.entries(W.layers)) {
			const on = k === 'grid' ? S.showGrid : k === 'coast' ? S.showCoast : k === 'borders' ? S.showBorders : S.showLakes;
			for (const ob of objs) ob.visible = on;
		}
		// km per CSS pixel at distance 1 from the camera, times the icon scale
		const px = (S.iconScale * 2 * Math.tan((this.camera.fov * Math.PI) / 360)) / (this.#height / this.#cssScale);
		// ground-track dashes: about 8 px on, 5 px off at the view centre, at any zoom
		const kmPx = (px / S.iconScale) * this.camera.position.distanceTo(this.controls.target);
		W.fatMats[2].dashSize = 8 * kmPx * Math.max(1, S.trackWidth / 2);
		W.fatMats[2].gapSize = 5 * kmPx * Math.max(1, S.trackWidth / 2);
		for (const G of W.gw.values()) {
			G.h = MAST_PX * px * this.camera.position.distanceTo(G.base);
			G.pos.y = G.h * 0.9;
			G.label.position.y = G.h * 1.4;
		}
		const ti = upperBound(R.track, t);
		this.#lastTi = ti;
		// fat lines draw one instance per segment
		W.done.geometry.instanceCount = Math.max(0, ti - 1);
		W.shadow.geometry.instanceCount = Math.max(0, ti - 1);
		const [fullMat, doneMat, trackMat] = W.fatMats;
		for (const m of W.fatMats) m.resolution.set(this.#width, this.#height);
		fullMat.linewidth = doneMat.linewidth = S.pathWidth * this.#cssScale;
		trackMat.linewidth = S.trackWidth * this.#cssScale;
		// Looking straight down (2D, top-down, fitted figures) the flight line lies on the ground track,
		// so only the ground track is drawn there.
		const down = this.camera.getWorldDirection(new THREE.Vector3()).y < -0.97;
		W.full.visible = W.done.visible = S.showFlightLine && !this.#flat && !down;
		W.shadow.visible = S.showGroundTrack;
		const p = trackAt(R.track, t) ?? { lat: R.origin.lat0, lon: R.origin.lon0, alt: 0 };
		const bp = this.xyz(p.lat, p.lon, p.alt);
		W.balloon.position.copy(bp);
		W.balloon.scale.setScalar(BALLOON_PX * px * this.camera.position.distanceTo(bp));
		const dp = W.drop.geometry.attributes.position as THREE.BufferAttribute;
		dp.setXYZ(0, bp.x, 0, bp.z); dp.setXYZ(1, bp.x, bp.y, bp.z); dp.needsUpdate = true;
		W.drop.computeLineDistances();
		W.drop.geometry.computeBoundingSphere();

		// radio horizon: grows on the way up, shrinks on the way down
		const hz = radioHorizonKm(p.alt, S.rxHeightM, S.kFactor);
		W.horizon.visible = W.horizonRing.visible = o.horizon;
		W.horizonMax.visible = o.horizon && S.horizonMax;
		W.horizon.material.opacity = S.horizonOpacity;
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
			const mr = radioHorizonKm(best, S.rxHeightM, S.kFactor);
			if (!S.horizonMax) { /* hidden */ } else if (bi >= 0 && mr > hz + 1) {
				this.#geoCircle(W.horizonMax.geometry, R.track[bi].lat, R.track[bi].lon, mr, 0.016, 0);
				W.horizonMax.computeLineDistances();
			} else W.horizonMax.visible = false;
		}
		const annos: Annotation[] = [];
		const anno = (id: AnnotationId, text: string, lat: number, lon: number, rKm: number) => {
			const [la, lo] = destination(lat, lon, (S.annoBearing[id] * Math.PI) / 180, rKm);
			annos.push({ id, text, lat, lon, pos: this.xyz(la, lo, 0).setY(0.02) });
		};
		if (o.horizon && S.annotate) {
			anno('horizon', `Radio horizon ${fmtKm(hz)}`, p.lat, p.lon, hz);
			if (W.horizonMax.visible) {
				let best = 0, bi = 0;
				for (let i = 0; i < ti; i++) if (R.track[i].alt > best) { best = R.track[i].alt; bi = i; }
				anno('max', `Widest horizon ${fmtKm(radioHorizonKm(best, S.rxHeightM, S.kFactor))} (at ${fmtAlt(best)})`,
					R.track[bi].lat, R.track[bi].lon, radioHorizonKm(best, S.rxHeightM, S.kFactor));
			}
		}

		// city labels: big cities always, smaller ones as the camera gets closer
		const camD = this.camera.position.distanceTo(this.controls.target) / W.fspan;
		const minPop = Math.max(S.cityMinPop, S.cityZoom ? CITY_TIERS.find(([, d]) => camD <= d)![0] : 0);
		W.cityDots.visible = o.cities;
		// Cities are sorted by population, so the candidates are the first `shown` dots. Labels are placed
		// largest first and skipped where they would overlap one already placed, so they never pile up.
		let shown = 0;
		const cw = this.#width / this.#cssScale, ch = this.#height / this.#cssScale, boxes: number[] = [], v = this.#ndc;
		for (const c of W.cities) {
			c.label.visible = false;
			if (!o.cities || c.pop < minPop) continue;
			shown = c.dot + 1;
			v.copy(c.label.position).project(this.camera);
			if (v.z > 1 || Math.abs(v.x) > 1.05 || Math.abs(v.y) > 1.05) continue;
			const lh = c.label.userData.hpx * this.#labelScale, lw = lh * c.label.userData.ratio;
			const x0 = ((v.x + 1) / 2) * cw - 3, y0 = ((1 - v.y) / 2) * ch - lh / 2, x1 = x0 + lw + 3, y1 = y0 + lh;
			let free = true;
			for (let i = 0; i < boxes.length && free; i += 4) free = x1 < boxes[i] || x0 > boxes[i + 2] || y1 < boxes[i + 1] || y0 > boxes[i + 3];
			if (!free) continue;
			boxes.push(x0, y0, x1, y1);
			c.label.visible = true;
		}
		W.cityDots.geometry.setDrawRange(0, shown);

		const k = upperBound(R.ups, t);
		W.upPts.geometry.setDrawRange(0, k);
		const last = k ? R.ups[k - 1] : null;

		if (last?.maxGd) {
			W.ring.visible = true;
			// while soloing, the link label gives the distance instead, so the two don't compete
			if (S.annotate && !o.solo) anno('reach', `Furthest gateway ${fmtKm(last.maxGd)}`, last.lat!, last.lon!, last.maxGd);
			if (W.ring.userData.up !== last) {
				this.#geoCircle(W.ring.geometry, last.lat!, last.lon!, last.maxGd, 0.03, 0);
				W.ring.userData.up = last;
			}
			W.ring.material.color.setRGB(...sfRgb(last.sf));
		} else W.ring.visible = false;
		this.annotations = annos;

		// links: one segment per reception in the trail window, newest brightest
		let from = k - 1;
		const recentMs = S.recentMin * 60_000;
		if (o.trail === 'recent') from = lowerBound(R.ups, t - recentMs);
		else if (o.trail === 'all') from = 0;
		const pos = W.links.geometry.attributes.position.array as Float32Array;
		const rgba = W.links.geometry.attributes.rgba.array as Float32Array;
		const ppos = W.pulses.geometry.attributes.position.array as Float32Array;
		const pcol = W.pulses.geometry.attributes.color.array as Float32Array;
		let n = 0, np = 0;
		if (last) for (let i = Math.max(0, from); i < k; i++) {
			const u = R.ups[i], age = t - u.t, isLast = i === k - 1;
			const a = o.trail === 'latest' ? 0.95 : isLast ? 0.95 : o.trail === 'recent' ? 0.15 + 0.55 * (1 - age / recentMs) : 0.12;
			const up = this.xyz(u.lat!, u.lon!, u.alt!);
			const realAge = age / o.speed / 1000; // seconds of wall-clock time since the uplink
			for (const r of u.rx) {
				const G = W.gw.get(r.gw);
				if (!G || n >= W.maxSeg || (o.solo && r.gw !== o.solo)) continue;
				const c = metricRgb(o.colorBy, r, u.sf);
				pos.set([up.x, up.y, up.z, G.pos.x, G.pos.y, G.pos.z], n * 6);
				rgba.set([c[0], c[1], c[2], a, c[0], c[1], c[2], a * 0.75], n * 8);
				n++;
				if (isLast) active.set(r.gw, { r, sf: u.sf });
				if (isLast && o.solo && S.annotate) {
					annos.push({ id: 'link', text: fmtKm(r.gd), lat: u.lat!, lon: u.lon!,
						pos: up.clone().lerp(G.pos, 0.5) });
				}
				if (!o.reduceMotion && o.playing && realAge < 0.9 && np < MAX_PULSES) {
					const f = realAge / 0.9;
					ppos.set([up.x + (G.pos.x - up.x) * f, up.y + (G.pos.y - up.y) * f, up.z + (G.pos.z - up.z) * f], np * 3);
					pcol.set(c, np * 3);
					np++;
				}
			}
		}
		// solo: the same links again as thick lines (rebuilt per frame, but only a handful of segments)
		W.soloLinks.visible = !!o.solo && n > 0;
		if (W.soloLinks.visible) {
			const g = new LineSegmentsGeometry();
			g.setPositions(pos.subarray(0, n * 6));
			this.#soloSegs = [];
			for (let i = 0; i < n; i++) this.#soloSegs.push([new THREE.Vector3().fromArray(pos, i * 6), new THREE.Vector3().fromArray(pos, i * 6 + 3)]);
			const col: number[] = [];
			for (let i = 0; i < n * 2; i++) col.push(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]);
			g.setColors(col);
			this.#soloLinkCss = '#' + new THREE.Color(col[0], col[1], col[2]).getHexString();
			W.soloLinks.geometry.dispose();
			W.soloLinks.geometry = g;
			W.soloLinks.material.resolution.set(this.#width, this.#height);
			W.soloLinks.material.linewidth = S.linkWidth * this.#cssScale;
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
			const solo = G.g.id === o.solo;
			const shown = o.solo ? solo : S.gateways === 'all' || (S.gateways === 'heard' ? G.g.total > 0 : !!c);
			G.mast.visible = shown;
			G.label.visible = shown && o.labels && (solo || !!act || (!!c && o.trail === 'all'));
			G.label.material.opacity = act ? 1 : 0.55;
			const ra = act && last ? (t - last.t) / o.speed / 1000 : 99;
			if (act && !o.reduceMotion && ra < 1.6) {
				const f = ra / 1.6, s = PULSE_PX * px * this.camera.position.distanceTo(G.base) * (1 + 3.5 * f);
				G.pulse.material.opacity = 0.8 * (1 - f);
				G.pulse.scale.set(s, s, s);
				G.pulse.material.color.setRGB(...metricRgb(o.colorBy, act.r, last!.sf));
			} else G.pulse.material.opacity = 0;
			// Seen from straight above a cone is a smeared teardrop in perspective: draw it as a flat dot.
			const k = G.h * (act ? 1.35 : 1);
			if (down) G.mast.scale.set(k * 1.6, k * 0.02, k * 1.6);
			else G.mast.scale.setScalar(k);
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
			this.controls.target.lerpVectors(this.#tween.fromT, this.#tween.toT, e);
			this.camera.position.lerpVectors(this.#tween.fromP, this.#tween.toP, e);
			if (f >= 1) this.#tween = null;
		}
		this.controls.update();
		this.renderer.render(this.scene, this.camera);
	}

	resize(w: number, h: number) {
		if (!w || !h) return;
		this.#height = h;
		this.#width = w;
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
		if (this.#flat) {
			const t = this.#home.target.clone().setY(0), d = this.#home.pos.distanceTo(this.#home.target);
			this.#flyTo(t, new THREE.Vector3(t.x, d, t.z + d * 1e-6));
		} else this.#flyTo(this.#home.target, this.#home.pos);
	}

	/**
	 * Flat 2D map: the camera looks straight down with north up and cannot tilt or turn. The caller
	 * also rebuilds with a near-zero height exaggeration, so everything lies on the map plane and the
	 * whole image has one ground scale.
	 */
	setFlat(on: boolean) {
		if (on === this.#flat) return;
		this.#flat = on;
		this.#tween = null;
		this.#framedFor = null;
		const c = this.controls;
		c.enableRotate = !on;
		c.minPolarAngle = 0;
		c.maxPolarAngle = on ? 0 : Math.PI * 0.495;
		if (on) {
			const t = c.target.setY(0), d = this.camera.position.distanceTo(t);
			this.camera.position.set(t.x, d, t.z + d * 1e-6);
		} else this.recenter();
		c.update();
	}

	/** Latitude/longitude on the map under a point of the canvas (NDC, -1..1), or null above the horizon. */
	groundLatLon(ndcX: number, ndcY: number): [lat: number, lon: number] | null {
		this.#ray.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera);
		const hit = this.#ray.ray.intersectPlane(this.#ground, new THREE.Vector3());
		return hit && this.#proj ? this.#proj.inverse(hit.x, -hit.z) : null;
	}

	/** Bearing in degrees from an annotation's circle centre to a map point. */
	static bearingDeg(a: { lat: number; lon: number }, lat: number, lon: number): number {
		return ((bearing(a.lat, a.lon, lat, lon) * 180) / Math.PI + 360) % 360;
	}

	/**
	 * Top-down view that frames every gateway currently shown (respecting solo and the gateway filter)
	 * plus the flight track with 4 % padding on each side, for an image of the given aspect
	 * (width / height). Without an aspect it uses the gateways' own, so the crop is tight on all sides,
	 * and returns it.
	 */
	fitGateways(aspect?: number): number {
		const W = this.#world, R = this.#replay;
		if (!W || !R) return aspect ?? 1;
		const b = new THREE.Box3();
		for (const G of W.gw.values()) if (G.mast.visible) b.expandByPoint(G.base);
		for (const p of R.track) b.expandByPoint(this.xyz(p.lat, p.lon, 0));
		const c = b.getCenter(new THREE.Vector3()).setY(0), sz = b.getSize(new THREE.Vector3());
		const a = aspect ?? Math.min(4, Math.max(0.5, sz.x / Math.max(sz.z, 1e-3)));
		const tan = Math.tan((this.camera.fov * Math.PI) / 360), pad = 1 / (1 - 2 * 0.04);
		const h = (Math.max(sz.z / 2, sz.x / 2 / a) * pad) / tan;
		this.#tween = null;
		this.controls.target.copy(c);
		this.camera.position.set(c.x, h, c.z + h * 1e-6);
		this.controls.update();
		this.#framedFor = a;
		return a;
	}

	/**
	 * The reception with the greatest ground distance in the whole flight: which uplink, which gateway,
	 * and how far. Only gateways with a known location count.
	 */
	farthestReception(): { t: number; gw: string; km: number; sf: number | null; bearingDeg: number } | null {
		const R = this.#replay;
		let best: { t: number; gw: string; km: number; sf: number | null; bearingDeg: number } | null = null;
		for (const u of R?.ups ?? []) for (const r of u.rx) {
			const g = R!.gws.get(r.gw);
			if (r.gd != null && g && (!best || r.gd > best.km))
				best = { t: u.t, gw: r.gw, km: r.gd, sf: u.sf, bearingDeg: ReplayScene.bearingDeg({ lat: u.lat!, lon: u.lon! }, g.lat, g.lon) };
		}
		return best;
	}

	/** Look straight down at the current target from the current distance (map view; scale bar valid). */
	topDown() {
		const t = this.controls.target.clone().setY(0), d = this.camera.position.distanceTo(this.controls.target);
		this.#flyTo(t, new THREE.Vector3(t.x, d, t.z + d * 1e-4));
	}

	#flyTo(toT: THREE.Vector3, toP: THREE.Vector3) {
		this.#framedFor = null;
		this.#tween = { t0: performance.now(), fromT: this.controls.target.clone(), fromP: this.camera.position.clone(), toT: toT.clone(), toP: toP.clone() };
	}

	/** True when the camera looks (almost) straight down, so the ground has one scale across the image. */
	get isTopDown(): boolean {
		const dir = this.camera.getWorldDirection(this.#ndc);
		return dir.y < -0.9995;
	}

	/**
	 * Render the current view to a PNG of w×h device pixels. `scale` is device pixels per CSS pixel,
	 * so labels and icons keep their on-screen size in print (dpi / 96). `step` runs the frame update.
	 * In top-down view a scale bar and north arrow are drawn on top.
	 */
	exportPng(w: number, h: number, scale: number, step: () => void, opts: { legend?: boolean } = {}): string {
		const r = this.renderer, oldPR = r.getPixelRatio(), size = r.getSize(new THREE.Vector2());
		const oldAspect = this.camera.aspect, oldH = this.#height, oldW = this.#width, oldFov = this.camera.fov;
		try {
			r.setPixelRatio(1);
			r.setSize(w, h, false);
			// Contain what is on screen: an image narrower than the screen gets a wider field of view
			// instead of cropping the sides. A view framed by "Fit all gateways" for this aspect is kept as is.
			const a = w / h;
			if (Math.abs((this.#framedFor ?? 0) - a) > 1e-3 && a < oldAspect)
				this.camera.fov = (2 * Math.atan(Math.tan((oldFov * Math.PI) / 360) * (oldAspect / a)) * 180) / Math.PI;
			this.camera.aspect = a;
			this.camera.updateProjectionMatrix();
			this.#height = h;
			this.#width = w;
			this.#cssScale = scale;
			this.#rescaleLabels();
			step();
			// pulses are an animation cue, not data: keep them out of figures
			if (this.#world) {
				this.#world.pulses.geometry.setDrawRange(0, 0);
				for (const G of this.#world.gw.values()) G.pulse.material.opacity = 0;
			}
			// labels are bitmaps that would blur at print resolution: hide them and draw real text instead
			const labels = (this.#world?.labels ?? []).filter((lb) => lb.visible && lb.parent?.visible !== false);
			for (const lb of labels) lb.visible = false;
			this.render();
			for (const lb of labels) lb.visible = true;
			const out = document.createElement('canvas');
			out.width = w; out.height = h;
			const ctx = out.getContext('2d')!;
			ctx.drawImage(r.domElement, 0, 0);
			// Overlays first claim their space; map labels that would collide with them are left out.
			const annos = this.#annotationBoxes(ctx, w, h, scale);
			const bar = this.isTopDown ? this.#scaleBarBox(w, h, scale) : null;
			const fixed: Box[] = [...annos.map((a) => a.box), ...(bar ? [bar.box] : [])];
			const legend = opts.legend ? this.#legendBox(ctx, w, h, scale, fixed) : null;
			const taken: Box[] = [...fixed, ...(legend ? [legend.box] : [])];
			this.#drawLabels(ctx, labels, w, h, scale, taken);
			this.#drawAnnotations(ctx, annos, scale);
			if (legend) this.#drawLegend(ctx, legend, scale);
			if (bar) this.#drawScaleBar(ctx, bar, scale);
			return out.toDataURL('image/png');
		} finally {
			r.setPixelRatio(oldPR);
			r.setSize(size.x, size.y, false);
			this.camera.aspect = oldAspect;
			this.camera.fov = oldFov;
			this.camera.updateProjectionMatrix();
			this.#height = oldH;
			this.#width = oldW;
			this.#cssScale = 1;
			this.#rescaleLabels();
		}
	}

	#drawLabels(ctx: CanvasRenderingContext2D, labels: THREE.Sprite[], w: number, h: number, scale: number, taken: Box[]) {
		const v = new THREE.Vector3();
		ctx.save();
		ctx.textBaseline = 'middle';
		for (const lb of labels) {
			v.copy(lb.getWorldPosition(v)).project(this.camera);
			if (v.z > 1 || Math.abs(v.x) > 1.2 || Math.abs(v.y) > 1.2) continue;
			const { text, color, px, weight } = lb.userData;
			const left = lb.center.x < 0.3, fs = px * scale * this.#labelScale;
			ctx.font = `${weight} ${fs}px ${labelFont}`;
			const tw = ctx.measureText(text).width;
			const x = ((v.x + 1) / 2) * w + (left ? 5 * scale * this.#labelScale : 0), y = ((1 - v.y) / 2) * h;
			const box: Box = [left ? x : x - tw / 2, y - fs / 2, left ? x + tw : x + tw / 2, y + fs / 2];
			if (box[0] < 0 || box[1] < 0 || box[2] > w || box[3] > h) continue; // would be cut off at the edge
			if (taken.some((b) => overlaps(b, box))) continue;
			taken.push(box); // later labels (smaller towns, then gateways) give way to this one
			ctx.fillStyle = color;
			ctx.globalAlpha = lb.material.opacity;
			ctx.textAlign = left ? 'left' : 'center';
			ctx.fillText(text, x, y);
		}
		ctx.restore();
	}

	/** Circle labels placed in the image. One whose point on the circle is outside the image is left out: in a figure it would sit off its circle. */
	#annotationBoxes(ctx: CanvasRenderingContext2D, w: number, h: number, scale: number) {
		const k = scale * this.#labelScale, out: { text: string; x: number; y: number; box: Box }[] = [];
		ctx.save();
		ctx.font = `700 ${13.5 * k}px ${labelFont}`;
		for (const a of this.annotations) {
			const bw = ctx.measureText(a.text).width + 14 * k, bh = 22 * k;
			const { x, y, clamped } = screenPos(a.pos, this.camera, w, h, bw / 2, bh / 2);
			if (!clamped) out.push({ text: a.text, x, y, box: [x - bw / 2, y - bh / 2, x + bw / 2, y + bh / 2] });
		}
		ctx.restore();
		return out;
	}

	/** Boxed like on screen: solid background, dark border, bold text, so they read against map and links. */
	#drawAnnotations(ctx: CanvasRenderingContext2D, annos: { text: string; x: number; y: number; box: Box }[], scale: number) {
		const k = scale * this.#labelScale, ink = cssVar('--ink') || '#000';
		ctx.save();
		ctx.font = `700 ${13.5 * k}px ${labelFont}`;
		ctx.textBaseline = 'middle';
		ctx.textAlign = 'center';
		for (const { text, x, y, box } of annos) {
			ctx.beginPath();
			ctx.roundRect(box[0], box[1], box[2] - box[0], box[3] - box[1], 4 * k);
			ctx.fillStyle = cssVar('--panel') || '#fff';
			ctx.fill();
			ctx.lineWidth = 1.5 * k;
			ctx.strokeStyle = ink;
			ctx.stroke();
			ctx.fillStyle = ink;
			ctx.fillText(text, x, y + 0.5 * k);
		}
		ctx.restore();
	}

	/** What the figure shows, for its legend: only layers that are actually drawn. */
	#legendBox(ctx: CanvasRenderingContext2D, w: number, h: number, scale: number, avoid: Box[]): Legend | null {
		const W = this.#world!, S = this.#lastSettings!, k = scale * this.#labelScale;
		const hex = (c: THREE.Color) => '#' + c.getHexString();
		const items: Legend['items'] = [];
		const ti = this.#lastTi, n = this.#replay!.track.length;
		const seg = (g: THREE.BufferGeometry, from: number, to: number) => this.#inFrame(g.attributes.instanceStart, from, to);
		const ring = (o: THREE.Line) => o.visible && this.#inFrame(o.geometry.attributes.position, 0, CIRCLE_N);
		if (W.done.visible && ti > 1 && seg(W.done.geometry, 0, ti - 1)) items.push({ label: 'Flight line', color: hex(W.fatMats[1].color), width: S.pathWidth });
		if (W.full.visible && ti < n && seg(W.full.geometry, Math.max(0, ti - 1), n - 1))
			items.push({ label: 'Flight line, still to fly', color: hex(W.fatMats[0].color), width: S.pathWidth, alpha: W.fatMats[0].opacity });
		if (W.shadow.visible && ti > 1 && seg(W.shadow.geometry, 0, ti - 1)) {
			const drawn = W.trends.slice(0, Math.max(0, this.#lastTi - 1)); // segments drawn so far
			if (drawn.includes('up')) items.push({ label: 'Ground track, ascent', color: hex(W.trendCol.up), width: S.trackWidth, dash: true });
			if (drawn.includes('down')) items.push({ label: 'Ground track, descent', color: hex(W.trendCol.down), width: S.trackWidth, dash: true });
		}
		if (W.soloLinks.visible) items.push({ label: 'Reception link', color: this.#soloLinkCss, width: S.linkWidth });
		if (ring(W.horizonRing)) items.push({ label: 'Radio horizon', color: hex(W.horizonRing.material.color), width: 1 });
		if (ring(W.horizonMax)) items.push({ label: 'Widest radio horizon', color: hex(W.horizonMax.material.color), width: 1, dash: true });
		if (ring(W.ring)) items.push({ label: 'Furthest gateway range', color: hex(W.ring.material.color), width: 1 });
		if (!items.length) return null;
		ctx.save();
		ctx.font = `${12 * k}px ${labelFont}`;
		const tw = Math.max(...items.map((i) => ctx.measureText(i.label).width));
		ctx.restore();
		const row = 19 * k, pad = 8 * k, sw = 30 * k, m = 12 * scale;
		const bw = pad * 2 + sw + 8 * k + tw, bh = pad * 2 + row * items.length;
		// Put it where it hides the least (corners and edge midpoints). Weights: a track point 1, a gateway 50,
		// a point on a highlighted reception link 20, an annotation or the scale bar 10 000.
		const pts: [number, number, number][] = [];
		const toPx = (v: THREE.Vector3, wt: number) => { const n = v.clone().project(this.camera); pts.push([((n.x + 1) / 2) * w, ((1 - n.y) / 2) * h, wt]); };
		for (const p of this.#replay!.track) toPx(this.xyz(p.lat, p.lon, 0), 1);
		for (const G of W.gw.values()) if (G.mast.visible) toPx(G.base, 50);
		if (W.soloLinks.visible) for (const [a, b] of this.#soloSegs) for (let i = 0; i <= 20; i++) toPx(a.clone().lerp(b, i / 20), 20);
		// candidate spots along the edges (3 across, 7 down); ties go to the one nearest a corner
		const xs = [m, (w - bw) / 2, w - m - bw], spots: Box[] = [];
		for (let i = 0; i < 7; i++) {
			const y = m + ((h - 2 * m - bh) * i) / 6;
			for (const x of i === 0 || i === 6 ? xs : [xs[0], xs[2]]) spots.push([x, y, x + bw, y + bh]);
		}
		const cornerDist = (b: Box) => Math.min(b[1] - m, h - m - b[3]) / h + (b[0] === xs[1] ? 0.5 : 0);
		const cost = (b: Box) => pts.reduce((c, [x, y, wt]) => (x > b[0] && x < b[2] && y > b[1] && y < b[3] ? c + wt : c), 0) +
			10_000 * avoid.filter((a) => overlaps(a, b)).length + cornerDist(b);
		const box = spots.reduce((best, c) => (cost(c) < cost(best) ? c : best));
		return { items, box, row, pad, sw };
	}

	#drawLegend(ctx: CanvasRenderingContext2D, lg: Legend, scale: number) {
		const k = scale * this.#labelScale, [x0, y0, x1, y1] = lg.box;
		ctx.save();
		ctx.fillStyle = cssVar('--panel') || '#fff';
		ctx.strokeStyle = cssVar('--line') || '#ccc';
		ctx.lineWidth = 1 * scale;
		ctx.beginPath();
		ctx.roundRect(x0, y0, x1 - x0, y1 - y0, 4 * k);
		ctx.fill();
		ctx.stroke();
		ctx.font = `${12 * k}px ${labelFont}`;
		ctx.textBaseline = 'middle';
		lg.items.forEach((it, i) => {
			const y = y0 + lg.pad + lg.row * (i + 0.5), x = x0 + lg.pad;
			ctx.strokeStyle = it.color;
			ctx.globalAlpha = it.alpha ?? 1;
			ctx.lineWidth = Math.max(1, it.width) * scale;
			ctx.setLineDash(it.dash ? [8 * scale, 5 * scale] : []);
			ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + lg.sw, y); ctx.stroke();
			ctx.globalAlpha = 1;
			ctx.fillStyle = cssVar('--ink') || '#000';
			ctx.fillText(it.label, x + lg.sw + 8 * k, y);
		});
		ctx.restore();
	}

	/** Does any of the points from..to of this position attribute (sampled) land inside the image? */
	#inFrame(attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined, from: number, to: number): boolean {
		if (!attr) return false;
		const v = new THREE.Vector3(), step = Math.max(1, Math.floor((to - from) / 200));
		for (let i = from; i <= Math.min(to, attr.count - 1); i += step) {
			v.fromBufferAttribute(attr, i).project(this.camera);
			if (v.z < 1 && Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1) return true;
		}
		return false;
	}

	/** Scale bar (ground km, exact only in top-down view) and north arrow, bottom left. */
	#scaleBarBox(w: number, h: number, scale: number): ScaleBar {
		const kmPerPx = (this.camera.position.y * 2 * Math.tan((this.camera.fov * Math.PI) / 360)) / h;
		const target = (w * 0.2) * kmPerPx, p10 = 10 ** Math.floor(Math.log10(target));
		const km = [5, 2, 1].map((m) => m * p10).find((v) => v <= target) ?? p10;
		const len = km / kmPerPx, x = 16 * scale, y = h - 16 * scale;
		return { km, len, x, y, box: [x - 6 * scale, y - 44 * scale, x + len + 46 * scale, y + 6 * scale] };
	}

	#drawScaleBar(ctx: CanvasRenderingContext2D, bar: ScaleBar, scale: number) {
		const { km, len, x, y, box } = bar, ink = cssVar('--ink') || '#000';
		ctx.save();
		ctx.fillStyle = cssVar('--panel') || '#fff';
		ctx.fillRect(box[0], box[1], box[2] - box[0], box[3] - box[1]);
		ctx.strokeStyle = ctx.fillStyle = ink;
		ctx.lineWidth = 1.5 * scale;
		ctx.beginPath();
		ctx.moveTo(x, y - 8 * scale); ctx.lineTo(x, y); ctx.lineTo(x + len, y); ctx.lineTo(x + len, y - 8 * scale);
		ctx.stroke();
		ctx.font = `${12 * scale}px ${labelFont}`;
		ctx.textBaseline = 'bottom';
		ctx.fillText(`${km} km`, x, y - 10 * scale);
		// north arrow: direction of scene -z on screen
		const a = this.controls.target.clone().project(this.camera), b = this.controls.target.clone().add(new THREE.Vector3(0, 0, -1)).project(this.camera);
		const ang = Math.atan2(-(b.y - a.y), b.x - a.x);
		const cx = x + len + 26 * scale, cy = y - 18 * scale, L = 14 * scale;
		ctx.translate(cx, cy);
		ctx.rotate(ang + Math.PI / 2);
		ctx.beginPath();
		ctx.moveTo(0, -L); ctx.lineTo(L * 0.45, L * 0.6); ctx.lineTo(0, L * 0.25); ctx.lineTo(-L * 0.45, L * 0.6); ctx.closePath();
		ctx.fill();
		ctx.rotate(-(ang + Math.PI / 2));
		ctx.textAlign = 'center'; ctx.textBaseline = 'top';
		ctx.fillText('N', 0, L * 0.7);
		ctx.restore();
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
		ctx.font = `${weight} ${px * dpr}px ${labelFont}`;
		const w = Math.ceil(ctx.measureText(text).width) + 10 * dpr, h = (px + 8) * dpr;
		c.width = w; c.height = h;
		ctx.font = `${weight} ${px * dpr}px ${labelFont}`;
		ctx.textBaseline = 'middle';
		ctx.fillStyle = color;
		ctx.fillText(text, 5 * dpr, h / 2);
		const tex = new THREE.CanvasTexture(c);
		tex.minFilter = THREE.LinearFilter;
		const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true, sizeAttenuation: false }));
		sp.renderOrder = 10;
		sp.userData = { ratio: w / h, hpx: h / dpr, text, color, px, weight };
		return sp;
	}

	/** Keep labels a constant size in pixels. */
	#rescaleLabels() {
		if (!this.#world) return;
		const k = Math.tan((this.camera.fov * Math.PI) / 360) * 2 * this.#labelScale;
		for (const lb of this.#world.labels) {
			const h = (lb.userData.hpx / (this.#height / this.#cssScale)) * k;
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

/**
 * Screen position of a world point, clamped so a box of half-size (mx, my) stays inside w×h.
 * `clamped` is true when the point itself is off screen (or behind the camera).
 */
export function screenPos(p: THREE.Vector3, cam: THREE.Camera, w: number, h: number, mx: number, my: number) {
	const v = p.clone().project(cam);
	let x = ((v.x + 1) / 2) * w, y = ((1 - v.y) / 2) * h;
	if (v.z > 1) { x = w - x; y = h - y; } // behind the camera: mirror so clamping points the right way
	const cx = Math.min(w - mx, Math.max(mx, x)), cy = Math.min(h - my, Math.max(my, y));
	return { x: cx, y: cy, clamped: v.z > 1 || cx !== x || cy !== y };
}

/** Axis-aligned box in image pixels: [x0, y0, x1, y1]. */
type Box = [number, number, number, number];
const overlaps = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
interface Legend {
	items: { label: string; color: string; width: number; dash?: boolean; alpha?: number }[];
	box: Box;
	row: number;
	pad: number;
	sw: number;
}
interface ScaleBar { km: number; len: number; x: number; y: number; box: Box }
