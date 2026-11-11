import { trackAt } from './search';
import type { TrackPoint } from './types';

export type Trend = 'up' | 'down' | 'level';

export interface TrendOptions {
	/** Width of the window the vertical speed is measured over, centred on each segment (ms). */
	windowMs?: number;
	/** Vertical speeds within ±this are level flight (m/s). */
	levelMps?: number;
}

/**
 * Climb, descent or level flight for each track segment (i to i+1), so the result has one
 * entry fewer than the track. Measuring over a window instead of per segment keeps GPS
 * altitude noise from flipping the colour, and the interpolated window edges make it
 * independent of the sampling interval.
 */
export function segmentTrends(track: readonly TrackPoint[], opt: TrendOptions = {}): Trend[] {
	const half = (opt.windowMs ?? 60_000) / 2, level = opt.levelMps ?? 0.5;
	const out: Trend[] = [];
	for (let i = 0; i + 1 < track.length; i++) {
		const mid = (track[i].t + track[i + 1].t) / 2;
		const t0 = Math.max(track[0].t, mid - half), t1 = Math.min(track[track.length - 1].t, mid + half);
		const a = trackAt(track, t0)!, b = trackAt(track, t1)!;
		const v = t1 > t0 ? ((b.alt - a.alt) / (t1 - t0)) * 1000 : 0;
		out.push(v > level ? 'up' : v < -level ? 'down' : 'level');
	}
	return out;
}
