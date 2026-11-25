/** Compact on-disk format written by build_flight.py (and later by the replay API). */
export interface FlightFile {
	/** [t_ms, lat, lon, alt_m] */
	track: [number, number, number, number][];
	/** [t_ms, sf, f_cnt, [[gw_index, rssi, snr], ...]] */
	ups: [number, number, number, [number, number | null, number | null][]][];
	/** [t_ms, sf, f_cnt]: frame-counter gaps */
	lost: [number, number, number][];
	/** [id, lat, lon, alt] or [id] when no location is known */
	gws: ([string] | [string, number, number, number])[];
}

/** Entry in static/flights/index.json. */
export interface FlightMeta {
	id: string;
	title: string;
	date: string;
	node: string;
	devEui: string;
	description?: string;
	/** Short note shown in the view, e.g. where positions come from. */
	note?: string;
	file: string;
}

export interface TrackPoint {
	t: number;
	lat: number;
	lon: number;
	alt: number;
}

export interface Reception {
	gw: string;
	rssi: number | null;
	snr: number | null;
	/** Ground distance to the gateway in km (located gateways only). */
	gd?: number;
	/** Slant distance in km. */
	d?: number;
}

export interface Uplink {
	t: number;
	sf: number | null;
	fcnt: number | null;
	rx: Reception[];
	/** Position from the decoded payload, used only when there is no track. */
	p?: { lat: number; lon: number; alt: number | null };
	lat?: number;
	lon?: number;
	alt?: number;
	best?: number | null;
	bestSnr?: number | null;
	maxD?: number | null;
	maxGd?: number | null;
}

export interface LostUplink {
	t: number;
	sf: number;
	fcnt: number;
}

export interface GatewayHit {
	t: number;
	r: Reception;
	sf: number | null;
}

/** Running maxima up to and including each hit, so "state at time t" is one binary search. */
export interface GatewayPrefix {
	rssi: number;
	snr: number;
	d: number;
	sf: number;
}

export interface Gateway {
	id: string;
	lat: number;
	lon: number;
	alt: number;
	times: GatewayHit[];
	prefix: GatewayPrefix[];
	total: number;
}

/** Everything the views need, derived once per load by finalize(). */
export interface Replay {
	track: TrackPoint[];
	ups: Uplink[];
	lost: LostUplink[];
	/** Located gateways only. */
	gws: Map<string, Gateway>;
	/** Gateways that heard the node but have no known location. */
	unknownGws: string[];
	/** Total distinct gateways, located or not. */
	gatewayCount: number;
	t0: number;
	t1: number;
	origin: { lat0: number; lon0: number };
	maxAlt: number;
	/** Where uplink positions came from. */
	posSource: 'track' | 'payload';
}
