/**
 * Lesende Abfragen für /rundmail. Geschrieben wird nur in
 * `src/lib/server/manage/operations.js`.
 */

import { query } from '#lib/server/db.js';
import { audienceGroup } from '#lib/broadcast/audience.js';
import { scheduleTime } from '#lib/broadcast/schedule.js';
import { BROADCAST_UNCLEAR_SQL as UNCLEAR_SQL, statusSql } from './shared.js';

/**
 * Alle Nutzer mit dem, was der Filter auf der Seite braucht. Die Gruppe
 * (Zahlend, Test abgelaufen, ...) wird hier aus `statusSql()` und dem
 * Testende berechnet.
 *
 * @returns {Promise<import('#lib/broadcast/audience.js').AudienceUser[]>}
 */
export async function listAudience() {
	const rows = await query(
		`SELECT u.id, u."firstName", u."lastName", u.email, c."companyName",
			${statusSql('s')} AS status, s."trialEndsAt",
			u."marketingConsentAt" IS NOT NULL AS marketing,
			u."emailVerifiedAt" IS NOT NULL AS verified,
			u."onboardingCompletedAt" IS NOT NULL AS onboarded
		FROM users u
		LEFT JOIN companies c ON c.id = u."companyId"
		LEFT JOIN company_subscriptions s ON s."companyId" = u."companyId"
		ORDER BY u."createdAt" DESC`
	);
	const now = new Date();
	return rows.map((row) => ({
		id: String(row.id),
		firstName: row.firstName ?? '',
		lastName: row.lastName ?? '',
		email: String(row.email),
		companyName: row.companyName ?? null,
		group: audienceGroup(row.status, row.trialEndsAt, now),
		marketing: Boolean(row.marketing),
		verified: Boolean(row.verified),
		onboarded: Boolean(row.onboarded)
	}));
}

/**
 * @typedef {Object} BroadcastRecipient
 * @property {string} id
 * @property {string} email
 * @property {string} firstName
 * @property {string} lastName
 * @property {string | null} companyId
 * @property {string | null} companyName
 * @property {boolean} marketing Marketing-Einwilligung, Stand jetzt
 * @property {boolean} verified E-Mail bestätigt, Stand jetzt
 */

/**
 * Empfänger frisch aus der Datenbank, nur die übergebenen IDs. Unbekannte
 * IDs fehlen im Ergebnis.
 *
 * @param {string[]} ids
 * @returns {Promise<BroadcastRecipient[]>}
 */
export async function getRecipientsByIds(ids) {
	if (ids.length === 0) return [];
	const rows = await query(
		`SELECT u.id, u.email, u."firstName", u."lastName", u."companyId", c."companyName",
			u."marketingConsentAt" IS NOT NULL AS marketing,
			u."emailVerifiedAt" IS NOT NULL AS verified
		FROM users u
		LEFT JOIN companies c ON c.id = u."companyId"
		WHERE u.id = ANY($1::text[])
		ORDER BY u."createdAt"`,
		[ids]
	);
	return rows.map((row) => ({
		id: String(row.id),
		email: String(row.email),
		firstName: row.firstName ?? '',
		lastName: row.lastName ?? '',
		companyId: row.companyId ?? null,
		companyName: row.companyName ?? null,
		marketing: Boolean(row.marketing),
		verified: Boolean(row.verified)
	}));
}

/**
 * Stand einer Rundmail vor dem Versand (Lese-Pool, also vor dem Code):
 * welche Inhalte schon unter dieser ID verschickt wurden und welche Zeilen
 * es für die Keys schon gibt. Verbindlich prüft das `sendBroadcast` noch
 * einmal in der Schreib-Transaktion.
 *
 * @param {string} broadcastId
 * @param {string[]} keys
 * @returns {Promise<{ hashes: (string | null)[], rows: import('#lib/server/broadcast.js').ExistingRow[] }>}
 */
export async function getBroadcastProgress(broadcastId, keys) {
	const [hashes, rows] = await Promise.all([
		query(
			`SELECT DISTINCT l.metadata->>'contentHash' AS hash
			FROM email_logs l
			WHERE l.type = 'broadcast' AND l.metadata->>'broadcastId' = $1`,
			[broadcastId]
		),
		keys.length === 0
			? Promise.resolve([])
			: query(
					`SELECT "dedupeKey", status::text AS status, attempts
					FROM email_logs WHERE "dedupeKey" = ANY($1::text[])`,
					[keys]
				)
	]);
	return {
		hashes: hashes.map((row) => row.hash ?? null),
		rows: rows.map((row) => ({
			dedupeKey: String(row.dedupeKey),
			status: String(row.status),
			attempts: Number(row.attempts)
		}))
	};
}

/**
 * Andere Rundmails mit genau diesem Inhalt aus den letzten 24 Stunden (gegen
 * doppelten Versand nach verlorener Antwort und neu geladener Seite). Eine
 * geplante zählt auch, solange ihr Zeitpunkt nicht länger als 24 Stunden
 * vorbei ist, selbst wenn sie früher angelegt wurde. Zählt nur Mails, die
 * raus sind oder sein könnten (`SENT`, `PENDING`); eine Rundmail, bei der
 * alles fehlgeschlagen ist, taucht nicht auf.
 *
 * `scheduledAt` steht als ISO-Text in UTC in `metadata` (immer dasselbe
 * Format aus `toISOString()`), der Vergleich als Text mit `COLLATE "C"`
 * ist deshalb chronologisch und kann an kaputten Werten nicht scheitern.
 *
 * @param {string} contentHash
 * @param {string} broadcastId die aktuelle, zählt nicht
 * @returns {Promise<import('#lib/server/broadcast.js').SameContentRow[]>}
 */
export async function findRecentSameContent(contentHash, broadcastId) {
	const since = new Date(Date.now() - 24 * 3_600_000).toISOString();
	const rows = await query(
		`SELECT l.metadata->>'broadcastId' AS "broadcastId", min(l."createdAt") AS "createdAt",
			count(*) AS total, max(l.metadata->>'scheduledAt') AS "scheduledAt"
		FROM email_logs l
		WHERE l.type = 'broadcast'
			AND l.status IN ('SENT', 'PENDING')
			AND l.metadata->>'contentHash' = $1
			AND l.metadata->>'broadcastId' <> $2
			AND (l."createdAt" > now() AT TIME ZONE 'UTC' - interval '24 hours'
				OR (l.metadata->>'scheduledAt') COLLATE "C" > $3)
		GROUP BY 1
		ORDER BY 2 DESC`,
		[contentHash, broadcastId, since]
	);
	return rows.map((row) => ({
		broadcastId: String(row.broadcastId),
		createdAt: new Date(row.createdAt),
		total: Number(row.total),
		scheduledAt: scheduleDate(row.scheduledAt)
	}));
}

/**
 * @param {unknown} value ISO-Text aus `metadata.scheduledAt`
 * @returns {Date | null}
 */
function scheduleDate(value) {
	const time = scheduleTime(value);
	return time === null ? null : new Date(time);
}

/**
 * Alle Rundmail-Mails mit unklarem Ausgang, unabhängig von der Länge der
 * Liste „Bisherige Rundmails“.
 *
 * @returns {Promise<number>}
 */
export async function countUnclearBroadcastMails() {
	const [row] = await query(`SELECT count(*) AS unclear FROM email_logs l WHERE ${UNCLEAR_SQL}`);
	return Number(row?.unclear ?? 0);
}

/**
 * @typedef {Object} BroadcastHistoryRow
 * @property {string} broadcastId
 * @property {string | null} subject
 * @property {string | null} mode
 * @property {string | null} audience
 * @property {string | null} adminEmail
 * @property {Date} createdAt
 * @property {Date | null} lastSentAt
 * @property {number} total
 * @property {number} sent
 * @property {number} failed
 * @property {number} skipped
 * @property {number} pending `PENDING`, auch die unklaren
 * @property {number} unclear `PENDING` mit Unklar-Meldung: unklar, ob Lettermint sie angenommen hat
 * @property {number} withoutMarketing Empfänger ohne Marketing-Einwilligung beim Versand
 * @property {number} withoutVerified Empfänger ohne bestätigte E-Mail beim Versand
 * @property {Date | null} scheduledAt geplanter Versand (`metadata.scheduledAt`),
 *   `null` bei sofortigem Versand. Liegt er in der Zukunft, sind Mails `SENT`
 *   zwar bei Lettermint, aber noch nicht verschickt.
 */

/**
 * Bisherige Rundmails, aus `email_logs` (Typ `broadcast`) nach
 * `metadata.broadcastId` gruppiert. Der Inhalt selbst wird nicht
 * gespeichert, nur Betreff, Auswahl und Admin.
 *
 * @param {number} [limit]
 * @returns {Promise<BroadcastHistoryRow[]>}
 */
export async function listBroadcasts(limit = 50) {
	const rows = await query(
		`SELECT l.metadata->>'broadcastId' AS "broadcastId",
			max(l.metadata->>'subject') AS subject,
			max(l.metadata->>'mode') AS mode,
			max(l.metadata->>'audience') AS audience,
			max(l.metadata->>'adminEmail') AS "adminEmail",
			min(l."createdAt") AS "createdAt",
			max(l."sentAt") AS "lastSentAt",
			max(l.metadata->>'scheduledAt') AS "scheduledAt",
			count(*) AS total,
			count(*) FILTER (WHERE l.status = 'SENT') AS sent,
			count(*) FILTER (WHERE l.status = 'FAILED') AS failed,
			count(*) FILTER (WHERE l.status = 'SKIPPED') AS skipped,
			count(*) FILTER (WHERE l.status = 'PENDING') AS pending,
			count(*) FILTER (WHERE ${UNCLEAR_SQL}) AS unclear,
			coalesce(max((l.metadata->>'withoutMarketing')::int), 0) AS "withoutMarketing",
			coalesce(max((l.metadata->>'withoutVerified')::int), 0) AS "withoutVerified"
		FROM email_logs l
		WHERE l.type = 'broadcast' AND l.metadata ? 'broadcastId'
		GROUP BY 1
		ORDER BY min(l."createdAt") DESC
		LIMIT $1`,
		[limit]
	);
	return /** @type {BroadcastHistoryRow[]} */ (
		rows.map((row) => ({ ...row, scheduledAt: scheduleDate(row.scheduledAt) }))
	);
}
