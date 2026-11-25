/**
 * Parsers for files dropped on the page: flight tracks, uplink exports and gateway lists.
 * Each returns plain data; combining happens in finalize().
 */
import type { GatewayLocation } from './finalize';
import type { TrackPoint, Uplink } from './types';

export type FileKind = 'track' | 'ups' | 'gws';
/** Altitude unit override for tracks: auto-detect, metres, feet, or hundreds of feet (AeroAPI). */
export type AltUnit = 'auto' | 'm' | 'ft' | 'hft';

export interface ParseOptions {
	altUnit?: AltUnit;
	/** Date to attach to time-only values (e.g. "10:42:05"), taken from loaded uplinks. */
	baseTime?: number;
	/** Called for non-fatal problems the user should know about. */
	warn?: (msg: string) => void;
}

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export function splitCsv(text: string): { head: string[]; rows: string[][] } {
	const lines = text.replace(/\r/g, '').split('\n').filter((l) => l.trim().length);
	if (!lines.length) return { head: [], rows: [] };
	const first = lines[0];
	const delim = [',', ';', '\t'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
	const parse = (l: string) => {
		const out: string[] = [];
		let cur = '', q = false;
		for (let i = 0; i < l.length; i++) {
			const c = l[i];
			if (q) {
				if (c === '"') {
					if (l[i + 1] === '"') { cur += '"'; i++; } else q = false;
				} else cur += c;
			} else if (c === '"') q = true;
			else if (c === delim) { out.push(cur); cur = ''; }
			else cur += c;
		}
		out.push(cur);
		return out.map((s) => s.trim());
	};
	return { head: parse(first).map((h) => h.toLowerCase()), rows: lines.slice(1).map(parse) };
}

function col(head: string[], res: RegExp[]): number {
	for (const re of res) {
		const i = head.findIndex((h) => re.test(h));
		if (i >= 0) return i;
	}
	return -1;
}

/** Epoch seconds or ms, ISO 8601 (incl. Postgres "+00" offsets), or a bare clock time. */
export function parseTime(v: unknown, base?: number): number {
	if (v == null || v === '') return NaN;
	if (typeof v === 'number' || /^\d+(\.\d+)?$/.test(String(v).trim())) {
		const n = +v!;
		return n > 1e12 ? n : n * 1000;
	}
	const s = String(v).trim().replace(/([+-]\d{2})$/, '$1:00');
	let d = Date.parse(s);
	if (!isNaN(d)) return d;
	d = Date.parse(s.replace(' ', 'T'));
	if (!isNaN(d)) return d;
	const m = s.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?/i);
	if (m) {
		let h = +m[1];
		if (m[4]) {
			if (/pm/i.test(m[4]) && h < 12) h += 12;
			if (/am/i.test(m[4]) && h === 12) h = 0;
		}
		const b = new Date(base ?? Date.now());
		b.setHours(h, +m[2], +(m[3] || 0), 0);
		return b.getTime();
	}
	return NaN;
}

function altFactor(unit: AltUnit | undefined, hint: number): number {
	if (unit === 'm') return 1;
	if (unit === 'ft') return 0.3048;
	if (unit === 'hft') return 30.48;
	return hint;
}

export function parseTrack(text: string, name: string, opt: ParseOptions = {}): TrackPoint[] {
	const out: TrackPoint[] = [];
	const t0 = text.trimStart();
	if (t0.startsWith('<')) {
		const doc = new DOMParser().parseFromString(text, 'application/xml');
		const whens = [...doc.getElementsByTagNameNS('*', 'when')];
		const coords = [...doc.getElementsByTagNameNS('*', 'coord')];
		const f = altFactor(opt.altUnit, 1);
		if (coords.length && whens.length >= coords.length) {
			coords.forEach((c, i) => {
				const [lon, lat, alt] = (c.textContent ?? '').trim().split(/\s+/).map(Number);
				out.push({ t: parseTime(whens[i].textContent), lat, lon, alt: (alt || 0) * f });
			});
		} else {
			for (const p of doc.getElementsByTagNameNS('*', 'Placemark')) {
				const w = p.getElementsByTagNameNS('*', 'when')[0], c = p.getElementsByTagNameNS('*', 'coordinates')[0];
				if (w && c) {
					const [lon, lat, alt] = (c.textContent ?? '').trim().split(/[\s,]+/).map(Number);
					out.push({ t: parseTime(w.textContent), lat, lon, alt: (alt || 0) * f });
				}
			}
		}
	} else if (t0.startsWith('{') || t0.startsWith('[')) {
		const j = JSON.parse(text);
		const arr: Json[] = Array.isArray(j) ? j : j.positions || j.track || j.data || [];
		const aero = arr.length > 0 && ('altitude_change' in arr[0] || 'groundspeed' in arr[0]);
		const f = altFactor(opt.altUnit, aero ? 30.48 : 1);
		for (const p of arr)
			out.push({
				t: parseTime(p.timestamp ?? p.time ?? p.t ?? p.when),
				lat: +(p.latitude ?? p.lat),
				lon: +(p.longitude ?? p.lon ?? p.lng),
				alt: +(p.altitude ?? p.alt ?? 0) * f
			});
	} else {
		const { head, rows } = splitCsv(text);
		// /^lat/ also matches the misspelled "lattitude" / "longtitude" columns of our locations table
		const it = col(head, [/^time/, /timestamp/, /date/, /^t$/]), ia = col(head, [/^lat/]), io = col(head, [/^lon/, /^lng/]);
		let ih = col(head, [/^alt/, /^feet$/, /height/, /elev/]);
		if (ih < 0) ih = col(head, [/feet/, /\bft\b/]);
		if (ia < 0 || io < 0 || it < 0) throw new Error('Track CSV needs time, latitude and longitude columns.');
		const hint = ih >= 0 && /(feet|\bft\b|\(ft\))/.test(head[ih]) ? 0.3048 : 1;
		const f = altFactor(opt.altUnit, hint);
		if (opt.baseTime == null && rows.length && /^\D*\d{1,2}:\d{2}/.test(rows[0][it]))
			opt.warn?.('Track times have no date. Load uplinks first so the date can be taken from them.');
		for (const r of rows)
			out.push({
				t: parseTime(r[it], opt.baseTime),
				lat: parseFloat(r[ia]),
				lon: parseFloat(r[io]),
				alt: ih >= 0 ? parseFloat(String(r[ih]).replace(/[^\d.-]/g, '')) * f : 0
			});
	}
	const clean = out
		.filter((p) => !isNaN(p.t) && isFinite(p.lat) && isFinite(p.lon) && !(p.lat === 0 && p.lon === 0))
		.map((p) => ({ ...p, alt: isFinite(p.alt) ? p.alt : 0 }))
		.sort((a, b) => a.t - b.t);
	if (!clean.length) throw new Error(`No track points found in ${name}.`);
	return clean;
}

function jsonItems(text: string): Json[] {
	try {
		const j = JSON.parse(text);
		if (Array.isArray(j)) return j;
		if (Array.isArray(j.data)) return j.data;
		if (Array.isArray(j.result)) return j.result;
		return [j];
	} catch {
		// newline-delimited JSON, e.g. a TTN Storage Integration export
		return text.split(/\r?\n/).filter((l) => l.trim()).flatMap((l) => {
			try { return [JSON.parse(l)]; } catch { return []; }
		});
	}
}

const drToSf = (dr: unknown): number | null => {
	const n = +(dr as number);
	return n >= 0 && n <= 5 ? 12 - n : null;
};

export function parseUplinks(text: string, name: string): { ups: Uplink[]; gwsFound: GatewayLocation[] } {
	const ups: Uplink[] = [], gwsFound: GatewayLocation[] = [];
	const t0 = text.trimStart();
	if (t0.startsWith('{') || t0.startsWith('[')) {
		for (const m of jsonItems(text)) {
			const u: Json = m.result || m.data || m, um: Json = u.uplink_message || u;
			const rxRaw: Json[] = um.rx_metadata || u.rxInfo || u.rx_info;
			if (!Array.isArray(rxRaw) || !rxRaw.length) continue;
			const lora = um.settings?.data_rate?.lora, tx = u.txInfo || u.tx_info;
			let sf = lora?.spreading_factor ?? tx?.modulation?.lora?.spreadingFactor ?? tx?.loRaModulationInfo?.spreadingFactor ?? u.spreading_factor ?? null;
			if (sf == null) {
				const dr = um.settings?.data_rate_index ?? u.dr;
				if (dr != null) sf = drToSf(dr);
			}
			const t = parseTime(u.received_at || um.received_at || u.time || rxRaw[0]?.time || rxRaw[0]?.gwTime);
			const rx = [];
			for (const r of rxRaw) {
				const id: string | undefined = r.gateway_ids?.gateway_id || r.gateway_ids?.eui || r.gatewayId || r.gateway_id || r.gatewayID;
				if (!id) continue;
				const rssi = +(r.rssi ?? r.channel_rssi), snr = +(r.snr ?? r.loRaSNR ?? r.lora_snr);
				rx.push({ gw: id, rssi: isFinite(rssi) ? rssi : null, snr: isFinite(snr) ? snr : null });
				const L = r.location;
				if (L && isFinite(L.latitude) && isFinite(L.longitude) && !(L.latitude === 0 && L.longitude === 0))
					gwsFound.push({ id, lat: +L.latitude, lon: +L.longitude, alt: +(L.altitude || 0) });
			}
			const dp: Json = um.decoded_payload || u.object || {};
			const nl = +(dp.latitude ?? dp.lat), no = +(dp.longitude ?? dp.lon ?? dp.lng), na = +(dp.altitude ?? dp.alt ?? dp.alt_m);
			const up: Uplink = { t, sf: sf != null ? +sf : null, fcnt: um.f_cnt ?? u.fCnt ?? null, rx };
			if (isFinite(nl) && isFinite(no) && !(nl === 0 && no === 0)) up.p = { lat: nl, lon: no, alt: isFinite(na) ? na : null };
			if (!isNaN(t)) ups.push(up);
		}
	} else {
		const { head, rows } = splitCsv(text);
		const it = col(head, [/^time/, /received/, /timestamp/, /date/]), isf = col(head, [/^sf$/, /spread/]), idr = col(head, [/^dr$/, /data.?rate/]),
			ig = col(head, [/^gateway$/, /gateway.?id/, /^gw$/, /^gw.?id/, /gateway/]), ir = col(head, [/rssi/]), is = col(head, [/snr/]),
			igla = col(head, [/(gw|gateway).*lat/]), iglo = col(head, [/(gw|gateway).*(lon|lng)/]), ifc = col(head, [/fcnt|f_cnt|frame/]),
			ila = head.findIndex((h, i) => /^(node_)?lat/.test(h) && i !== igla),
			ilo = head.findIndex((h, i) => /^(node_)?(lon|lng)/.test(h) && i !== iglo),
			ial = col(head, [/^(node_)?alt/]);
		if (it < 0 || ig < 0) throw new Error('Uplink CSV needs time and gateway columns.');
		const groups = new Map<string, Uplink>();
		for (const r of rows) {
			const t = parseTime(r[it]);
			if (isNaN(t)) continue;
			const sf = isf >= 0 ? +String(r[isf]).replace(/\D/g, '') : idr >= 0 ? drToSf(r[idr]) : null;
			const key = ifc >= 0 && r[ifc] !== '' ? `f${r[ifc]}|${sf}` : `${Math.round(t / 1000)}|${sf}`;
			let g = groups.get(key);
			if (!g) {
				g = { t, sf, fcnt: ifc >= 0 && r[ifc] !== '' ? +r[ifc] : null, rx: [] };
				groups.set(key, g);
				if (ila >= 0 && ilo >= 0 && isFinite(parseFloat(r[ila])))
					g.p = { lat: parseFloat(r[ila]), lon: parseFloat(r[ilo]), alt: ial >= 0 ? parseFloat(r[ial]) : null };
			}
			g.t = Math.min(g.t, t);
			const rssi = ir >= 0 ? parseFloat(r[ir]) : NaN, snr = is >= 0 ? parseFloat(r[is]) : NaN;
			g.rx.push({ gw: r[ig], rssi: isFinite(rssi) ? rssi : null, snr: isFinite(snr) ? snr : null });
			if (igla >= 0 && iglo >= 0 && isFinite(parseFloat(r[igla])))
				gwsFound.push({ id: r[ig], lat: parseFloat(r[igla]), lon: parseFloat(r[iglo]), alt: 0 });
		}
		ups.push(...groups.values());
	}
	if (!ups.length) throw new Error(`No uplinks with gateway metadata found in ${name}.`);
	return { ups, gwsFound };
}

export function parseGateways(text: string, name: string): GatewayLocation[] {
	const out: GatewayLocation[] = [];
	const t0 = text.trimStart();
	if (t0.startsWith('{') || t0.startsWith('[')) {
		let j = JSON.parse(text);
		if (!Array.isArray(j)) j = j.gateways || j.items || j.data || [j];
		for (const g of j as Json[]) {
			const id = g.ids?.gateway_id || g.gateway_id || g.gatewayId || g.id || g.eui;
			const L = g.antennas?.[0]?.location || g.location || g;
			const lat = +(L.latitude ?? L.lat ?? L.latitudeDeg), lon = +(L.longitude ?? L.lon ?? L.lng ?? L.longitudeDeg);
			if (id && isFinite(lat) && isFinite(lon)) out.push({ id, lat, lon, alt: +(L.altitude ?? L.alt ?? L.altitudeM ?? 0) || 0 });
		}
	} else {
		const { head, rows } = splitCsv(text);
		const ii = col(head, [/^id$/, /gateway/, /^gw/, /eui/, /name/]), ia = col(head, [/lat/]), io = col(head, [/lon|lng/]), ih = col(head, [/alt|height|elev/]);
		if (ii < 0 || ia < 0 || io < 0) throw new Error('Gateway CSV needs id, latitude and longitude columns.');
		for (const r of rows) {
			const lat = parseFloat(r[ia]), lon = parseFloat(r[io]);
			if (isFinite(lat) && isFinite(lon)) out.push({ id: r[ii], lat, lon, alt: ih >= 0 ? parseFloat(r[ih]) || 0 : 0 });
		}
	}
	if (!out.length) throw new Error(`No gateways found in ${name}.`);
	return out;
}

/** Guess what a dropped file contains. */
export function classify(text: string): FileKind {
	const s = text.trimStart();
	if (s.startsWith('<')) return 'track';
	if (s.startsWith('{') || s.startsWith('[')) {
		if (/rx_metadata|rxInfo|rx_info/.test(text)) return 'ups';
		if (/"positions"|"altitude_change"/.test(text)) return 'track';
		if (/antennas|gateway_id|gatewayId|"gateways"/.test(text)) return 'gws';
		return 'track';
	}
	const h = s.split(/\r?\n/)[0].toLowerCase();
	if (/rssi|snr/.test(h)) return 'ups';
	if (/gateway|^"?id|eui/.test(h) && !/time/.test(h)) return 'gws';
	return 'track';
}
