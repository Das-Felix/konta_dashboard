/**
 * Aktive Nutzer (DAU, WAU, MAU) aus zwei Quellen.
 *
 * Die Datenbank allein zählt rückwirkend zu wenig: Eine Session kennt nur
 * ihren letzten Zeitpunkt, wer Konta also nur geöffnet und gelesen hat, fehlt
 * an früheren Tagen. OpenPanel kennt diese Aufrufe, und die `profileId` ist
 * die User-ID, also lassen sich beide pro Person und Tag zusammenlegen.
 */

import { VIENNA_TODAY, query, viennaDate, viennaDayStart } from '#lib/server/db.js';
import { activeUserStats, activityDays } from '#lib/active-users.js';
import { getChart, isOpenPanelConfigured } from '#lib/server/openpanel.js';
import { ACTIVITY_SOURCE } from './shared.js';

/**
 * @typedef {Object} DatabaseActivity
 * @property {number} range
 * @property {string[]} days
 * @property {{ day: string, userId: string }[]} activity
 * @property {string[]} userIds alle Logins
 */

/**
 * `complete`: ist auch OpenPanel eingerechnet? Sonst fehlen in der
 * Vergangenheit Personen, die nur gelesen haben.
 *
 * @typedef {import('#lib/active-users.js').ActiveUserStats & { complete: boolean }} ActiveUsers
 */

/**
 * @param {number} range Tage, die der Verlauf zeigt
 * @returns {Promise<DatabaseActivity>}
 */
export async function getDatabaseActivity(range) {
	const count = activityDays(range);
	const [days, activity, users] = await Promise.all([
		query(
			`SELECT to_char(day, 'YYYY-MM-DD') AS day
			FROM generate_series(${VIENNA_TODAY} - ($1::int - 1), ${VIENNA_TODAY}, interval '1 day') AS day
			ORDER BY 1`,
			[count]
		),
		query(
			`SELECT DISTINCT to_char(${viennaDate('t.at')}, 'YYYY-MM-DD') AS day, t."userId"
			FROM ${ACTIVITY_SOURCE} t
			WHERE t.at >= ${viennaDayStart(count - 1)}`
		),
		query('SELECT id FROM users')
	]);
	return {
		range,
		days: days.map((row) => row.day),
		activity: activity.map((row) => ({ day: row.day, userId: row.userId })),
		userIds: users.map((row) => row.id)
	};
}

/**
 * Legt die Seitenaufrufe aus OpenPanel dazu und rechnet. Wirft nie, damit
 * Seiten das Ergebnis streamen können: ohne OpenPanel zählt die Datenbank.
 *
 * @param {DatabaseActivity} database
 * @returns {Promise<ActiveUsers>}
 */
export async function withOpenPanel({ range, days, activity, userIds }) {
	const views = isOpenPanelConfigured()
		? await getChart({
				events: [{ name: 'screen_view' }],
				days: days.length,
				breakdown: 'profile_id'
			})
		: null;
	if (!views?.ok) return { ...activeUserStats({ days, activity, range }), complete: false };

	// Ohne Login vergibt OpenPanel eigene Kennungen, die zählen nicht.
	const known = new Set(userIds);
	const viewed = views.data
		.filter((series) => known.has(series.name))
		.flatMap((series) =>
			series.points
				.filter((point) => point.value > 0)
				.map((point) => ({ day: point.day, userId: series.name }))
		);
	return {
		...activeUserStats({ days, activity: [...activity, ...viewed], range }),
		complete: true
	};
}

/**
 * @param {number} range
 * @returns {Promise<ActiveUsers>}
 */
export async function getActiveUsers(range) {
	return withOpenPanel(await getDatabaseActivity(range));
}
