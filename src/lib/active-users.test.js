import { describe, expect, it } from 'vitest';
import { activeUserStats, activityDays } from './active-users.js';

/** @param {number} count */
function lastDays(count) {
	const end = Date.UTC(2026, 11, 17);
	return Array.from({ length: count }, (_, index) =>
		new Date(end - (count - 1 - index) * 86_400_000).toISOString().slice(0, 10)
	);
}

const days = lastDays(activityDays(7));
/** @param {number} ago */
const ago = (ago) => days[days.length - 1 - ago];

describe('activityDays', () => {
	it('reicht für den Vergleich mit den 30 Tagen davor', () => {
		expect(activityDays(7)).toBe(60);
		expect(activityDays(30)).toBe(60);
	});

	it('gibt jedem Tag des Zeitraums ein volles 30-Tage-Fenster', () => {
		expect(activityDays(90)).toBe(119);
	});
});

describe('activeUserStats', () => {
	it('zählt jede Person pro Fenster einmal, auch aus zwei Quellen', () => {
		const stats = activeUserStats({
			days,
			range: 7,
			activity: [
				{ day: ago(0), userId: 'a' },
				{ day: ago(0), userId: 'a' },
				{ day: ago(3), userId: 'a' },
				{ day: ago(3), userId: 'b' },
				{ day: ago(20), userId: 'b' }
			]
		});
		expect(stats.dau).toBe(1);
		expect(stats.dauYesterday).toBe(0);
		expect(stats.wau).toBe(2);
		expect(stats.mau).toBe(2);
	});

	it('trennt die Fenster genau an ihren Grenzen', () => {
		const stats = activeUserStats({
			days,
			range: 7,
			activity: [
				{ day: ago(6), userId: 'woche' },
				{ day: ago(7), userId: 'vorwoche' },
				{ day: ago(13), userId: 'vorwoche2' },
				{ day: ago(14), userId: 'davor' },
				{ day: ago(29), userId: 'monat' },
				{ day: ago(30), userId: 'vormonat' },
				{ day: ago(59), userId: 'vormonat2' }
			]
		});
		expect(stats.wau).toBe(1);
		expect(stats.wauPrevious).toBe(2);
		expect(stats.mau).toBe(5);
		expect(stats.mauPrevious).toBe(2);
	});

	it('liefert einen Punkt pro Tag mit rollierenden Werten', () => {
		const { points } = activeUserStats({
			days,
			range: 7,
			activity: [
				{ day: ago(8), userId: 'a' },
				{ day: ago(2), userId: 'b' }
			]
		});
		expect(points).toHaveLength(7);
		expect(points[0]).toEqual({ day: ago(6), dau: 0, wau: 1, mau: 1 });
		expect(points[4]).toEqual({ day: ago(2), dau: 1, wau: 2, mau: 2 });
		expect(points[6]).toEqual({ day: ago(0), dau: 0, wau: 1, mau: 2 });
	});

	it('rechnet die Bindung aus dem Tagesschnitt der letzten 30 Tage', () => {
		const stats = activeUserStats({
			days,
			range: 7,
			activity: Array.from({ length: 15 }, (_, index) => ({ day: ago(index), userId: 'a' }))
		});
		expect(stats.dauAverage).toBe(0.5);
		expect(stats.stickiness).toBe(0.5);
	});

	it('ignoriert Tage außerhalb und kommt ohne Aktive aus', () => {
		const stats = activeUserStats({
			days,
			range: 7,
			activity: [{ day: '2020-01-01', userId: 'a' }]
		});
		expect(stats.mau).toBe(0);
		expect(stats.stickiness).toBeNull();
	});
});
