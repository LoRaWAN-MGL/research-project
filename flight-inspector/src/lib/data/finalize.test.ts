import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodeFlight, finalize } from './finalize';
import type { FlightFile } from './types';

const flight: FlightFile = JSON.parse(readFileSync(new URL('../../../static/flights/2026-10-28-odense.json', import.meta.url), 'utf8'));

describe('28 Oct 2026 Odense flight', () => {
	const r = finalize(decodeFlight(flight));

	it('matches the numbers in the README', () => {
		expect(r.ups).toHaveLength(91);
		expect(r.lost).toHaveLength(1);
		expect(r.gatewayCount).toBe(478);
		expect(r.gws.size).toBe(395); // after merging ../gateways.csv (scripts/merge_gateways.py)
		expect(r.unknownGws.length + [...r.gws.values()].filter((g) => g.total).length).toBe(478);
	});

	it('follows the SF cycle 7 + f_cnt mod 6', () => {
		for (const u of r.ups) expect(u.sf).toBe(7 + (u.fcnt! % 6));
		for (const u of r.lost) expect(u.sf).toBe(7 + (u.fcnt % 6));
	});

	it('places every uplink on the track, in time order', () => {
		for (const u of r.ups) {
			expect(u.lat).toBeTypeOf('number');
			expect(u.t).toBeGreaterThanOrEqual(r.t0);
			expect(u.t).toBeLessThanOrEqual(r.t1);
		}
		expect(r.ups.map((u) => u.t)).toEqual([...r.ups.map((u) => u.t)].sort((a, b) => a - b));
		expect(r.posSource).toBe('track');
	});

	it('builds running maxima per gateway', () => {
		for (const g of r.gws.values()) {
			expect(g.prefix).toHaveLength(g.times.length);
			for (let i = 1; i < g.prefix.length; i++) {
				expect(g.prefix[i].rssi).toBeGreaterThanOrEqual(g.prefix[i - 1].rssi);
				expect(g.prefix[i].d).toBeGreaterThanOrEqual(g.prefix[i - 1].d);
			}
		}
	});

	it('does not modify its input', () => {
		const ds = decodeFlight(flight);
		finalize(ds);
		expect(ds.ups[0].rx[0].gd).toBeUndefined();
	});
});

describe('finalize', () => {
	it('merges duplicate frames from several exports', () => {
		const gws = new Map([['a', { id: 'a', lat: 55, lon: 10, alt: 0 }]]);
		const track = [{ t: 0, lat: 55, lon: 10.1, alt: 100 }, { t: 60_000, lat: 55, lon: 10.2, alt: 500 }];
		const r = finalize({
			track, gws, lost: [], trackFromFile: true,
			ups: [
				{ t: 10_000, sf: 7, fcnt: 1, rx: [{ gw: 'a', rssi: -100, snr: 5 }] },
				{ t: 10_400, sf: 7, fcnt: 1, rx: [{ gw: 'a', rssi: -100, snr: 5 }, { gw: 'b', rssi: -120, snr: -3 }] }
			]
		});
		expect(r.ups).toHaveLength(1);
		expect(r.ups[0].rx.map((x) => x.gw)).toEqual(['a', 'b']);
		expect(r.unknownGws).toEqual(['b']);
		expect(r.ups[0].best).toBe(-100);
	});

	it('falls back to payload positions without a track', () => {
		const r = finalize({
			track: [], gws: new Map(), lost: [], trackFromFile: false,
			ups: [{ t: 1000, sf: 9, fcnt: 2, rx: [{ gw: 'x', rssi: -90, snr: 1 }], p: { lat: 55.4, lon: 10.4, alt: 300 } }]
		});
		expect(r.posSource).toBe('payload');
		expect(r.track).toHaveLength(1);
		expect(r.ups[0].alt).toBe(300);
	});
});
