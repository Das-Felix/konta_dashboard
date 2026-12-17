/**
 * Kennzahlen für die Übersicht.
 */

import { VIENNA_TODAY, query, queryOne, viennaDate, viennaDayStart } from '#lib/server/db.js';
import { monthlyRevenue } from '#lib/plans.js';
import {
	OTHER_COMPANIES,
	OWNED_COMPANY,
	OWNER_OF_COMPANY,
	dailySeries,
	payingSql,
	statusSql,
	trialingSql
} from './shared.js';

/**
 * Nutzer sind Logins (jeder zählt einmal, egal in wie vielen Unternehmen),
 * Onboarding und Abos zählen pro Unternehmen.
 *
 * @typedef {Object} OverviewKpis
 * @property {number} totalUsers
 * @property {number} signupsToday
 * @property {number} signupsYesterday
 * @property {number} signups7d
 * @property {number} signupsPrev7d
 * @property {number} verifiedUsers
 * @property {number} onboardedCompanies
 * @property {number} trialing
 * @property {number} trialsEndingSoon
 * @property {number} paying
 * @property {number} pastDue
 * @property {number} mrr Netto in Euro.
 * @property {number} receiptsToday
 * @property {number} invoicesIssuedToday
 * @property {number} auditEventsToday
 * @property {number} extractionFailed7d
 * @property {number} recurringFailed7d
 * @property {number} emailsFailed7d
 * @property {number} mailImportsFailing Verbundene Postfächer, deren Abruf gerade scheitert.
 */

/**
 * @returns {Promise<OverviewKpis>}
 */
export async function getOverviewKpis() {
	const [users, subs, mrrRows, today] = await Promise.all([
		queryOne(
			`SELECT
				count(*) AS total,
				count(*) FILTER (WHERE ${viennaDate('"createdAt"')} = ${VIENNA_TODAY}) AS today,
				count(*) FILTER (WHERE ${viennaDate('"createdAt"')} = ${VIENNA_TODAY} - 1) AS yesterday,
				count(*) FILTER (WHERE "createdAt" >= ${viennaDayStart(6)}) AS last7,
				count(*) FILTER (WHERE "createdAt" >= ${viennaDayStart(13)} AND "createdAt" < ${viennaDayStart(6)}) AS prev7,
				count(*) FILTER (WHERE "emailVerifiedAt" IS NOT NULL) AS verified,
				(SELECT count(*) FROM companies WHERE "onboardingCompletedAt" IS NOT NULL) AS onboarded
			FROM users`
		),
		queryOne(
			`SELECT
				count(*) FILTER (WHERE ${trialingSql('s')}) AS trialing,
				count(*) FILTER (WHERE ${trialingSql('s')} AND "trialEndsAt" < now() AT TIME ZONE 'UTC' + interval '7 days') AS ending_soon,
				count(*) FILTER (WHERE ${payingSql('s')}) AS paying,
				count(*) FILTER (WHERE status = 'PAST_DUE') AS past_due
			FROM company_subscriptions s`
		),
		query(
			`SELECT plan, "billingInterval" AS interval, count(*) AS count
			FROM company_subscriptions s
			WHERE ${payingSql('s')}
			GROUP BY plan, "billingInterval"`
		),
		queryOne(
			`SELECT
				(SELECT count(*) FROM invoices WHERE source IN ('UPLOADED', 'MANUAL') AND type <> 'INCOME' AND "createdAt" >= ${viennaDayStart(0)}) AS receipts,
				(SELECT count(*) FROM issued_invoices WHERE status = 'ISSUED' AND "issuedAt" >= ${viennaDayStart(0)}) AS issued,
				(SELECT count(*) FROM company_audit_logs WHERE "createdAt" >= ${viennaDayStart(0)}) AS audit,
				(SELECT count(*) FROM invoices WHERE "extractionState" = 'FAILED' AND "createdAt" >= ${viennaDayStart(6)}) AS extraction_failed,
				(SELECT count(*) FROM recurring_invoice_runs WHERE status = 'FAILED' AND "createdAt" >= ${viennaDayStart(6)}) AS recurring_failed,
				(SELECT count(*) FROM email_logs WHERE status = 'FAILED' AND "createdAt" >= ${viennaDayStart(6)}) AS emails_failed,
				(SELECT count(*) FROM mail_import_accounts WHERE enabled AND "disconnectedAt" IS NULL AND status <> 'ACTIVE') AS mail_imports_failing`
		)
	]);

	const mrr = mrrRows.reduce(
		(sum, row) => sum + monthlyRevenue(row.plan, row.interval) * Number(row.count),
		0
	);

	return {
		totalUsers: users?.total ?? 0,
		signupsToday: users?.today ?? 0,
		signupsYesterday: users?.yesterday ?? 0,
		signups7d: users?.last7 ?? 0,
		signupsPrev7d: users?.prev7 ?? 0,
		verifiedUsers: users?.verified ?? 0,
		onboardedCompanies: users?.onboarded ?? 0,
		trialing: subs?.trialing ?? 0,
		trialsEndingSoon: subs?.ending_soon ?? 0,
		paying: subs?.paying ?? 0,
		pastDue: subs?.past_due ?? 0,
		mrr,
		receiptsToday: today?.receipts ?? 0,
		invoicesIssuedToday: today?.issued ?? 0,
		auditEventsToday: today?.audit ?? 0,
		extractionFailed7d: today?.extraction_failed ?? 0,
		recurringFailed7d: today?.recurring_failed ?? 0,
		emailsFailed7d: today?.emails_failed ?? 0,
		mailImportsFailing: today?.mail_imports_failing ?? 0
	};
}

/**
 * Registrierungen pro Tag.
 *
 * @param {number} days
 */
export function getSignupSeries(days) {
	return dailySeries({ days, source: 'users t', column: 't."createdAt"' });
}

/**
 * @typedef {Object} RecentSignup
 * @property {string} id
 * @property {string} firstName
 * @property {string} lastName
 * @property {string} email
 * @property {Date} createdAt
 * @property {string | null} companyId Eigenes Unternehmen, `null` ohne.
 * @property {string | null} companyName
 * @property {string | null} vatMode
 * @property {Date | null} emailVerifiedAt
 * @property {Date | null} onboardingCompletedAt
 * @property {string | null} onboardingStep
 * @property {string | null} status
 * @property {string | null} plan
 * @property {string | null} leadSource
 * @property {number} otherCompanies Anzahl fremder Unternehmen.
 */

/**
 * Neueste Logins, auch eingeladene, mit ihrem eigenen Unternehmen.
 *
 * @param {number} limit
 * @returns {Promise<RecentSignup[]>}
 */
export function getRecentSignups(limit = 8) {
	return query(
		`SELECT u.id, u."firstName", u."lastName", u.email, u."createdAt", u."emailVerifiedAt",
			c.id AS "companyId", c."onboardingCompletedAt", c."onboardingStep",
			c."companyName", c."vatMode", ${statusSql('s')} AS status, s.plan, sv."leadSource",
			${OTHER_COMPANIES}
		FROM users u
		${OWNED_COMPANY}
		LEFT JOIN company_subscriptions s ON s."companyId" = c.id
		LEFT JOIN onboarding_surveys sv ON sv."userId" = u.id
		ORDER BY u."createdAt" DESC
		LIMIT $1`,
		[limit]
	);
}

/**
 * Funnel über alle Unternehmen mit ihrem Inhaber: angelegt → E-Mail des
 * Inhabers bestätigt → Onboarding → erster Beleg oder erste Rechnung →
 * zahlend. Eingeladene Logins ohne eigenes Unternehmen zählen nicht mit.
 *
 * @param {number | null} [days] nur Unternehmen aus den letzten `days` Tagen
 */
export async function getFunnel(days = null) {
	const row = await queryOne(
		`WITH cohort AS (
			SELECT c.id AS "companyId", u."emailVerifiedAt", c."onboardingCompletedAt"
			FROM companies c ${OWNER_OF_COMPANY}
			WHERE $1::int IS NULL OR c."createdAt" >= ${viennaDayStart(0)} - ($1::int - 1) * interval '1 day'
		)
		SELECT
			count(*) AS registered,
			count(*) FILTER (WHERE "emailVerifiedAt" IS NOT NULL) AS verified,
			count(*) FILTER (WHERE "onboardingCompletedAt" IS NOT NULL) AS onboarded,
			count(*) FILTER (WHERE EXISTS (
				SELECT 1 FROM invoices i WHERE i."companyId" = cohort."companyId"
			)) AS first_document,
			count(*) FILTER (WHERE EXISTS (
				SELECT 1 FROM company_subscriptions s
				WHERE s."companyId" = cohort."companyId" AND ${payingSql('s')}
			)) AS paying
		FROM cohort`,
		[days]
	);
	return [
		{ key: 'registered', label: 'Registriert', value: row?.registered ?? 0 },
		{ key: 'verified', label: 'E-Mail bestätigt', value: row?.verified ?? 0 },
		{ key: 'onboarded', label: 'Onboarding fertig', value: row?.onboarded ?? 0 },
		{ key: 'first_document', label: 'Erstes Dokument', value: row?.first_document ?? 0 },
		{ key: 'paying', label: 'Zahlend', value: row?.paying ?? 0 }
	];
}
