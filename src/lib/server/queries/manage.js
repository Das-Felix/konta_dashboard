/**
 * Lesende Abfragen für /verwaltung. Geschrieben wird nur in
 * `src/lib/server/manage/operations.js`.
 */

import { query, queryOne } from '#lib/server/db.js';
import { OWNER_OF_COMPANY, compedSql, statusSql } from './shared.js';

/**
 * @typedef {Object} ManagedCompanyRow
 * @property {string} id
 * @property {string | null} companyName
 * @property {string[]} featureFlags
 * @property {string} userId
 * @property {string} firstName
 * @property {string} lastName
 * @property {string} email
 * @property {string | null} status
 * @property {string | null} plan
 */

const COLUMNS = `c.id, c."companyName", c."featureFlags"::text[] AS "featureFlags",
	u.id AS "userId", u."firstName", u."lastName", u.email,
	${statusSql('s')} AS status, s.plan`;

/**
 * Werte des Enums `FeatureFlag`, in Enum-Reihenfolge. Aus der Datenbank,
 * damit neue Flags der App ohne Änderung hier auftauchen.
 *
 * @returns {Promise<string[]>}
 */
export async function getFeatureFlagValues() {
	const rows = await query(`SELECT unnest(enum_range(NULL::"FeatureFlag"))::text AS flag`);
	return rows.map((row) => String(row.flag));
}

/**
 * Unternehmen, die Feature-Flags haben oder freigeschaltet sind.
 *
 * @returns {Promise<ManagedCompanyRow[]>}
 */
export function listManagedCompanies() {
	return query(
		`SELECT ${COLUMNS}
		FROM companies c
		${OWNER_OF_COMPANY}
		LEFT JOIN company_subscriptions s ON s."companyId" = c.id
		WHERE cardinality(c."featureFlags") > 0 OR ${compedSql('s')}
		ORDER BY lower(coalesce(c."companyName", u."lastName"))`
	);
}

/**
 * Suche nach Name, E-Mail, Unternehmen oder ID (Nutzer oder Unternehmen).
 *
 * @param {string} search
 * @returns {Promise<ManagedCompanyRow[]>}
 */
export function searchCompanies(search) {
	const term = search.trim();
	const like = `%${term.replace(/[%_\\]/g, (char) => `\\${char}`)}%`;
	return query(
		`SELECT ${COLUMNS}
		FROM companies c
		${OWNER_OF_COMPANY}
		LEFT JOIN company_subscriptions s ON s."companyId" = c.id
		WHERE c."companyName" ILIKE $1 OR c.id = $2
			OR EXISTS (
				SELECT 1 FROM company_memberships mm JOIN users m ON m.id = mm."userId"
				WHERE mm."companyId" = c.id AND (
					m.email ILIKE $1 OR m."firstName" || ' ' || m."lastName" ILIKE $1 OR m.id = $2
				)
			)
		ORDER BY c.id
		LIMIT 10`,
		[like, term]
	);
}

/**
 * @typedef {ManagedCompanyRow & {
 *   rawStatus: string | null,
 *   lastSyncSource: string | null,
 *   stripeSubscriptionId: string | null,
 *   trialEndsAt: Date | null,
 *   billingInterval: string | null
 * }} ManageCompany
 */

/**
 * Ein Unternehmen mit allem, was /verwaltung anzeigt und als Versionsmarke
 * mitschickt.
 *
 * @param {string} companyId
 * @returns {Promise<ManageCompany | null>}
 */
export function getManageCompany(companyId) {
	return queryOne(
		`SELECT ${COLUMNS}, s.status::text AS "rawStatus", s."lastSyncSource",
			s."stripeSubscriptionId", s."trialEndsAt", s."billingInterval"
		FROM companies c
		${OWNER_OF_COMPANY}
		LEFT JOIN company_subscriptions s ON s."companyId" = c.id
		WHERE c.id = $1`,
		[companyId]
	);
}
