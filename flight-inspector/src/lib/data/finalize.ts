import { haversineKm } from '#lib/geo/projection.ts';
import { trackAt } from './search';
import type { FlightFile, Gateway, LostUplink, Replay, TrackPoint, Uplink } from './types';

export interface GatewayLocation {
	id: string;
	lat: number;
	lon: number;
	alt: number;
}

/** Raw material for a replay, from the bundled flight file or from files dropped on the page. */
export interface Dataset {
	track: TrackPoint[];
	ups: Uplink[];
	lost: LostUplink[];
	gws: Map<string, GatewayLocation>;
	/** True when `track` came from a real GPS log; otherwise payload positions are used. */
	trackFromFile: boolean;
}

export function emptyDataset(): Dataset {
	return { track: [], ups: [], lost: [], gws: new Map(), trackFromFile: false };
}

/** Expand the compact flight file into a Dataset. */
export function decodeFlight(f: FlightFile): Dataset {
	const gws = new Map<string, GatewayLocation>();
	for (const g of f.gws) if (g.length > 1) gws.set(g[0], { id: g[0], lat: g[1]!, lon: g[2]!, alt: g[3]! });
	return {
		track: f.track.map(([t, lat, lon, alt]) => ({ t, lat, lon, alt })),
		ups: f.ups.map(([t, sf, fcnt, rx]) => ({
			t, sf, fcnt,
			rx: rx.map(([i, rssi, snr]) => ({ gw: f.gws[i][0], rssi, snr }))
		})),
		lost: f.lost.map(([t, sf, fcnt]) => ({ t, sf, fcnt })),
		gws,
		trackFromFile: true
	};
}

/**
 * Derive everything the views need: dedupe uplinks, place each on the track, compute distances,
 * and build per-gateway hit lists with running maxima. Pure: the input is not modified.
 */
export function finalize(input: Dataset): Replay {
	// dedupe: the same frame can arrive from several exports (e.g. MQTT and Storage Integration)
	const byKey = new Map<string, Uplink>();
	for (const u of input.ups) {
		const key = (u.fcnt != null ? 'f' + u.fcnt : Math.round(u.t / 2000)) + '|' + u.sf;
		const e = byKey.get(key);
		if (e) {
			const seen = new Set(e.rx.map((r) => r.gw));
			for (const r of u.rx) if (!seen.has(r.gw)) e.rx.push({ ...r });
			e.t = Math.min(e.t, u.t);
			if (!e.p && u.p) e.p = u.p;
		} else byKey.set(key, { ...u, rx: u.rx.map((r) => ({ ...r })) });
	}
	let ups = [...byKey.values()].sort((a, b) => a.t - b.t);

	// The device's own GPS is only a stand-in: a real track always wins.
	const track = input.trackFromFile || !ups.some((u) => u.p)
		? input.track
		: ups.filter((u) => u.p).map((u) => ({ t: u.t, lat: u.p!.lat, lon: u.p!.lon, alt: u.p!.alt ?? 0 }));
	const posSource = input.trackFromFile ? 'track' : 'payload';

	for (const u of ups) {
		const p = trackAt(track, u.t) ?? (u.p ? { lat: u.p.lat, lon: u.p.lon, alt: u.p.alt ?? 0 } : null);
		if (!p) continue;
		u.lat = p.lat; u.lon = p.lon; u.alt = p.alt;
		let best: number | null = null, bestSnr: number | null = null, maxD = 0, maxGd = 0;
		for (const r of u.rx) {
			if (r.rssi != null && (best == null || r.rssi > best)) best = r.rssi;
			if (r.snr != null && (bestSnr == null || r.snr > bestSnr)) bestSnr = r.snr;
			const g = input.gws.get(r.gw);
			if (g) {
				r.gd = haversineKm(p.lat, p.lon, g.lat, g.lon);
				r.d = Math.hypot(r.gd, (p.alt - (g.alt || 0)) / 1000);
				maxD = Math.max(maxD, r.d);
				maxGd = Math.max(maxGd, r.gd);
			}
		}
		u.best = best; u.bestSnr = bestSnr; u.maxD = maxD || null; u.maxGd = maxGd || null;
	}
	ups = ups.filter((u) => u.lat != null);

	// gateway hit lists
	const gws = new Map<string, Gateway>();
	for (const g of input.gws.values()) gws.set(g.id, { ...g, times: [], prefix: [], total: 0 });
	const unknown = new Set<string>();
	for (const u of ups) for (const r of u.rx) {
		const g = gws.get(r.gw);
		if (!g) { unknown.add(r.gw); continue; }
		g.times.push({ t: u.t, r, sf: u.sf });
		g.total++;
	}
	for (const g of gws.values()) {
		g.times.sort((a, b) => a.t - b.t);
		let rssi = -999, snr = -999, d = 0, sf = 99;
		g.prefix = g.times.map((h) => {
			rssi = Math.max(rssi, h.r.rssi ?? -999);
			snr = Math.max(snr, h.r.snr ?? -999);
			d = Math.max(d, h.r.d ?? 0);
			sf = Math.min(sf, h.sf ?? 99);
			return { rssi, snr, d, sf };
		});
	}

	const ts = [...track.map((p) => p.t), ...ups.map((u) => u.t)];
	const pts: { lat: number; lon: number }[] = [...track, ...ups.map((u) => ({ lat: u.lat!, lon: u.lon! }))];
	if (!ts.length || !pts.length) throw new Error('Nothing to show: no track points or placed uplinks.');
	const la = pts.map((p) => p.lat), lo = pts.map((p) => p.lon);
	const heardBy = new Set(ups.flatMap((u) => u.rx.map((r) => r.gw)));

	return {
		track,
		ups,
		lost: input.lost,
		gws,
		unknownGws: [...unknown],
		gatewayCount: heardBy.size,
		t0: Math.min(...ts),
		t1: Math.max(...ts),
		origin: { lat0: (Math.min(...la) + Math.max(...la)) / 2, lon0: (Math.min(...lo) + Math.max(...lo)) / 2 },
		maxAlt: Math.max(1000, ...track.map((p) => p.alt), ...ups.map((u) => u.alt ?? 0)),
		posSource
	};
}
