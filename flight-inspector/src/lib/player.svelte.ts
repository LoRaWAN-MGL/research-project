/**
 * Playback state and the animation loop. Everything on screen is derived from `t`, so seeking,
 * playing and stepping are the same operation. Components read the reactive fields; the 3D scene
 * registers a frame callback instead, because it redraws every frame anyway.
 */
import { getContext, setContext } from 'svelte';
import { upperBound } from './data/search';
import type { Reception, Replay, Uplink } from './data/types';
import type { ColorBy } from './style';

export type Trail = 'latest' | 'recent' | 'all';
export type Theme = 'system' | 'light' | 'dark' | 'paper';

/** Fine-grained view settings, edited in the settings pane and remembered per browser. */
export interface Settings {
	theme: Theme;
	/** Smallest population that gets a city label. */
	cityMinPop: number;
	/** Also hide smaller towns as the camera zooms out. */
	cityZoom: boolean;
	/** Multiplier for all text labels. */
	labelScale: number;
	/** Multiplier for gateway masts, the balloon and pulses (they keep a fixed size on screen). */
	iconScale: number;
	/** Flight line (path at altitude) and ground track (its shadow on the map): shown, width in CSS px. */
	showFlightLine: boolean;
	pathWidth: number;
	showGroundTrack: boolean;
	trackWidth: number;
	/** Width of links to a soloed gateway, CSS px. */
	linkWidth: number;
	/** Receiver (gateway) antenna height for the radio horizon, metres. */
	rxHeightM: number;
	/** Effective Earth radius factor: 1 geometric, 4/3 standard atmosphere. */
	kFactor: number;
	horizonOpacity: number;
	/** Filled disc inside the radio horizon ring. */
	horizonFill: boolean;
	/** Background and border behind the circle labels. */
	annoBoxes: boolean;
	/** Dots on the flight line, one per uplink, coloured by SF. */
	showUplinks: boolean;
	/** Dashed ring at the widest horizon reached so far. */
	horizonMax: boolean;
	/** Which gateways to draw: every one in the file, those heard during the flight, or those reached by now. */
	gateways: 'all' | 'heard' | 'reached';
	/** Links stay visible this long in "recent" mode (flight time, minutes). */
	recentMin: number;
	showCoast: boolean;
	showBorders: boolean;
	showLakes: boolean;
	showGrid: boolean;
	/** Labels on the horizon and reach circles. */
	annotate: boolean;
	/** Where each circle label sits, as a bearing from the circle's centre in degrees (dragged by the user). */
	annoBearing: Record<AnnotationId, number>;
	/** Figure size: the screen's own layout at higher resolution, or an IEEE column width in print. */
	exportSize: 'screen' | 'single' | 'double';
	exportLegendPos: 'below' | 'map' | 'none';
	/** Height / width of a print figure; -1 as on screen, 0 from the gateways' spread. */
	exportAspect: number;
	exportDpi: number;
	/** Print sizes: colour gateways, links and uplinks by RSSI, SNR or SF. Off shows only who was reached. */
	exportStrength: boolean;
	/** Print sizes: draw the flight line at altitude. Off leaves only the ground track. */
	exportFlightLine: boolean;
	/** Print sizes: uplink dots, coloured by SF, on that flight line. */
	exportUplinks: boolean;
	/** Gateway names in print figures; dense areas turn into a wall of identifiers. A soloed gateway is always named. */
	exportNames: boolean;
}

export type AnnotationId = 'horizon' | 'max' | 'reach';

export const DEFAULT_SETTINGS: Settings = {
	theme: 'system', cityMinPop: 50_000, cityZoom: true, labelScale: 1, iconScale: 1, showFlightLine: true, pathWidth: 2, showGroundTrack: true, trackWidth: 2, linkWidth: 2.5,
	rxHeightM: 0, kFactor: 4 / 3, horizonOpacity: 0.1, horizonFill: true, annoBoxes: true, showUplinks: true, horizonMax: true, gateways: 'all', recentMin: 5,
	showCoast: true, showBorders: true, showLakes: true, showGrid: true,
	annotate: true, annoBearing: { horizon: 45, max: 135, reach: 300 },
	exportSize: 'double', exportLegendPos: 'below', exportAspect: -1, exportDpi: 300, exportStrength: false, exportFlightLine: false, exportUplinks: false, exportNames: false
};
const SETTINGS_KEY = 'flight-inspector:settings';

function loadSettings(): Settings {
	try {
		const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}');
		return { ...DEFAULT_SETTINGS, ...saved, annoBearing: { ...DEFAULT_SETTINGS.annoBearing, ...saved.annoBearing } };
	} catch {
		return { ...DEFAULT_SETTINGS, annoBearing: { ...DEFAULT_SETTINGS.annoBearing } };
	}
}
export function saveSettings(s: Settings) {
	try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch { /* private mode: not remembered */ }
}
/** The side panel only needs a few updates a second. */
const PANEL_INTERVAL_MS = 250;

export interface ActiveRx {
	r: Reception;
	sf: number | null;
}

export class Player {
	replay = $state.raw<Replay | null>(null);
	t = $state(0);
	/** `t`, throttled to PANEL_INTERVAL_MS while playing. */
	panelT = $state(0);
	playing = $state(false);
	speed = $state(60);
	colorBy = $state<ColorBy>('rssi');
	exag = $state(2);
	trail = $state<Trail>('recent');
	follow = $state(false);
	labels = $state(true);
	settings = $state<Settings>(loadSettings());
	/** Show only this gateway (and its links), or all when null. */
	solo = $state<string | null>(null);
	/** Flat 2D map: camera straight down, north up, altitude flattened. */
	flat = $state(false);
	/** The flight data panel (HUD) in the 3D view. */
	hud = $state(true);
	cities = $state(true);
	horizon = $state(true);
	/** HUD and view controls; hide them for clean screenshots. */
	overlays = $state(true);
	/** Bumped when the colour scheme changes; canvas views rebuild with the new tokens. */
	themeVersion = $state(0);
	readonly reduceMotion: boolean;

	/** Number of uplinks at or before t. */
	k = $derived(this.replay ? upperBound(this.replay.ups, this.t) : 0);
	last = $derived<Uplink | null>(this.k && this.replay ? this.replay.ups[this.k - 1] : null);

	#frameFns = new Set<(now: number) => void>();
	#raf = 0;
	#lastFrame = 0;
	#lastPanel = 0;

	constructor() {
		this.reduceMotion = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
	}

	load(replay: Replay, autoplay = !this.reduceMotion) {
		this.replay = replay;
		this.seek(replay.t0 + 1);
		this.playing = autoplay;
	}

	seek(t: number) {
		const r = this.replay;
		if (!r) return;
		this.t = Math.min(r.t1, Math.max(r.t0, t));
		this.panelT = this.t;
	}

	setPlaying(p: boolean) {
		if (p && this.replay && this.t >= this.replay.t1) this.seek(this.replay.t0);
		this.playing = p;
	}

	/** Jump to the next (+1) or previous (-1) uplink. */
	step(dir: 1 | -1) {
		const ups = this.replay?.ups;
		if (!ups) return;
		const i = dir > 0 ? this.k : this.k - 2;
		if (i >= 0 && i < ups.length) {
			this.playing = false;
			this.seek(ups[i].t + 1);
		}
	}

	/** Receptions of the latest uplink, by gateway id. */
	activeAt(t: number): Map<string, ActiveRx> {
		const out = new Map<string, ActiveRx>();
		const ups = this.replay?.ups;
		if (!ups) return out;
		const k = upperBound(ups, t);
		if (k) for (const r of ups[k - 1].rx) out.set(r.gw, { r, sf: ups[k - 1].sf });
		return out;
	}

	onFrame(fn: (now: number) => void): () => void {
		this.#frameFns.add(fn);
		return () => this.#frameFns.delete(fn);
	}

	start() {
		if (this.#raf) return;
		const loop = (now: number) => {
			this.#raf = requestAnimationFrame(loop);
			const dt = this.#lastFrame ? Math.min(now - this.#lastFrame, 100) : 0;
			this.#lastFrame = now;
			const r = this.replay;
			if (r && this.playing) {
				const t = this.t + dt * this.speed;
				if (t >= r.t1) {
					this.t = r.t1;
					this.playing = false;
				} else this.t = t;
				if (now - this.#lastPanel > PANEL_INTERVAL_MS || !this.playing) {
					this.panelT = this.t;
					this.#lastPanel = now;
				}
			}
			for (const fn of this.#frameFns) fn(now);
		};
		this.#raf = requestAnimationFrame(loop);
	}

	stop() {
		cancelAnimationFrame(this.#raf);
		this.#raf = 0;
		this.#lastFrame = 0;
	}
}

const KEY = Symbol('player');
export const setPlayer = (p: Player) => setContext(KEY, p);
export const getPlayer = () => getContext<Player>(KEY);
