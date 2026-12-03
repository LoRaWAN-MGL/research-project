/**
 * Canvas PNGs carry no physical size, so Word and LaTeX guess one (96 or 72 dpi) and place a 300 dpi
 * figure several times too large. Adding a pHYs chunk makes the image arrive at its intended size.
 */
export function setPngDpi(png: Uint8Array, dpi: number): Uint8Array<ArrayBuffer> {
	const AFTER_IHDR = 33; // 8 byte signature + 25 byte IHDR chunk
	const ppm = Math.round(dpi / 0.0254);
	const chunk = new Uint8Array(21);
	const view = new DataView(chunk.buffer);
	view.setUint32(0, 9); // data length
	chunk.set([0x70, 0x48, 0x59, 0x73], 4); // "pHYs"
	view.setUint32(8, ppm);
	view.setUint32(12, ppm);
	chunk[16] = 1; // unit: metre
	view.setUint32(17, crc32(chunk.subarray(4, 17)));
	const out = new Uint8Array(png.length + chunk.length);
	out.set(png.subarray(0, AFTER_IHDR));
	out.set(chunk, AFTER_IHDR);
	out.set(png.subarray(AFTER_IHDR), AFTER_IHDR + chunk.length);
	return out;
}

export function crc32(data: Uint8Array): number {
	let c = 0xffffffff;
	for (const byte of data) {
		c ^= byte;
		for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
	}
	return (c ^ 0xffffffff) >>> 0;
}
