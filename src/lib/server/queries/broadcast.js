/**
 * Lesende Abfragen für /rundmail. Geschrieben wird nur in
 * `src/lib/server/manage/operations.js`.
 */

import { query } from '#lib/server/db.js';
import { audienceGroup } from '#lib/broadcast/audience.js';
import { statusSql } from './shared.js';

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
 * @property {string} companyId
 * @property {string | null} companyName
 */

/**
 * Empfänger frisch aus der Datenbank, nur die übergebenen IDs. Unbekannte
 * IDs fehlen im Ergebnis.
 *
 * @param {string[]} ids
 * @returns {Promise<BroadcastRecipient[]>}
 */
export function getRecipientsByIds(ids) {
	if (ids.length === 0) return Promise.resolve([]);
	return query(
		`SELECT u.id, u.email, u."firstName", u."lastName", u."companyId", c."companyName"
		FROM users u
		LEFT JOIN companies c ON c.id = u."companyId"
		WHERE u.id = ANY($1::text[])
		ORDER BY u."createdAt"`,
		[ids]
	);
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
 * @property {number} pending
 */

/**
 * Bisherige Rundmails, aus `email_logs` (Typ `broadcast`) nach
 * `metadata.broadcastId` gruppiert. Der Inhalt selbst wird nicht
 * gespeichert, nur Betreff, Auswahl und Admin.
 *
 * @param {number} [limit]
 * @returns {Promise<BroadcastHistoryRow[]>}
 */
export function listBroadcasts(limit = 50) {
	return query(
		`SELECT l.metadata->>'broadcastId' AS "broadcastId",
			max(l.metadata->>'subject') AS subject,
			max(l.metadata->>'mode') AS mode,
			max(l.metadata->>'audience') AS audience,
			max(l.metadata->>'adminEmail') AS "adminEmail",
			min(l."createdAt") AS "createdAt",
			max(l."sentAt") AS "lastSentAt",
			count(*) AS total,
			count(*) FILTER (WHERE l.status = 'SENT') AS sent,
			count(*) FILTER (WHERE l.status = 'FAILED') AS failed,
			count(*) FILTER (WHERE l.status = 'SKIPPED') AS skipped,
			count(*) FILTER (WHERE l.status = 'PENDING') AS pending
		FROM email_logs l
		WHERE l.type = 'broadcast' AND l.metadata ? 'broadcastId'
		GROUP BY 1
		ORDER BY min(l."createdAt") DESC
		LIMIT $1`,
		[limit]
	);
}
