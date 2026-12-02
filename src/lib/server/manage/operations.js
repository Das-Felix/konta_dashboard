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
 *
 * Ausnahme Rundmail (`sendBroadcast`, /rundmail): sie betrifft viele
 * Unternehmen auf einmal, `company_audit_logs` passt dafür nicht. Das
 * Protokoll sind die Zeilen in `email_logs` (eine pro Empfänger, Typ
 * `broadcast`, Admin und Auswahl in `metadata`), die vor dem Versand als
 * `PENDING` angelegt werden: ohne Zeile keine Mail. Dazu die Logzeile
 * `[verwaltung]`.
 */

import { randomUUID } from 'node:crypto';
import { COMPED_SOURCE } from '#lib/server/queries/shared.js';
import { renderBroadcast } from '#lib/broadcast/render.js';
import {
	BROADCAST_CHUNK_SIZE,
	BROADCAST_TYPE,
	broadcastDedupeKey,
	buildMessage
} from '#lib/server/broadcast.js';
import { LettermintError } from '#lib/server/lettermint.js';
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

/**
 * @typedef {Object} BroadcastItem
 * @property {string} logId `email_logs.id`
 * @property {string} dedupeKey
 * @property {import('#lib/server/queries/broadcast.js').BroadcastRecipient} recipient
 * @property {import('#lib/broadcast/render.js').RenderedMail} mail
 *
 * @typedef {Object} BroadcastOutcome
 * @property {string} logId
 * @property {'SENT' | 'FAILED'} status
 * @property {string | null} messageId
 * @property {string | null} error
 * @property {number} attempts
 *
 * @typedef {Object} BroadcastResult
 * @property {number} total Empfänger nach der Prüfung
 * @property {number} sent an Lettermint übergeben
 * @property {number} failed
 * @property {number} skipped schon früher für diese Rundmail angelegt (doppelt abgeschickt)
 * @property {number} unrecorded versendet oder versucht, Status aber nicht gespeichert
 * @property {string | null} error erster Fehler, für die Anzeige
 */

const GENERIC_SEND_ERROR = 'Interner Fehler beim Versand.';

/**
 * Meldung für `email_logs.error`. Nur unsere eigenen Texte und die kurzen
 * Meldungen von Lettermint, nie Stacktraces oder Zugangsdaten.
 *
 * @param {unknown} error
 * @returns {string}
 */
export function broadcastErrorMessage(error) {
	return error instanceof LettermintError ? error.message : GENERIC_SEND_ERROR;
}

/**
 * Lohnt sich nach diesem Fehler der nächste Batch? Bei falschem Token,
 * Drosselung, Serverfehlern oder unklarer Antwort nicht: der Rest wird dann
 * als fehlgeschlagen markiert, statt weiter gegen die API zu laufen.
 *
 * @param {unknown} error
 * @returns {boolean}
 */
export function isFatalSendError(error) {
	if (!(error instanceof LettermintError)) return true;
	return ![409, 413, 422].includes(error.status);
}

/**
 * Ergebnis eines Batches pro Zeile. Bei einem Fehler zählen die Mails, die
 * Lettermint vorher schon angenommen hat (`accepted`), als versendet.
 *
 * @param {Pick<BroadcastItem, 'logId'>[]} items
 * @param {{ results: import('#lib/server/lettermint.js').SendResult[] } | { error: unknown }} response
 * @returns {BroadcastOutcome[]}
 */
export function batchOutcomes(items, response) {
	if ('results' in response) {
		return items.map((item, index) => ({
			logId: item.logId,
			status: 'SENT',
			messageId: response.results[index].messageId,
			error: null,
			attempts: 1
		}));
	}
	const accepted = new Map(
		response.error instanceof LettermintError
			? response.error.accepted.map((entry) => [entry.index, entry.messageId])
			: []
	);
	const message = broadcastErrorMessage(response.error);
	return items.map((item, index) => {
		const messageId = accepted.get(index);
		return messageId
			? { logId: item.logId, status: 'SENT', messageId, error: null, attempts: 1 }
			: { logId: item.logId, status: 'FAILED', messageId: null, error: message, attempts: 1 };
	});
}

/**
 * @template T
 * @param {T[]} list
 * @param {number} size
 * @returns {T[][]}
 */
export function chunk(list, size) {
	/** @type {T[][]} */
	const chunks = [];
	for (let index = 0; index < list.length; index += size) {
		chunks.push(list.slice(index, index + size));
	}
	return chunks;
}

/**
 * Schreibt das Ergebnis eines Batches. Nur Zeilen, die noch `PENDING` sind.
 *
 * @param {BroadcastOutcome[]} outcomes
 */
function recordOutcomes(outcomes) {
	return withWriteTransaction(async (db) => {
		await db.query(
			`UPDATE email_logs AS l
			SET status = v.status::"EmailLogStatus",
				"messageId" = v.message_id,
				error = v.error,
				attempts = v.attempts,
				"sentAt" = CASE WHEN v.status = 'SENT' THEN now() AT TIME ZONE 'UTC' ELSE NULL END,
				"updatedAt" = now() AT TIME ZONE 'UTC'
			FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::int[])
				AS v(id, status, message_id, error, attempts)
			WHERE l.id = v.id AND l.status = 'PENDING'`,
			[
				outcomes.map((outcome) => outcome.logId),
				outcomes.map((outcome) => outcome.status),
				outcomes.map((outcome) => outcome.messageId),
				outcomes.map((outcome) => outcome.error),
				outcomes.map((outcome) => outcome.attempts)
			]
		);
	});
}

/**
 * Verschickt eine Rundmail.
 *
 * 1. Alle Mails werden vorab gerendert (ein Fehler hier schreibt nichts).
 * 2. Eine Transaktion legt pro Empfänger eine Zeile `PENDING` an. Der
 *    `dedupeKey` (`broadcast:<broadcastId>:<userId>`) ist eindeutig: wird
 *    dieselbe Rundmail zweimal abgeschickt, entstehen keine neuen Zeilen und
 *    es geht nur an Empfänger, deren Zeile gerade neu angelegt wurde.
 * 3. Versand in Batches; der `dedupeKey` ist auch der Idempotency-Key bei
 *    Lettermint.
 * 4. Nach jedem Batch eine eigene Transaktion mit `SENT` oder `FAILED`. Nach
 *    einem Fehler, bei dem weitere Batches sinnlos sind, wird der Rest als
 *    `FAILED` markiert, ohne ihn zu versuchen.
 *
 * @param {{
 *   broadcastId: string,
 *   content: import('#lib/broadcast/render.js').BroadcastContent,
 *   recipients: import('#lib/server/queries/broadcast.js').BroadcastRecipient[],
 *   audience: string,
 *   actor: Actor,
 *   config: import('#lib/server/broadcast.js').BroadcastConfig,
 *   sendBatch: (messages: import('#lib/server/lettermint.js').LettermintMessage[]) => Promise<import('#lib/server/lettermint.js').SendResult[]>,
 *   chunkSize?: number
 * }} params
 * @returns {Promise<BroadcastResult>}
 */
export async function sendBroadcast({
	broadcastId,
	content,
	recipients,
	audience,
	actor,
	config,
	sendBatch,
	chunkSize = BROADCAST_CHUNK_SIZE
}) {
	/** @type {BroadcastItem[]} */
	const prepared = recipients.map((recipient) => ({
		logId: randomUUID(),
		dedupeKey: broadcastDedupeKey(broadcastId, recipient.id),
		recipient,
		mail: renderBroadcast(content, recipient)
	}));

	const metadata = {
		broadcastId,
		subject: content.subject,
		mode: content.mode,
		audience: audience.slice(0, 500),
		recipients: prepared.length,
		adminUserId: actor.id,
		adminEmail: actor.email,
		source: 'konta-admin'
	};

	const inserted = await withWriteTransaction(async (db) => {
		const result = await db.query(
			`INSERT INTO email_logs
				(id, "userId", "companyId", "toEmail", type, "dedupeKey", status, attempts, metadata, "createdAt", "updatedAt")
			SELECT v.id, v.user_id, v.company_id, v.to_email, $6, v.dedupe_key, 'PENDING', 0, $7::jsonb,
				now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC'
			FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[])
				AS v(id, user_id, company_id, to_email, dedupe_key)
			ON CONFLICT ("dedupeKey") DO NOTHING
			RETURNING "dedupeKey"`,
			[
				prepared.map((item) => item.logId),
				prepared.map((item) => item.recipient.id),
				prepared.map((item) => item.recipient.companyId),
				prepared.map((item) => item.recipient.email),
				prepared.map((item) => item.dedupeKey),
				BROADCAST_TYPE,
				JSON.stringify(metadata)
			]
		);
		return new Set(result.rows.map((row) => String(row.dedupeKey)));
	});

	const items = prepared.filter((item) => inserted.has(item.dedupeKey));
	/** @type {BroadcastResult} */
	const result = {
		total: prepared.length,
		sent: 0,
		failed: 0,
		skipped: prepared.length - items.length,
		unrecorded: 0,
		error: null
	};

	const chunks = chunk(items, chunkSize);
	/** @type {string | null} Grund, den Rest nicht mehr zu versuchen. */
	let abortReason = null;

	for (const batch of chunks) {
		/** @type {BroadcastOutcome[]} */
		let outcomes;
		if (abortReason) {
			outcomes = batch.map((item) => ({
				logId: item.logId,
				status: 'FAILED',
				messageId: null,
				error: `Nicht versucht: ${abortReason}`.slice(0, 300),
				attempts: 0
			}));
		} else {
			try {
				const results = await sendBatch(
					batch.map((item) =>
						buildMessage(item.mail, item.recipient.email, config, {
							idempotencyKey: item.dedupeKey,
							metadata: { broadcastId, userId: item.recipient.id, type: BROADCAST_TYPE }
						})
					)
				);
				outcomes = batchOutcomes(batch, { results });
			} catch (error) {
				if (!(error instanceof LettermintError)) {
					console.error('[verwaltung] broadcast batch failed', { broadcastId }, error);
				}
				outcomes = batchOutcomes(batch, { error });
				result.error ??= broadcastErrorMessage(error);
				if (isFatalSendError(error)) abortReason = broadcastErrorMessage(error);
			}
		}

		try {
			await recordOutcomes(outcomes);
		} catch (error) {
			// Die Mails sind (teilweise) raus, der Status steht aber nicht in der
			// Datenbank. Laut loggen, damit sich das nachtragen lässt, und den Rest
			// nicht mehr versuchen: ohne Protokoll keine Mail.
			console.error(
				'[verwaltung] BROADCAST STATUS NOT RECORDED',
				JSON.stringify({
					broadcastId,
					outcomes: outcomes.map(({ logId, status, messageId }) => ({ logId, status, messageId }))
				}),
				error
			);
			result.unrecorded += outcomes.length;
			result.error ??= 'Der Versandstatus ließ sich nicht speichern.';
			abortReason ??= 'Der Versandstatus ließ sich nicht speichern.';
			continue;
		}
		for (const outcome of outcomes) {
			if (outcome.status === 'SENT') result.sent += 1;
			else result.failed += 1;
		}
	}

	logChange(actor, 'broadcast', {
		broadcastId,
		subject: content.subject,
		total: result.total,
		sent: result.sent,
		failed: result.failed,
		skipped: result.skipped,
		unrecorded: result.unrecorded
	});
	return result;
}
