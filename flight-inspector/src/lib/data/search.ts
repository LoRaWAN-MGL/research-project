import type { TrackPoint } from './types';

/** First index with arr[i].t >= t. */
export function lowerBound(arr: readonly { t: number }[], t: number): number {
	let lo = 0, hi = arr.length;
	while (lo < hi) {
		const m = (lo + hi) >> 1;
		if (arr[m].t < t) lo = m + 1;
		else hi = m;
	}
	return lo;
}

/** First index with arr[i].t > t, i.e. the number of items at or before t. */
export function upperBound(arr: readonly { t: number }[], t: number): number {
	let lo = 0, hi = arr.length;
	while (lo < hi) {
		const m = (lo + hi) >> 1;
		if (arr[m].t <= t) lo = m + 1;
		else hi = m;
	}
	return lo;
}

/** Linear interpolation along the track, clamped to its ends. */
export function trackAt(track: readonly TrackPoint[], t: number): TrackPoint | null {
	if (!track.length) return null;
	if (t <= track[0].t) return track[0];
	const last = track[track.length - 1];
	if (t >= last.t) return last;
	const i = lowerBound(track, t);
	const a = track[i - 1], b = track[i];
	const k = (t - a.t) / (b.t - a.t || 1);
	return { t, lat: a.lat + (b.lat - a.lat) * k, lon: a.lon + (b.lon - a.lon) * k, alt: a.alt + (b.alt - a.alt) * k };
}
