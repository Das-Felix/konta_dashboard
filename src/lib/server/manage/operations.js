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
 * `PENDING` angelegt oder beansprucht werden: ohne Zeile keine Mail. Dazu
 * die Logzeile `[verwaltung]`.
 */

import { randomUUID } from 'node:crypto';
import { BROADCAST_UNCLEAR_PREFIX, COMPED_SOURCE } from '#lib/server/queries/shared.js';
import { prepareBroadcast, renderPrepared } from '#lib/broadcast/render.js';
import { scheduleForSend } from '#lib/broadcast/schedule.js';
import {
	BROADCAST_CHUNK_SIZE,
	BROADCAST_TYPE,
	MAX_BROADCAST_ATTEMPTS,
	broadcastContentHash,
	broadcastDedupeKey,
	buildMessage,
	planBroadcast
} from '#lib/server/broadcast.js';
import { LettermintError, isUnknownOutcome } from '#lib/server/lettermint.js';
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
 * @param {Pick<SubscriptionState, 'status' | 'plan' | 'lastSyncSource' | 'stripeSubscriptionId'>} subscription
 * @returns {string}
 */
export function subscriptionVersion(subscription) {
	return [
		subscription.status,
		subscription.plan,
		subscription.lastSyncSource ?? '',
		subscription.stripeSubscriptionId ?? ''
	].join(':');
}

/**
 * Freigeschaltet heißt: aktiv ohne Stripe. Entweder gesetzt von /verwaltung
 * oder direkt in der Datenbank (dann gibt es kein Stripe-Abo dazu). Gleiche
 * Regel wie `compedSql()` in `queries/shared.js`.
 *
 * @param {Pick<SubscriptionState, 'status' | 'lastSyncSource' | 'stripeSubscriptionId'>} subscription
 * @returns {boolean}
 */
export function isComped(subscription) {
	return (
		subscription.status === 'ACTIVE' &&
		(subscription.lastSyncSource === COMPED_SOURCE || !subscription.stripeSubscriptionId)
	);
}

/**
 * Zahlt das Konto gerade über Stripe? Dann bleibt das Abo bei Stripe, sonst
 * überschreiben sich Webhook und Freischaltung gegenseitig.
 *
 * @param {Pick<SubscriptionState, 'status' | 'lastSyncSource' | 'stripeSubscriptionId'>} subscription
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
		// Eine Freischaltung direkt aus der Datenbank wird hier übernommen (Quelle
		// und Audit-Eintrag), auch wenn der Tarif gleich bleibt.
		if (
			isComped(subscription) &&
			subscription.plan === tier &&
			subscription.lastSyncSource === COMPED_SOURCE
		) {
			return { changed: false };
		}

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
 * @typedef {import('#lib/server/queries/broadcast.js').BroadcastRecipient} BroadcastRecipient
 *
 * @typedef {Object} BroadcastItem
 * @property {string} logId `email_logs.id`
 * @property {string} dedupeKey auch der Idempotency-Key bei Lettermint
 * @property {BroadcastRecipient} recipient
 * @property {number} attempts bisherige Versuche der Zeile
 *
 * @typedef {Object} ChunkItem
 * @property {string} logId
 * @property {string} dedupeKey
 * @property {import('#lib/server/lettermint.js').LettermintMessage} message
 *
 * @typedef {Object} BroadcastOutcome
 * @property {string} logId
 * @property {'SENT' | 'FAILED' | 'UNKNOWN'} status `UNKNOWN` bleibt in der
 *   Datenbank `PENDING` (mit Meldung in `error`)
 * @property {string | null} messageId
 * @property {string | null} error
 * @property {0 | 1} attempted an Lettermint übergeben (zählt in `attempts`)
 *
 * @typedef {Object} BroadcastResult
 * @property {number} total Empfänger nach der Prüfung
 * @property {number} sent jetzt an Lettermint übergeben
 * @property {number} failed jetzt fehlgeschlagen oder nicht versucht
 * @property {number} retryable davon mit Versuchen übrig (erneut sendbar)
 * @property {number} unknown unklar, ob Lettermint sie angenommen hat (bleiben `PENDING`)
 * @property {number} retried davon waren erneute Versuche früher fehlgeschlagener Zeilen
 * @property {number} notIncluded beim erneuten Versuch neu in der Auswahl, gehören nicht zur Rundmail, übersprungen
 * @property {number} alreadySent schon früher verschickt, übersprungen
 * @property {number} inProgress läuft noch oder unklar, übersprungen
 * @property {number} exhausted fehlgeschlagen ohne Versuche übrig, übersprungen
 * @property {number} skipped wären (erneut) beschickt worden, sind aber ausgeschlossen
 *   (`excludeFromClaim`: Einwilligung oder bestätigte E-Mail fehlt inzwischen)
 * @property {number} unrecorded versendet oder versucht, Status aber nicht gespeichert
 * @property {string | null} scheduledAt geplanter Versand der jetzt übergebenen
 *   Mails (ISO in UTC), `null`, wenn sie sofort rausgingen
 * @property {string | null} error erster Fehler, für die Anzeige
 */

const GENERIC_SEND_ERROR = 'Interner Fehler beim Versand.';

export const SCHEDULE_CONFLICT =
	'Diese Rundmail hat in der Datenbank mehr als einen geplanten Zeitpunkt. Es wurde nichts verschickt.';

/** Wartezeiten vor erneuten Versuchen, wenn der Ausgang offen ist. */
export const UNKNOWN_RETRY_DELAYS_MS = [2_000, 5_000];
/** Höchstens so viele abgelehnte Mails pro Batch, dann wird der Rest nicht versucht. */
export const MAX_REJECTED_PER_CHUNK = 10;

export const CONTENT_CHANGED =
	'Diese Rundmail wurde schon mit anderem Betreff oder Inhalt verschickt. Fehlgeschlagene gehen nur mit dem ursprünglichen Inhalt erneut raus. Es wurde nichts verschickt.';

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
 * @param {string} value
 * @returns {string}
 */
function clipError(value) {
	return value.length > 300 ? `${value.slice(0, 299)}…` : value;
}

/**
 * @param {string} message
 * @returns {string}
 */
function unknownMessage(message) {
	return clipError(`${BROADCAST_UNCLEAR_PREFIX} ${message}`);
}

/**
 * @param {string} message
 * @returns {string}
 */
function notAttemptedMessage(message) {
	return clipError(`Nicht versucht: ${message}`);
}

/**
 * Lohnt sich nach diesem Fehler der nächste Batch? Bei falschem Token,
 * fehlenden Rechten, Drosselung oder eigenen Fehlern nicht: der Rest wird
 * dann als fehlgeschlagen markiert, statt weiter gegen die API zu laufen.
 * Offene Ausgänge (5xx, Zeitüberschreitung) behandelt `sendChunk` vorher.
 *
 * @param {unknown} error
 * @returns {boolean}
 */
export function isFatalSendError(error) {
	if (!(error instanceof LettermintError)) return true;
	return ![409, 413, 422].includes(error.status);
}

/**
 * Welche Mails eines Batches meldet ein 409 als Konflikt? `null`, wenn die
 * Antwort das nicht sagt.
 *
 * @param {LettermintError} error
 * @param {ChunkItem[]} items
 * @returns {Set<number> | null}
 */
function conflictIndices(error, items) {
	if (!error.conflicts || error.conflicts.length === 0) return null;
	const indices = new Set();
	for (const conflict of error.conflicts) {
		if (conflict.index !== null && conflict.index >= 0 && conflict.index < items.length) {
			indices.add(conflict.index);
		} else if (conflict.key) {
			const index = items.findIndex((item) => item.dedupeKey === conflict.key);
			if (index >= 0) indices.add(index);
		}
	}
	return indices.size > 0 ? indices : null;
}

/**
 * An welcher Mail ist der Batch gescheitert? Aus Feldfehlern (`3.to`) oder,
 * weil Lettermint der Reihe nach annimmt, die erste nach den angenommenen.
 * `null`, wenn sich das nicht sagen lässt.
 *
 * @param {LettermintError} error
 * @param {number} count Mails im Batch
 * @param {Set<number>} accepted
 * @returns {Map<number, string> | null} Index und Meldung
 */
function rejectedIndices(error, count, accepted) {
	/** @type {Map<number, string>} */
	const rejected = new Map();
	for (const [field, messages] of Object.entries(error.fields)) {
		const match = /^(\d+)(?:\.|$)/.exec(field);
		if (!match) continue;
		const index = Number(match[1]);
		if (index >= count || accepted.has(index)) continue;
		const text = `Lettermint ${error.status}: ${field}: ${messages.join(', ')}`;
		rejected.set(index, clipError(rejected.has(index) ? `${rejected.get(index)}; ${text}` : text));
	}
	if (rejected.size > 0) return rejected;
	if (!error.acceptedListed) return null;
	for (let index = 0; index < count; index += 1) {
		if (!accepted.has(index)) return new Map([[index, error.message]]);
	}
	return null;
}

/**
 * Schickt einen Batch und wertet das Ergebnis pro Mail aus.
 *
 * - Angenommene Mails (auch aus einem gescheiterten Batch,
 *   `details.accepted`) sind `SENT`.
 * - Lehnt Lettermint eine einzelne Mail ab (422), ist nur sie `FAILED`; der
 *   Rest geht mit denselben Keys gleich noch einmal raus. Höchstens
 *   `maxRejected` Ablehnungen pro Batch, danach „Nicht versucht“. Lässt sich
 *   die abgelehnte Mail nicht bestimmen, ist der Rest „Batch abgelehnt“ (zählt
 *   als Versuch).
 * - Offener Ausgang (Zeitüberschreitung, 5xx, unlesbare 202): derselbe
 *   Batch mit denselben Keys wird begrenzt wiederholt (Lettermint liefert für
 *   schon angenommene Mails das ursprüngliche Ergebnis). Bleibt er offen,
 *   sind die Mails `UNKNOWN` und `abort` ist gesetzt.
 * - 409 (Key schon benutzt, etwa nach einem 5xx): nichts wurde verschickt.
 *   Die genannten Mails sind `UNKNOWN`, der Rest des Batches geht noch einmal
 *   raus. Folgt der 409 auf einen offenen Ausgang oder meldet Lettermint
 *   `outcome_unknown`, ist danach `abort` gesetzt (Störung).
 * - Schwere Fehler (Token, Rechte, Drosselung): alle `FAILED` ohne Versuch,
 *   `abort` gesetzt.
 * - Waren Mails schon in einer Anfrage mit offenem Ausgang dabei, werden sie
 *   bei einer späteren Ablehnung des ganzen Batches (schwerer Fehler, 422
 *   ohne Index, zu viele Ablehnungen) `UNKNOWN` statt `FAILED`, und `abort`
 *   ist gesetzt. Einzeln per Index abgelehnte bleiben `FAILED`.
 *
 * @param {ChunkItem[]} items
 * @param {(messages: import('#lib/server/lettermint.js').LettermintMessage[]) => Promise<import('#lib/server/lettermint.js').SendResult[]>} sendBatch
 * @param {{ sleep?: (ms: number) => Promise<void>, retryDelays?: number[], maxRejected?: number }} [options]
 * @returns {Promise<{ outcomes: BroadcastOutcome[], abort: string | null, error: string | null }>}
 */
export async function sendChunk(
	items,
	sendBatch,
	{
		sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
		retryDelays = UNKNOWN_RETRY_DELAYS_MS,
		maxRejected = MAX_REJECTED_PER_CHUNK
	} = {}
) {
	/** @type {Map<string, BroadcastOutcome>} */
	const outcomes = new Map();
	/**
	 * @param {ChunkItem} item
	 * @param {BroadcastOutcome['status']} status
	 * @param {{ messageId?: string, error?: string, attempted?: 0 | 1 }} [extra]
	 */
	const record = (item, status, { messageId, error, attempted = 1 } = {}) => {
		outcomes.set(item.logId, {
			logId: item.logId,
			status,
			messageId: messageId ?? null,
			error: error ?? null,
			attempted
		});
	};

	let pending = items;
	let retries = 0;
	let rejectedCount = 0;
	/** @type {string | null} */
	let abort = null;
	/**
	 * Nach diesem Batch keine weiteren mehr: Lettermint hat einen offenen
	 * Ausgang gemeldet (Störung). Der Rest dieses Batches geht noch raus.
	 *
	 * @type {string | null}
	 */
	let abortAfter = null;
	/** @type {string | null} */
	let firstError = null;
	/**
	 * Mails, die schon in einer Anfrage mit offenem Ausgang dabei waren. Sie
	 * können bei Lettermint liegen, auch wenn eine spätere Anfrage abgelehnt
	 * wird: sie werden nie `FAILED` (sonst gingen sie erneut raus), sondern
	 * `UNKNOWN`.
	 *
	 * @type {Set<string>}
	 */
	const uncertain = new Set();
	/**
	 * Mails, die nach einer Ablehnung des ganzen Batches nicht mehr rausgehen.
	 * Wer in einer Anfrage mit offenem Ausgang dabei war, bleibt unklar, und
	 * dann bricht die Rundmail ab.
	 *
	 * @param {ChunkItem[]} list
	 * @param {string} message
	 * @param {{ error: string, attempted?: 0 | 1 }} failed
	 */
	const settle = (list, message, failed) => {
		for (const item of list) {
			if (uncertain.has(item.logId)) {
				record(item, 'UNKNOWN', { error: unknownMessage(message) });
				abort ??= message;
			} else {
				record(item, 'FAILED', failed);
			}
		}
	};

	while (pending.length > 0) {
		/** @type {import('#lib/server/lettermint.js').SendResult[]} */
		let results;
		try {
			results = await sendBatch(pending.map((item) => item.message));
		} catch (error) {
			if (!(error instanceof LettermintError)) {
				console.error('[verwaltung] broadcast batch failed', error);
			}
			const message = broadcastErrorMessage(error);
			firstError ??= message;
			const lettermint = error instanceof LettermintError ? error : null;

			/** @type {Set<number>} */
			const accepted = new Set();
			for (const entry of lettermint?.accepted ?? []) {
				if (entry.index < 0 || entry.index >= pending.length || accepted.has(entry.index)) continue;
				accepted.add(entry.index);
				record(pending[entry.index], 'SENT', { messageId: entry.messageId });
			}
			const rest = pending.filter((_, index) => !accepted.has(index));

			if (lettermint?.status === 409) {
				const conflicts = conflictIndices(lettermint, pending);
				// Folgt der Konflikt auf einen offenen Ausgang (5xx, Zeitüberschreitung)
				// oder meldet Lettermint selbst einen offenen Ausgang, ist das eine
				// Störung: weitere Batches würden genauso enden und alles bliebe unklar.
				if (
					retries > 0 ||
					(lettermint.conflicts ?? []).some((conflict) => conflict.outcomeUnknown)
				) {
					abortAfter ??= message;
				}
				if (!conflicts) {
					for (const item of rest) record(item, 'UNKNOWN', { error: unknownMessage(message) });
					abort = message;
					break;
				}
				for (const index of conflicts) {
					if (!accepted.has(index)) {
						record(pending[index], 'UNKNOWN', { error: unknownMessage(message) });
					}
				}
				pending = pending.filter((_, index) => !accepted.has(index) && !conflicts.has(index));
				continue;
			}

			if (isUnknownOutcome(error)) {
				if (retries < retryDelays.length) {
					for (const item of rest) uncertain.add(item.logId);
					await sleep(retryDelays[retries]);
					retries += 1;
					pending = rest;
					continue;
				}
				for (const item of rest) record(item, 'UNKNOWN', { error: unknownMessage(message) });
				abort = message;
				break;
			}

			if (!lettermint || isFatalSendError(error)) {
				// Token, Rechte, Drosselung oder eigener Fehler: Lettermint hat nichts
				// angenommen, das zählt nicht als Versuch (sonst wären die Empfänger
				// nach drei Läufen mit falschem Token ausgeschöpft).
				settle(rest, message, { error: message, attempted: 0 });
				abort ??= message;
				break;
			}

			const rejected = rejectedIndices(lettermint, pending.length, accepted);
			if (!rejected) {
				// Eingereicht und abgelehnt (422 ohne Index, 413): zählt als Versuch,
				// damit sich das nicht endlos wiederholt.
				settle(rest, message, { error: clipError(`Batch abgelehnt: ${message}`) });
				break;
			}
			for (const [index, text] of rejected) record(pending[index], 'FAILED', { error: text });
			rejectedCount += rejected.size;
			pending = pending.filter((_, index) => !accepted.has(index) && !rejected.has(index));
			if (rejectedCount >= maxRejected && pending.length > 0) {
				const reason = notAttemptedMessage(`${rejectedCount} Mails in diesem Batch abgelehnt.`);
				settle(pending, message, { error: reason, attempted: 0 });
				break;
			}
			continue;
		}
		pending.forEach((item, index) => {
			record(item, 'SENT', { messageId: results[index].messageId });
		});
		break;
	}

	return {
		outcomes: items.map(
			(item) =>
				outcomes.get(item.logId) ?? {
					logId: item.logId,
					status: 'FAILED',
					messageId: null,
					error: notAttemptedMessage(GENERIC_SEND_ERROR),
					attempted: 0
				}
		),
		abort: abort ?? abortAfter,
		error: firstError
	};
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
 * Schreibt das Ergebnis eines Batches. Nur Zeilen, die noch `PENDING` sind
 * (also von diesem Versand angelegt oder beansprucht). `UNKNOWN` bleibt
 * `PENDING`, mit Meldung.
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
				attempts = l.attempts + v.attempted,
				"sentAt" = CASE WHEN v.status = 'SENT' THEN now() AT TIME ZONE 'UTC' ELSE NULL END,
				"updatedAt" = now() AT TIME ZONE 'UTC'
			FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::int[])
				AS v(id, status, message_id, error, attempted)
			WHERE l.id = v.id AND l.status = 'PENDING'`,
			[
				outcomes.map((outcome) => outcome.logId),
				outcomes.map((outcome) => (outcome.status === 'UNKNOWN' ? 'PENDING' : outcome.status)),
				outcomes.map((outcome) => outcome.messageId),
				outcomes.map((outcome) => outcome.error),
				outcomes.map((outcome) => outcome.attempted)
			]
		);
	});
}

/**
 * Legt in einer Transaktion die Zeilen an bzw. beansprucht fehlgeschlagene.
 *
 * Eine Advisory-Sperre pro `broadcastId` hält zwei gleichzeitige Versände
 * derselben Rundmail auseinander. Haben schon vorhandene Zeilen dieser
 * Rundmail einen anderen `contentHash`, wird nichts geschrieben.
 *
 * Der Zeitpunkt (`scheduledAt`) gehört zur `broadcastId`: beim ersten
 * Versand steht er in `metadata` aller Zeilen (alle entstehen in dieser einen
 * Transaktion), bei einem erneuten Versuch gilt der gespeicherte, nie der
 * übergebene. So hat eine Rundmail nie zwei Zeitpunkte.
 *
 * @param {{
 *   broadcastId: string,
 *   contentHash: string,
 *   recipients: BroadcastRecipient[],
 *   metadata: Record<string, unknown>,
 *   maxAttempts: number,
 *   exclude: Set<string>
 * }} params
 * @returns {Promise<{ items: BroadcastItem[], plan: import('#lib/server/broadcast.js').BroadcastPlan, skipped: number, scheduledAt: string | null }>}
 */
function claimRows({ broadcastId, contentHash, recipients, metadata, maxAttempts, exclude }) {
	const byKey = new Map(
		recipients.map((recipient) => [broadcastDedupeKey(broadcastId, recipient.id), recipient])
	);
	const keys = [...byKey.keys()];

	return withWriteTransaction(async (db) => {
		await db.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
			`konta-admin:broadcast:${broadcastId}`
		]);
		const hashes = await db.query(
			`SELECT DISTINCT l.metadata->>'contentHash' AS hash,
				l.metadata->>'scheduledAt' AS "scheduledAt"
			FROM email_logs l
			WHERE l.type = $1 AND l.metadata->>'broadcastId' = $2`,
			[BROADCAST_TYPE, broadcastId]
		);
		if (hashes.rows.some((row) => row.hash !== contentHash)) {
			throw new ManageError(CONTENT_CHANGED);
		}
		const stored = [...new Set(hashes.rows.map((row) => row.scheduledAt ?? null))];
		if (stored.length > 1) {
			// Kann nur entstehen, wenn jemand die Zeilen von außen ändert.
			throw new ManageError(SCHEDULE_CONFLICT);
		}
		const retry = hashes.rows.length > 0;
		const scheduledAt = retry
			? (stored[0] ?? null)
			: typeof metadata.scheduledAt === 'string'
				? metadata.scheduledAt
				: null;

		const existing = await db.query(
			`SELECT "dedupeKey", status::text AS status, attempts
			FROM email_logs WHERE "dedupeKey" = ANY($1::text[])`,
			[keys]
		);
		const fullPlan = planBroadcast(
			keys,
			existing.rows.map((row) => ({
				dedupeKey: String(row.dedupeKey),
				status: String(row.status),
				attempts: Number(row.attempts)
			})),
			// Hat die Rundmail schon Zeilen, ist das ein erneuter Versuch: keine
			// neuen Empfänger, nur fehlgeschlagene noch einmal.
			{ retry, maxAttempts }
		);
		// Ausgeschlossene erst nach dem Plan unter der Sperre entfernen: wer
		// jetzt fehlgeschlagen ist (auch wenn die Zeile bei der Prüfung noch
		// lief), wird nicht beschickt. Wer die Mail hat oder bei wem sie offen
		// ist, zählt weiter dort.
		const excluded = (/** @type {string} */ key) =>
			exclude.has(/** @type {BroadcastRecipient} */ (byKey.get(key)).id);
		const plan = {
			...fullPlan,
			insert: fullPlan.insert.filter((key) => !excluded(key)),
			claim: fullPlan.claim.filter((key) => !excluded(key))
		};
		const skipped =
			fullPlan.insert.length - plan.insert.length + (fullPlan.claim.length - plan.claim.length);

		/** @type {BroadcastItem[]} */
		const items = [];
		if (plan.insert.length > 0) {
			const fresh = plan.insert.map((key) => ({
				logId: randomUUID(),
				dedupeKey: key,
				recipient: /** @type {BroadcastRecipient} */ (byKey.get(key))
			}));
			const inserted = await db.query(
				`INSERT INTO email_logs
					(id, "userId", "companyId", "toEmail", type, "dedupeKey", status, attempts, metadata, "createdAt", "updatedAt")
				SELECT v.id, v.user_id, v.company_id, v.to_email, $6, v.dedupe_key, 'PENDING', 0, $7::jsonb,
					now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC'
				FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[])
					AS v(id, user_id, company_id, to_email, dedupe_key)
				ON CONFLICT ("dedupeKey") DO NOTHING
				RETURNING "dedupeKey"`,
				[
					fresh.map((item) => item.logId),
					fresh.map((item) => item.recipient.id),
					fresh.map((item) => item.recipient.companyId),
					fresh.map((item) => item.recipient.email),
					fresh.map((item) => item.dedupeKey),
					BROADCAST_TYPE,
					JSON.stringify(metadata)
				]
			);
			const done = new Set(inserted.rows.map((row) => String(row.dedupeKey)));
			for (const item of fresh) if (done.has(item.dedupeKey)) items.push({ ...item, attempts: 0 });
		}

		if (plan.claim.length > 0) {
			// Nur fehlgeschlagene Zeilen dieser Rundmail mit Versuchen übrig. Die
			// Adresse kommt frisch aus der Datenbank (falls sie sich geändert hat).
			const claimed = await db.query(
				`UPDATE email_logs AS l
				SET status = 'PENDING', error = NULL, "toEmail" = v.to_email,
					"updatedAt" = now() AT TIME ZONE 'UTC'
				FROM unnest($1::text[], $2::text[]) AS v(dedupe_key, to_email)
				WHERE l."dedupeKey" = v.dedupe_key AND l.type = $3
					AND l.status = 'FAILED' AND l.attempts < $4
				RETURNING l.id, l."dedupeKey", l.attempts`,
				[
					plan.claim,
					plan.claim.map((key) => byKey.get(key)?.email ?? null),
					BROADCAST_TYPE,
					maxAttempts
				]
			);
			for (const row of claimed.rows) {
				const recipient = byKey.get(String(row.dedupeKey));
				if (!recipient) continue;
				items.push({
					logId: String(row.id),
					dedupeKey: String(row.dedupeKey),
					recipient,
					attempts: Number(row.attempts)
				});
			}
		}

		// Reihenfolge wie die Empfängerliste.
		const order = new Map(keys.map((key, index) => [key, index]));
		items.sort((a, b) => (order.get(a.dedupeKey) ?? 0) - (order.get(b.dedupeKey) ?? 0));
		return { items, plan, skipped, scheduledAt };
	});
}

/**
 * Verschickt eine Rundmail oder versucht ihre fehlgeschlagenen Mails erneut.
 *
 * 1. Beim ersten Versand legt eine Transaktion pro Empfänger eine Zeile
 *    `PENDING` an (`dedupeKey` `broadcast:<broadcastId>:<userId>`,
 *    eindeutig). Hat die Rundmail schon Zeilen (erneuter Versuch), entstehen
 *    keine neuen: die Transaktion beansprucht nur Zeilen dieser Rundmail, die
 *    `FAILED` sind und noch Versuche übrig haben (`attempts < maxAttempts`). Zeilen `SENT` oder
 *    `PENDING` werden übersprungen: wer die Mail hat oder bei wem es unklar
 *    ist, bekommt sie nicht noch einmal. Hat die Rundmail schon Zeilen mit
 *    anderem Inhalt (`metadata.contentHash`), wird nichts geschrieben.
 *    User-IDs in `excludeFromClaim` (Einwilligung oder Bestätigung fehlt
 *    inzwischen) werden nach dem Plan unter der Sperre weder angelegt noch
 *    beansprucht und als `skipped` gezählt.
 * 2. Versand in Batches (`sendChunk`), erst dort wird pro Batch gerendert
 *    (nie alle Mails auf einmal im Speicher). Der `dedupeKey` ist der
 *    Idempotency-Key bei Lettermint, auch beim erneuten Versuch.
 *    Geplant (`scheduledAt`, schon geprüft, ISO in UTC): der Zeitpunkt steht
 *    beim ersten Versand in `metadata`, jede Mail bekommt ihn als
 *    `scheduled_at`. Beim erneuten Versuch gilt der gespeicherte Zeitpunkt
 *    (siehe `claimRows`); ist er vorbei oder weniger als
 *    `SCHEDULE_SEND_MARGIN_MS` entfernt, gehen die Mails sofort raus. Das
 *    wird pro Batch einmal entschieden, damit Wiederholungen desselben
 *    Batches denselben Inhalt (und damit dasselbe Idempotency-Ergebnis)
 *    haben.
 * 3. Nach jedem Batch eine eigene Transaktion mit `SENT`, `FAILED` oder
 *    (unklar) `PENDING` mit Meldung. Nach einem schweren Fehler oder offenem
 *    Ausgang wird der Rest als `FAILED` „Nicht versucht“ markiert, ohne
 *    Versuch (`attempts` bleibt), also beim nächsten Mal erneut sendbar.
 *
 * @param {{
 *   broadcastId: string,
 *   content: import('#lib/broadcast/render.js').BroadcastContent,
 *   recipients: BroadcastRecipient[],
 *   audience: string,
 *   actor: Actor,
 *   config: import('#lib/server/broadcast.js').BroadcastConfig,
 *   sendBatch: (messages: import('#lib/server/lettermint.js').LettermintMessage[]) => Promise<import('#lib/server/lettermint.js').SendResult[]>,
 *   excludeFromClaim?: Iterable<string>,
 *   scheduledAt?: string | null,
 *   now?: () => number,
 *   chunkSize?: number,
 *   maxAttempts?: number,
 *   sleep?: (ms: number) => Promise<void>,
 *   retryDelays?: number[]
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
	excludeFromClaim = [],
	scheduledAt = null,
	now = Date.now,
	chunkSize = BROADCAST_CHUNK_SIZE,
	maxAttempts = MAX_BROADCAST_ATTEMPTS,
	sleep,
	retryDelays
}) {
	const contentHash = broadcastContentHash(content);
	const metadata = {
		broadcastId,
		contentHash,
		subject: content.subject,
		mode: content.mode,
		audience: audience.slice(0, 500),
		recipients: recipients.length,
		// Fakten aus der Datenbank beim Versand, unabhängig davon, was die Seite
		// über Filter und einzeln hinzugefügte Konten behauptet.
		withoutMarketing: recipients.filter((recipient) => !recipient.marketing).length,
		withoutVerified: recipients.filter((recipient) => !recipient.verified).length,
		adminUserId: actor.id,
		adminEmail: actor.email,
		source: 'konta-admin',
		// Nur beim ersten Versand verwendet, danach gilt der gespeicherte.
		...(scheduledAt ? { scheduledAt } : {})
	};

	const {
		items,
		plan,
		skipped,
		scheduledAt: schedule
	} = await claimRows({
		broadcastId,
		contentHash,
		recipients,
		metadata,
		maxAttempts,
		exclude: new Set(excludeFromClaim)
	});

	/** @type {BroadcastResult} */
	const result = {
		total: recipients.length,
		sent: 0,
		failed: 0,
		retryable: 0,
		unknown: 0,
		retried: 0,
		notIncluded: plan.notIncluded,
		alreadySent: plan.alreadySent,
		inProgress: plan.inProgress,
		exhausted: plan.exhausted,
		skipped,
		unrecorded: 0,
		scheduledAt: null,
		error: null
	};
	const attemptsBefore = new Map(items.map((item) => [item.logId, item.attempts]));
	const retriedIds = new Set(items.filter((item) => item.attempts > 0).map((item) => item.logId));
	const prepared = prepareBroadcast(content);

	/** @type {string | null} Grund, den Rest nicht mehr zu versuchen. */
	let abortReason = null;

	for (const batch of chunk(items, chunkSize)) {
		/** @type {BroadcastOutcome[]} */
		let outcomes;
		if (abortReason) {
			const reason = notAttemptedMessage(abortReason);
			outcomes = batch.map((item) => ({
				logId: item.logId,
				status: 'FAILED',
				messageId: null,
				error: reason,
				attempted: 0
			}));
		} else {
			// Pro Batch einmal entscheiden (siehe oben), nie zwischen Wiederholungen.
			const sendAt = scheduleForSend(schedule, now());
			// Erst hier rendern: nur ein Batch Mails im Speicher.
			const sent = await sendChunk(
				batch.map((item) => ({
					logId: item.logId,
					dedupeKey: item.dedupeKey,
					message: buildMessage(
						renderPrepared(prepared, item.recipient),
						item.recipient.email,
						config,
						{
							idempotencyKey: item.dedupeKey,
							metadata: { broadcastId, userId: item.recipient.id, type: BROADCAST_TYPE },
							scheduledAt: sendAt
						}
					)
				})),
				sendBatch,
				{ sleep, retryDelays }
			);
			outcomes = sent.outcomes;
			if (sendAt && sent.outcomes.some((outcome) => outcome.status === 'SENT')) {
				result.scheduledAt = sendAt;
			}
			result.error ??= sent.error;
			if (sent.abort) abortReason = sent.abort;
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
			if (retriedIds.has(outcome.logId)) result.retried += 1;
			if (outcome.status === 'SENT') result.sent += 1;
			else if (outcome.status === 'UNKNOWN') result.unknown += 1;
			else {
				result.failed += 1;
				if ((attemptsBefore.get(outcome.logId) ?? 0) + outcome.attempted < maxAttempts) {
					result.retryable += 1;
				}
			}
		}
	}

	logChange(actor, 'broadcast', {
		broadcastId,
		subject: content.subject,
		...Object.fromEntries(Object.entries(result).filter(([key]) => key !== 'error'))
	});
	return result;
}
