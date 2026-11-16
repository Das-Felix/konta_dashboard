/**
 * Die einzigen Schreiboperationen des Dashboards (/verwaltung).
 *
 * Jede Operation
 * - läuft in einer eigenen Transaktion auf einer eigenen Verbindung
 *   (`withWriteTransaction`),
 * - sperrt die Zeile (`FOR UPDATE`) und prüft, ob sie noch so aussieht wie
 *   beim Laden der Seite (`expected`). Hat sich inzwischen etwas geändert
 *   (App, Stripe-Webhook, zweiter Admin), wird nichts geschrieben,
 * - prüft Eingaben gegen feste Werte (Enums aus der Datenbank, Tarife),
 * - schreibt einen Eintrag ins Änderungsprotokoll der App
 *   (`company_audit_logs`, actorType `SYSTEM`, Admin in `metadata`) in
 *   derselben Transaktion: ohne Protokoll keine Änderung.
 */

import { randomUUID } from 'node:crypto';
import { COMPED_SOURCE } from '#lib/server/queries/shared.js';
import { withWriteTransaction } from './db.js';

/** Fehler mit einer Meldung, die so in der Oberfläche stehen kann. */
export class ManageError extends Error {}

const CONFLICT =
	'Das Konto wurde inzwischen geändert. Die Seite zeigt jetzt den aktuellen Stand, bitte prüf deine Auswahl noch einmal.';

/** Tarife wie `PlanTier` in `konta_app/prisma/schema.prisma`. */
export const PLAN_TIERS = /** @type {const} */ (['START', 'KOMPLETT']);

/**
 * @typedef {Object} Actor
 * @property {string} id
 * @property {string} email
 *
 * @typedef {Object} SubscriptionState
 * @property {string} status
 * @property {string} plan
 * @property {string | null} lastSyncSource
 * @property {string | null} stripeSubscriptionId
 * @property {Date | null} trialEndsAt
 */

/**
 * Gewünschte Flags gegen die Werte des Enums prüfen. Ergebnis sortiert in
 * Enum-Reihenfolge und ohne Duplikate.
 *
 * @param {string[]} flags
 * @param {string[]} allowed
 * @returns {string[]}
 */
export function normalizeFlags(flags, allowed) {
	const unknown = flags.filter((flag) => !allowed.includes(flag));
	if (unknown.length > 0) throw new ManageError(`Unbekanntes Feature-Flag: ${unknown.join(', ')}`);
	return allowed.filter((flag) => flags.includes(flag));
}

/**
 * Versionsmarke für den Abo-Zustand, gegen den der Admin entschieden hat.
 *
 * @param {Pick<SubscriptionState, 'status' | 'plan' | 'lastSyncSource'>} subscription
 * @returns {string}
 */
export function subscriptionVersion(subscription) {
	return [subscription.status, subscription.plan, subscription.lastSyncSource ?? ''].join(':');
}

/**
 * Freigeschaltet heißt: aktiv ohne Stripe, gesetzt von /verwaltung.
 *
 * @param {Pick<SubscriptionState, 'status' | 'lastSyncSource'>} subscription
 * @returns {boolean}
 */
export function isComped(subscription) {
	return subscription.status === 'ACTIVE' && subscription.lastSyncSource === COMPED_SOURCE;
}

/**
 * Zahlt das Konto gerade über Stripe? Dann bleibt das Abo bei Stripe, sonst
 * überschreiben sich Webhook und Freischaltung gegenseitig.
 *
 * @param {Pick<SubscriptionState, 'status' | 'lastSyncSource'>} subscription
 * @returns {boolean}
 */
export function isPayingViaStripe(subscription) {
	return ['ACTIVE', 'PAST_DUE'].includes(subscription.status) && !isComped(subscription);
}

/**
 * Status nach dem Beenden einer Freischaltung. Die App kennt keinen eigenen
 * „abgelaufen“-Status für Tests: ein Test mit `trialEndsAt` in der
 * Vergangenheit ist schreibgesperrt (`resolveEntitlements`). Wer früher über
 * Stripe gezahlt hat, landet wieder bei gekündigt.
 *
 * @param {Pick<SubscriptionState, 'stripeSubscriptionId'>} subscription
 * @returns {'TRIALING' | 'CANCELED'}
 */
export function revokedStatus(subscription) {
	return subscription.stripeSubscriptionId ? 'CANCELED' : 'TRIALING';
}

/**
 * @param {string[]} a
 * @param {string[]} b
 * @returns {boolean}
 */
function sameList(a, b) {
	return a.length === b.length && a.every((value, index) => value === b[index]);
}

/**
 * @param {import('pg').Client} db
 * @param {{
 *   companyId: string,
 *   entityType: string,
 *   entityId: string,
 *   action: string,
 *   summary: string,
 *   changes: Record<string, { from: unknown, to: unknown }>,
 *   actor: Actor
 * }} entry
 */
async function insertAudit(
	db,
	{ companyId, entityType, entityId, action, summary, changes, actor }
) {
	await db.query(
		`INSERT INTO company_audit_logs
			(id, "companyId", "userId", "actorType", "entityType", "entityId", action, summary, changes, metadata, "createdAt")
		VALUES ($1, $2, NULL, 'SYSTEM', $3, $4, $5, $6, $7::jsonb, $8::jsonb, now() AT TIME ZONE 'UTC')`,
		[
			randomUUID(),
			companyId,
			entityType,
			entityId,
			action,
			`${summary} · durch ${actor.email} (Konta Admin)`,
			JSON.stringify(changes),
			JSON.stringify({ source: 'konta-admin', adminUserId: actor.id, adminEmail: actor.email })
		]
	);
}

/**
 * @param {Actor} actor
 * @param {string} action
 * @param {Record<string, unknown>} details
 */
function logChange(actor, action, details) {
	console.info('[verwaltung]', JSON.stringify({ action, admin: actor.email, ...details }));
}

/**
 * Setzt die Feature-Flags eines Unternehmens.
 *
 * @param {{ companyId: string, flags: string[], expected: string[], actor: Actor }} params
 *   `expected`: die Flags, die beim Laden der Seite gesetzt waren.
 * @returns {Promise<{ changed: boolean }>}
 */
export function setFeatureFlags({ companyId, flags, expected, actor }) {
	return withWriteTransaction(async (db) => {
		const allowed = (
			await db.query(`SELECT unnest(enum_range(NULL::"FeatureFlag"))::text AS flag`)
		).rows.map((row) => String(row.flag));
		const next = normalizeFlags(flags, allowed);

		const row = (
			await db.query(
				`SELECT "featureFlags"::text[] AS flags FROM companies WHERE id = $1 FOR UPDATE`,
				[companyId]
			)
		).rows[0];
		if (!row) throw new ManageError('Dieses Unternehmen gibt es nicht.');

		const current = allowed.filter((flag) => row.flags.includes(flag));
		if (
			!sameList(
				current,
				allowed.filter((flag) => expected.includes(flag))
			)
		) {
			throw new ManageError(CONFLICT);
		}
		if (sameList(current, next)) return { changed: false };

		await db.query(
			`UPDATE companies
			SET "featureFlags" = $2::text[]::"FeatureFlag"[], "updatedAt" = now() AT TIME ZONE 'UTC'
			WHERE id = $1`,
			[companyId, next]
		);
		await insertAudit(db, {
			companyId,
			entityType: 'company',
			entityId: companyId,
			action: 'feature_flags',
			summary: `Feature-Flags: ${next.length > 0 ? next.join(', ') : 'keine'}`,
			changes: { featureFlags: { from: current, to: next } },
			actor
		});
		logChange(actor, 'feature_flags', { companyId, from: current, to: next });
		return { changed: true };
	});
}

/**
 * @param {import('pg').Client} db
 * @param {string} companyId
 * @param {string} expected
 * @returns {Promise<SubscriptionState & { id: string }>}
 */
async function lockSubscription(db, companyId, expected) {
	const subscription = (
		await db.query(
			`SELECT id, status::text, plan::text, "lastSyncSource", "stripeSubscriptionId", "trialEndsAt"
			FROM company_subscriptions WHERE "companyId" = $1 FOR UPDATE`,
			[companyId]
		)
	).rows[0];
	if (!subscription) throw new ManageError('Für dieses Unternehmen gibt es keinen Abo-Datensatz.');
	if (subscriptionVersion(subscription) !== expected) throw new ManageError(CONFLICT);
	return subscription;
}

/**
 * Schaltet einen Tarif ohne Stripe frei, oder wechselt den Tarif einer
 * bestehenden Freischaltung. `stripeSyncedAt` wird auf jetzt gesetzt: ein
 * verspäteter Webhook zu einem alten, gekündigten Stripe-Abo ist damit
 * veraltet und überschreibt die Freischaltung nicht. Ein neuer Checkout des
 * Nutzers ist neuer und übernimmt wie gewohnt.
 *
 * @param {{ companyId: string, plan: string, expected: string, actor: Actor }} params
 * @returns {Promise<{ changed: boolean }>}
 */
export function grantPlan({ companyId, plan, expected, actor }) {
	const tier = PLAN_TIERS.find((value) => value === plan);
	if (!tier) return Promise.reject(new ManageError('Unbekannter Tarif.'));

	return withWriteTransaction(async (db) => {
		const subscription = await lockSubscription(db, companyId, expected);
		if (isPayingViaStripe(subscription)) {
			throw new ManageError(
				'Dieses Konto zahlt über Stripe. Freischalten geht erst, wenn das Abo dort beendet ist.'
			);
		}
		if (isComped(subscription) && subscription.plan === tier) return { changed: false };

		await db.query(
			`UPDATE company_subscriptions
			SET plan = $2::"PlanTier", status = 'ACTIVE', "billingInterval" = NULL,
				"currentPeriodEnd" = NULL, "cancelAtPeriodEnd" = false,
				"stripeSyncedAt" = now() AT TIME ZONE 'UTC', "lastSyncSource" = $3,
				"updatedAt" = now() AT TIME ZONE 'UTC'
			WHERE id = $1`,
			[subscription.id, tier, COMPED_SOURCE]
		);
		const changes = {
			status: { from: subscription.status, to: 'ACTIVE' },
			plan: { from: subscription.plan, to: tier }
		};
		await insertAudit(db, {
			companyId,
			entityType: 'subscription',
			entityId: subscription.id,
			action: 'plan_grant',
			summary: `Tarif ${tier} ohne Stripe freigeschaltet`,
			changes,
			actor
		});
		logChange(actor, 'plan_grant', { companyId, changes });
		return { changed: true };
	});
}

/**
 * Beendet eine Freischaltung. Das Konto fällt auf Test (mit dem
 * ursprünglichen Testende, meist also schreibgesperrt) oder auf gekündigt
 * zurück und kann selbst ein Abo abschließen.
 *
 * @param {{ companyId: string, expected: string, actor: Actor }} params
 * @returns {Promise<{ status: string }>}
 */
export function revokePlan({ companyId, expected, actor }) {
	return withWriteTransaction(async (db) => {
		const subscription = await lockSubscription(db, companyId, expected);
		if (!isComped(subscription)) throw new ManageError('Dieses Abo ist nicht freigeschaltet.');

		const status = revokedStatus(subscription);
		await db.query(
			`UPDATE company_subscriptions
			SET status = $2::"SubscriptionStatus", "updatedAt" = now() AT TIME ZONE 'UTC'
			WHERE id = $1`,
			[subscription.id, status]
		);
		const changes = { status: { from: subscription.status, to: status } };
		await insertAudit(db, {
			companyId,
			entityType: 'subscription',
			entityId: subscription.id,
			action: 'plan_revoke',
			summary: 'Freischaltung beendet',
			changes,
			actor
		});
		logChange(actor, 'plan_revoke', { companyId, changes });
		return { status };
	});
}
