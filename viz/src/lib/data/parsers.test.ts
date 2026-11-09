import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { classify, parseGateways, parseTime, parseTrack, parseUplinks } from './parsers';

const exports = (f: string) => readFileSync(new URL(`../../../../balloon-uplink-replay/exports/${f}`, import.meta.url), 'utf8');

describe('parsers', () => {
	it('reads Postgres timestamps with a short offset', () => {
		expect(parseTime('2026-10-28 10:01:41+00')).toBe(Date.UTC(2026, 9, 28, 10, 1, 41));
	});

	it('reads our locations.csv export as a track (misspelled column names included)', () => {
		const text = exports('locations.csv');
		expect(classify(text)).toBe('track');
		const tr = parseTrack(text, 'locations.csv');
		expect(tr.length).toBeGreaterThan(300);
		expect(tr[0]).toMatchObject({ lat: 55.37095, lon: 10.44026, alt: 259 });
	});

	it('reads our gateways.csv export', () => {
		const text = exports('gateways.csv');
		expect(classify(text)).toBe('gws');
		// 77 of 417 registry rows have a location; the rest of the 111 come from reception metadata
		expect(parseGateways(text, 'gateways.csv')).toHaveLength(77);
	});

	it('groups a reception CSV into uplinks', () => {
		const csv = 'time,sf,gateway,rssi,snr,fcnt\n2026-10-28T10:00:00Z,7,a,-100,5,1\n2026-10-28T10:00:00Z,7,b,-110,-2,1\n2026-10-28T10:00:20Z,8,a,-105,1,2\n';
		expect(classify(csv)).toBe('ups');
		const { ups } = parseUplinks(csv, 'r.csv');
		expect(ups).toHaveLength(2);
		expect(ups[0].rx).toHaveLength(2);
		expect(ups[0].fcnt).toBe(1);
	});

	it('reads a TTN uplink message', () => {
		const msg = JSON.stringify({
			received_at: '2026-10-28T10:00:00Z',
			uplink_message: {
				f_cnt: 12,
				settings: { data_rate: { lora: { spreading_factor: 7 } } },
				rx_metadata: [{ gateway_ids: { gateway_id: 'gw-1' }, rssi: -99, snr: 6.5, location: { latitude: 55.4, longitude: 10.4 } }]
			}
		});
		const { ups, gwsFound } = parseUplinks(msg, 'm.json');
		expect(ups[0]).toMatchObject({ sf: 7, fcnt: 12, rx: [{ gw: 'gw-1', rssi: -99, snr: 6.5 }] });
		expect(gwsFound[0].id).toBe('gw-1');
	});
});
