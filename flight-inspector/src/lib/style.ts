/** Colours, ranges and number formatting shared by the scene, timeline and panel. */
import type { Reception } from './data/types';

export type Rgb = [number, number, number];
export type ColorBy = 'rssi' | 'snr' | 'sf';

export const SFS = [7, 8, 9, 10, 11, 12] as const;
export const SF_COL: Record<number, string> = {
	7: '#2EC4B6', 8: '#3FA7F5', 9: '#7B86FF', 10: '#B072FF', 11: '#E35FCF', 12: '#FF6B8E'
};
/** SNR demodulation floor per SF (dB). */
export const SF_THR: Record<number, number> = { 7: -7.5, 8: -10, 9: -12.5, 10: -15, 11: -17.5, 12: -20 };
export const RAMP = ['#E5484D', '#F2A93B', '#4CC38A', '#36B5E8'];
export const RANGE = { rssi: [-135, -70], snr: [-20, 10] } as const;
const GREY: Rgb = [0.6, 0.6, 0.6];

/** Colours of the value ramp (weak to strong) and of the spreading factors. */
export interface Palette { ramp: string[]; sf: Record<number, string> }
export const SCREEN_PALETTE: Palette = { ramp: RAMP, sf: SF_COL };
/**
 * For printed figures: samples of viridis, whose lightness changes steadily, so values stay ordered for
 * colour-blind readers and in greyscale. The palest yellows are left out; they vanish on white.
 */
export const PRINT_PALETTE: Palette = {
	ramp: ['#440154', '#414487', '#2a788e', '#22a884', '#7ad151', '#bddf26'],
	// plasma, so that spreading factor never looks like a value on the RSSI/SNR ramp
	sf: { 7: '#fdae32', 8: '#ed7953', 9: '#cc4778', 10: '#9c179e', 11: '#5c01a6', 12: '#0d0887' }
};

export function hexToRgb(h: string): Rgb {
	h = h.replace('#', '');
	return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
}
export const sfRgb = (sf: number | null | undefined, pal = SCREEN_PALETTE): Rgb => hexToRgb((sf != null && pal.sf[sf]) || '#999999');
export const rgbCss = (c: Rgb) => `rgb(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)})`;

export function rampColor(f: number, ramp = RAMP): Rgb {
	f = Math.min(1, Math.max(0, f)) * (ramp.length - 1);
	const i = Math.min(Math.floor(f), ramp.length - 2), k = f - i;
	const a = hexToRgb(ramp[i]), b = hexToRgb(ramp[i + 1]);
	return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

/** Colour of a value on the RSSI or SNR ramp. */
export function valueRgb(by: 'rssi' | 'snr', v: number | null | undefined, pal = SCREEN_PALETTE): Rgb {
	if (v == null || isNaN(v)) return GREY;
	const [lo, hi] = RANGE[by];
	return rampColor((v - lo) / (hi - lo), pal.ramp);
}

/** Colour of one reception under the current colour mode. */
export function metricRgb(by: ColorBy, rx: Pick<Reception, 'rssi' | 'snr'>, sf: number | null, pal = SCREEN_PALETTE): Rgb {
	return by === 'sf' ? sfRgb(sf, pal) : valueRgb(by, by === 'rssi' ? rx.rssi : rx.snr, pal);
}

export const minus = (v: number) => (v < 0 ? '−' : '') + Math.abs(v);
export function fmtDb(v: number | null | undefined, unit: string): string {
	if (v == null || isNaN(v)) return 'n/a';
	return (minus(+v.toFixed(1)) + ' ' + unit).trim();
}
export function fmtT(ms: number): string {
	const s = Math.max(0, Math.round(ms / 1000));
	const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
	return `${h}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}
export const fmtKm = (k: number | null | undefined) => (k == null ? 'n/a' : (k < 10 ? k.toFixed(1) : Math.round(k)) + ' km');
export const fmtAlt = (m: number) => (m >= 1000 ? (m / 1000).toFixed(2) + ' km' : Math.round(m) + ' m');

export function cssVar(name: string): string {
	return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}
