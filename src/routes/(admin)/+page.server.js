import {
	getFunnel,
	getOverviewKpis,
	getRecentSignups,
	getSignupSeries
} from '#lib/server/queries/overview.js';
import { getDatabaseActivity, withOpenPanel } from '#lib/server/queries/active-users.js';
import { getAuditFeed } from '#lib/server/queries/activity.js';
import { parseRange } from '#lib/server/queries/shared.js';
import {
	WEBSITE,
	getBreakdown,
	getOverview,
	isOpenPanelConfigured,
	periodRange,
	shiftDay
} from '#lib/server/openpanel.js';
import { formatDateWithWeekday, greetingFor, viennaDayKey } from '#lib/format.js';

/**
 * Landingpage-Besucher aus OpenPanel: heute und gestern, der gewählte Zeitraum, der Zeitraum davor zum Vergleich
 * und die wichtigsten Quellen.
 *
 * @param {number} range
 */
async function loadWebsite(range) {
	const [recent, current, previous, sources] = await Promise.all([
		// 14 Tage, obwohl nur zwei gebraucht werden: bei sehr kurzen Zeiträumen
		// liefert OpenPanel Stunden statt Tage.
		getOverview(periodRange(14), WEBSITE),
		getOverview(periodRange(range), WEBSITE),
		getOverview(periodRange(range, 1), WEBSITE),
		getBreakdown('referrer_name', range, { project: WEBSITE, limit: 6 })
	]);
	if (!recent.ok) return { ok: /** @type {const} */ (false), error: recent.error };
	if (!current.ok) return { ok: /** @type {const} */ (false), error: current.error };

	const today = viennaDayKey(new Date());
	/** @type {Map<string, number>} */
	const byDay = new Map(recent.data.points.map((point) => [point.day, point.visitors]));

	return {
		ok: /** @type {const} */ (true),
		today: byDay.get(today) ?? 0,
		yesterday: byDay.get(shiftDay(today, 1)) ?? 0,
		visitors: current.data.totals.visitors,
		previousVisitors: previous.ok ? previous.data.totals.visitors : null,
		points: current.data.points,
		sources: sources.ok ? sources.data : []
	};
}

/** @type {import('./$types').PageServerLoad} */
export async function load({ url }) {
	const range = parseRange(url, 30);

	const [kpis, signupsDouble, activity, recentSignups, funnel, feed] = await Promise.all([
		getOverviewKpis(),
		// Doppelter Zeitraum: die erste Hälfte ist der Vergleichszeitraum.
		getSignupSeries(range * 2),
		getDatabaseActivity(range),
		getRecentSignups(7),
		getFunnel(range),
		getAuditFeed({ limit: 7 })
	]);

	const signups = signupsDouble.slice(range);
	const sum = (/** @type {{ value: number }[]} */ points) =>
		points.reduce((total, point) => total + point.value, 0);

	const now = new Date();

	return {
		greeting: greetingFor(now),
		dateLabel: formatDateWithWeekday(now),
		range,
		kpis,
		signups,
		signupTotal: sum(signups),
		signupPreviousTotal: sum(signupsDouble.slice(0, range)),
		recentSignups,
		funnel,
		feed: feed.rows,
		// Nicht abwarten: beides kommt als Stream nach, damit eine langsame API
		// die Übersicht nicht blockiert.
		active: withOpenPanel(activity),
		website: isOpenPanelConfigured(WEBSITE) ? loadWebsite(range) : null
	};
}
