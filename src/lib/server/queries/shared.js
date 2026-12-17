/**
 * Bausteine, die mehrere Auswertungen teilen.
 */

import { VIENNA_TODAY, query, viennaDate } from '#lib/server/db.js';

/**
 * "Aktiv" heißt: der Nutzer hat im Zeitraum etwas getan, das die Datenbank
 * sieht. Sessions allein reichen nicht (abgelaufene werden gelöscht, und
 * `lastActiveAt` hält nur den letzten Zeitpunkt), daher zusätzlich
 * Änderungsprotokoll und erfolgreiche Logins.
 *
 * Wer nur gelesen hat, fehlt an früheren Tagen trotzdem. Für DAU, WAU und MAU
 * deshalb `active-users.js` verwenden, das OpenPanel dazunimmt.
 *
 * Liefert eine Unterabfrage mit den Spalten `"userId"` und `at`.
 */
export const ACTIVITY_SOURCE = `(
	SELECT "userId", "lastActiveAt" AS at FROM sessions
	UNION ALL
	SELECT "userId", "createdAt" AS at FROM sessions
	UNION ALL
	SELECT "userId", "createdAt" AS at FROM company_audit_logs WHERE "userId" IS NOT NULL
	UNION ALL
	SELECT "userId", "createdAt" AS at FROM login_attempts WHERE success AND "userId" IS NOT NULL
)`;

/**
 * Anfang von `email_logs.error` bei Rundmail-Zeilen, deren Ausgang bei
 * Lettermint unklar ist (bleiben `PENDING`, siehe `sendChunk`).
 */
export const BROADCAST_UNCLEAR_PREFIX = 'Unklar, ob angenommen:';

/**
 * SQL-Bedingung (Alias `l` für `email_logs`): Rundmail-Zeile mit unklarem
 * Ausgang. Solche Zeilen hängen nicht, sie warten auf eine Prüfung in
 * Lettermint und stehen unter /rundmail als „Unklar“. Nie NULL (sonst
 * wäre `NOT …` für Zeilen ohne Fehlertext ebenfalls NULL).
 */
export const BROADCAST_UNCLEAR_SQL = `(l.type = 'broadcast' AND l.status = 'PENDING' AND coalesce(l.error, '') LIKE '${BROADCAST_UNCLEAR_PREFIX}%')`;

/**
 * `lastSyncSource` eines Abos, das ein Admin unter /verwaltung ohne Stripe
 * freigeschaltet hat (Freunde, interne Teams). Die App kennt sonst nur
 * `redirect`, `webhook` und `app`.
 */
export const COMPED_SOURCE = 'admin';

/**
 * Freigeschaltet: aktiv, ohne dass jemand zahlt. Zählt nie als Umsatz.
 * Das sind Freischaltungen aus /verwaltung und Abos, die jemand direkt in
 * der Datenbank auf aktiv gesetzt hat: Die erkennt man daran, dass es kein
 * Stripe-Abo dazu gibt. Gleiche Regel wie `isComped()` in
 * `manage/operations.js`. Nie NULL.
 *
 * @param {string} alias Alias von `company_subscriptions`
 * @returns {string}
 */
export function compedSql(alias) {
	return `(${alias}.status = 'ACTIVE' AND (coalesce(${alias}."lastSyncSource", '') = '${COMPED_SOURCE}' OR ${alias}."stripeSubscriptionId" IS NULL))`;
}

/**
 * Zahlend über Stripe (inklusive offener Zahlung), ohne Freischaltungen.
 *
 * @param {string} alias Alias von `company_subscriptions`
 * @returns {string}
 */
export function payingSql(alias) {
	return `(${alias}.status IN ('ACTIVE', 'PAST_DUE') AND NOT ${compedSql(alias)})`;
}

/**
 * Testphase vorbei, ohne Abo. Die App lässt solche Abos auf `TRIALING`
 * stehen und rechnet mit `trialEndsAt`; `TRIAL_EXPIRED` setzt sie nur, wenn
 * ein Login schon einmal getestet hat. Nie NULL.
 *
 * @param {string} alias Alias von `company_subscriptions`
 * @returns {string}
 */
export function trialExpiredSql(alias) {
	return `(${alias}.status = 'TRIAL_EXPIRED' OR (${alias}.status = 'TRIALING' AND coalesce(${alias}."trialEndsAt" <= now() AT TIME ZONE 'UTC', FALSE)))`;
}

/**
 * Im Test: läuft noch oder hat noch nicht begonnen (Onboarding offen, dann
 * ist `trialEndsAt` leer).
 *
 * @param {string} alias Alias von `company_subscriptions`
 * @returns {string}
 */
export function trialingSql(alias) {
	return `(${alias}.status = 'TRIALING' AND NOT ${trialExpiredSql(alias)})`;
}

/**
 * Abo-Status für die Anzeige: wie in der App, dazu `COMPED` für
 * Freischaltungen und `TRIAL_EXPIRED` für jeden beendeten Test.
 *
 * @param {string} alias Alias von `company_subscriptions`
 * @returns {string}
 */
export function statusSql(alias) {
	return `CASE WHEN ${compedSql(alias)} THEN 'COMPED' WHEN ${trialExpiredSql(alias)} THEN 'TRIAL_EXPIRED' ELSE ${alias}.status::text END`;
}

/**
 * Ein Login gehört über `company_memberships` zu Unternehmen: als Inhaber
 * (OWNER, höchstens eines) oder als Mitglied (MEMBER) mit einzelnen
 * Berechtigungen in beliebig vielen. Jedes Unternehmen hat genau einen
 * Inhaber.
 *
 * Inhaber `u` zum Unternehmen `c`. Unternehmen ohne Inhaber fallen heraus.
 */
export const OWNER_OF_COMPANY = `JOIN company_memberships om ON om."companyId" = c.id AND om.role = 'OWNER'
	JOIN users u ON u.id = om."userId"`;

/**
 * Eigenes Unternehmen `c` zum Login `u`, sonst lauter NULL (eingeladene
 * Logins ohne eigenes Unternehmen).
 */
export const OWNED_COMPANY = `LEFT JOIN company_memberships om ON om."userId" = u.id AND om.role = 'OWNER'
	LEFT JOIN companies c ON c.id = om."companyId"`;

/**
 * Anzahl fremder Unternehmen des Logins `u`, als Spalte `"otherCompanies"`.
 */
export const OTHER_COMPANIES = `(SELECT count(*) FROM company_memberships m
	WHERE m."userId" = u.id AND m.role <> 'OWNER') AS "otherCompanies"`;

/**
 * @typedef {Object} DayPoint
 * @property {string} day `YYYY-MM-DD` (Wiener Kalendertag)
 * @property {number} value
 */

/**
 * Tagesreihe der letzten `days` Tage (inklusive heute), lückenlos mit 0
 * aufgefüllt.
 *
 * @param {{ days: number, source: string, column: string, valueExpression?: string, where?: string, params?: unknown[] }} options
 *   `source` ist eine Tabelle oder Unterabfrage mit Alias `t`, `column` die
 *   UTC-Zeitspalte (z. B. `t."createdAt"`). Standardwert ist `count(*)`.
 * @returns {Promise<DayPoint[]>}
 */
export async function dailySeries({
	days,
	source,
	column,
	valueExpression = 'count(*)',
	where = 'TRUE',
	params = []
}) {
	const rows = await query(
		`WITH series AS (
			SELECT generate_series(${VIENNA_TODAY} - ($${params.length + 1}::int - 1), ${VIENNA_TODAY}, interval '1 day')::date AS day
		),
		counts AS (
			SELECT ${viennaDate(column)} AS day, ${valueExpression} AS value
			FROM ${source}
			WHERE ${where} AND ${viennaDate(column)} > ${VIENNA_TODAY} - $${params.length + 1}::int
			GROUP BY 1
		)
		SELECT to_char(series.day, 'YYYY-MM-DD') AS day, coalesce(counts.value, 0) AS value
		FROM series LEFT JOIN counts USING (day)
		ORDER BY series.day`,
		[...params, days]
	);
	return rows.map((row) => ({ day: row.day, value: Number(row.value) }));
}

/**
 * Erlaubte Zeiträume für Auswertungen in Tagen.
 */
export const RANGE_OPTIONS = [7, 30, 90];

/**
 * @param {URL} url
 * @param {number} [fallback]
 * @returns {number}
 */
export function parseRange(url, fallback = 30) {
	const value = Number(url.searchParams.get('range'));
	return RANGE_OPTIONS.includes(value) ? value : fallback;
}
