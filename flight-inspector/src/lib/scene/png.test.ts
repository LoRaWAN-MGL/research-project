import { describe, expect, it } from 'vitest';
import { crc32, setPngDpi } from './png';

describe('setPngDpi', () => {
	it('computes the standard CRC-32', () => {
		expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
	});
	it('inserts a pHYs chunk after IHDR and keeps the rest', () => {
		const png = Uint8Array.from({ length: 45 }, (_, i) => i);
		const out = setPngDpi(png, 300);
		const view = new DataView(out.buffer);
		expect(out.length).toBe(png.length + 21);
		expect(new TextDecoder().decode(out.subarray(37, 41))).toBe('pHYs');
		expect(view.getUint32(41)).toBe(11811); // 300 dpi in pixels per metre
		expect([...out.subarray(0, 33)]).toEqual([...png.subarray(0, 33)]);
		expect([...out.subarray(54)]).toEqual([...png.subarray(33)]);
	});
});
