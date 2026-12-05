/**
 * Rundmails (/rundmail): Zugang, Konfiguration und der Aufbau der
 * Lettermint-Nachrichten. Geschrieben (email_logs) wird nur in
 * `manage/operations.js`.
 */

import { createHash } from 'node:crypto';
import {
	BROADCAST_FROM,
	BROADCAST_REPLY_TO,
	LETTERMINT_API_TOKEN,
	LETTERMINT_BROADCAST_ROUTE
} from '$app/env/private';
import { getManageAccess } from '#lib/server/manage/access.js';
import { createLettermintClient } from '#lib/server/lettermint.js';
import { formatDateTime, formatDateTimeLong, formatNumber } from '#lib/format.js';
import { isScheduledAhead } from '#lib/broadcast/schedule.js';

/** Höchstzahl Empfänger pro Rundmail. */
export const MAX_RECIPIENTS = 5000;
/** Mails pro Batch-Anfrage an Lettermint (API erlaubt 500). */
export const BROADCAST_CHUNK_SIZE = 100;

/** `email_logs.type` für Rundmails. */
export const BROADCAST_TYPE = 'broadcast';

/**
 * So oft wird eine Zeile höchstens an Lettermint übergeben (erster Versand
 * und erneute Versuche zusammen). Danach bleibt sie `FAILED`.
 */
export const MAX_BROADCAST_ATTEMPTS = 3;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const USER_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * @typedef {import('#lib/server/manage/access.js').ManageAccess} ManageAccess
 * @typedef {{ from: string, replyTo: string | null, route: string, token: string }} BroadcastConfig
 */

/**
 * Wie `getManageAccess`, dazu müssen Lettermint und Absender eingerichtet
 * sein. 404 für alle, die nicht verwalten dürfen.
 *
 * @param {import('#lib/server/auth.js').AdminSession | null} admin
 * @returns {Promise<ManageAccess>}
 */
export async function getBroadcastAccess(admin) {
	const access = await getManageAccess(admin);
	/** @type {string[]} */
	const missing = [];
	if (!LETTERMINT_API_TOKEN) missing.push('LETTERMINT_API_TOKEN');
	if (!BROADCAST_FROM) missing.push('BROADCAST_FROM');
	if (access.status === 'unconfigured') {
		return { status: 'unconfigured', missing: [...access.missing, ...missing] };
	}
	if (missing.length > 0) return { status: 'unconfigured', missing };
	return access;
}

/**
 * @returns {BroadcastConfig}
 */
export function getBroadcastConfig() {
	if (!LETTERMINT_API_TOKEN || !BROADCAST_FROM) throw new Error('Rundmail ist nicht eingerichtet.');
	return {
		token: LETTERMINT_API_TOKEN,
		from: BROADCAST_FROM,
		replyTo: BROADCAST_REPLY_TO ?? null,
		route: LETTERMINT_BROADCAST_ROUTE
	};
}

/**
 * @param {BroadcastConfig} config
 */
export function getLettermintClient(config) {
	return createLettermintClient({ token: config.token });
}

/**
 * @param {string} value
 * @returns {boolean}
 */
export function isBroadcastId(value) {
	return UUID_PATTERN.test(value);
}

/**
 * Liste der User-IDs aus dem Formular: getrimmt, ohne Duplikate, nur
 * plausible IDs. `null`, wenn etwas nicht passt (dann wird nichts gesendet).
 *
 * @param {string} raw kommagetrennt
 * @param {number} [max]
 * @returns {string[] | null}
 */
export function parseUserIds(raw, max = MAX_RECIPIENTS) {
	const ids = [
		...new Set(
			raw
				.split(',')
				.map((id) => id.trim())
				.filter(Boolean)
		)
	];
	if (ids.length > max) return null;
	if (!ids.every((id) => USER_ID_PATTERN.test(id))) return null;
	return ids;
}

/**
 * `dedupeKey` und Idempotency-Key einer Rundmail-Zeile.
 *
 * @param {string} broadcastId
 * @param {string} userId
 * @returns {string}
 */
export function broadcastDedupeKey(broadcastId, userId) {
	return `broadcast:${broadcastId}:${userId}`;
}

/**
 * Fingerabdruck des Inhalts (SHA-256 über Format, Betreff und Text). Steht in
 * `metadata.contentHash` jeder Zeile und bindet die `broadcastId` an genau
 * diesen Inhalt: ein erneuter Versand mit derselben ID und anderem Inhalt
 * wird abgelehnt.
 *
 * @param {import('#lib/broadcast/render.js').BroadcastContent} content
 * @returns {string}
 */
export function broadcastContentHash(content) {
	return createHash('sha256')
		.update(JSON.stringify([content.mode, content.subject, content.body]))
		.digest('hex');
}

/**
 * @typedef {Object} ExistingRow
 * @property {string} dedupeKey
 * @property {string} status
 * @property {number} attempts
 *
 * @typedef {Object} BroadcastPlan
 * @property {string[]} insert Empfänger ohne Zeile: neu anlegen und senden
 *   (nur beim ersten Versand einer Rundmail)
 * @property {number} notIncluded Empfänger ohne Zeile bei einem erneuten
 *   Versuch: gehören nicht zu dieser Rundmail, bekommen nichts
 * @property {string[]} claim Zeilen `FAILED` mit Versuchen übrig: erneut senden
 * @property {number} alreadySent schon `SENT` (oder `SKIPPED`): nichts tun
 * @property {number} inProgress noch `PENDING` (läuft gerade oder unklar): nichts tun
 * @property {number} exhausted `FAILED` ohne Versuche übrig: nichts tun
 */

/**
 * Was ein Versand mit diesen Keys tun würde. Dieselbe Rechnung prüft die
 * Seite vor dem Code (Lese-Pool) und `sendBroadcast` in der Transaktion.
 *
 * Hat die Rundmail schon Zeilen (`retry`), ist es ein erneuter Versuch: dann
 * entstehen keine neuen Zeilen, es gehen nur fehlgeschlagene noch einmal
 * raus. Neue Empfänger brauchen eine neue Rundmail.
 *
 * @param {string[]} keys `dedupeKey` pro Empfänger
 * @param {ExistingRow[]} existing schon vorhandene Zeilen dieser Keys
 * @param {{ retry: boolean, maxAttempts?: number }} options
 * @returns {BroadcastPlan}
 */
export function planBroadcast(keys, existing, { retry, maxAttempts = MAX_BROADCAST_ATTEMPTS }) {
	const rows = new Map(existing.map((row) => [row.dedupeKey, row]));
	/** @type {BroadcastPlan} */
	const plan = {
		insert: [],
		notIncluded: 0,
		claim: [],
		alreadySent: 0,
		inProgress: 0,
		exhausted: 0
	};
	for (const key of keys) {
		const row = rows.get(key);
		if (!row && retry) plan.notIncluded += 1;
		else if (!row) plan.insert.push(key);
		else if (row.status === 'FAILED' && row.attempts < maxAttempts) plan.claim.push(key);
		else if (row.status === 'FAILED') plan.exhausted += 1;
		else if (row.status === 'PENDING') plan.inProgress += 1;
		else plan.alreadySent += 1;
	}
	return plan;
}

/**
 * @typedef {Object} SameContentRow
 * @property {string} broadcastId
 * @property {Date} createdAt
 * @property {number} total
 * @property {Date | null} [scheduledAt] geplanter Versand dieser Rundmail
 *
 * @typedef {Object} DuplicateNotice
 * @property {string} message
 * @property {string} at ISO-Zeitpunkt der jüngsten Rundmail mit diesem Inhalt
 * @property {number} recipients Zeilen dieser Rundmails zusammen
 * @property {number} broadcasts
 */

/**
 * Warnung, wenn derselbe Inhalt unter einer anderen `broadcastId` in den
 * letzten 24 Stunden rausging oder geplant ist (siehe
 * `findRecentSameContent`). `null`, wenn nicht.
 *
 * @param {SameContentRow[]} rows neueste zuerst
 * @param {number} [now]
 * @returns {DuplicateNotice | null}
 */
export function describeDuplicate(rows, now = Date.now()) {
	if (rows.length === 0) return null;
	const latest = rows.reduce((a, b) => (b.createdAt > a.createdAt ? b : a));
	const recipients = rows.reduce((sum, row) => sum + row.total, 0);
	const planned = rows.filter((row) => isScheduledAhead(row.scheduledAt, now));
	const when = formatDateTime(latest.createdAt);
	const what =
		rows.length === 1
			? `am ${when} an ${formatNumber(recipients)} Empfänger`
			: `${rows.length}-mal, zuletzt am ${when}, an zusammen ${formatNumber(recipients)} Empfänger`;
	const next = planned.reduce(
		(a, b) => (/** @type {Date} */ (b.scheduledAt) < /** @type {Date} */ (a.scheduledAt) ? b : a),
		planned[0]
	);
	const intro = next?.scheduledAt
		? `Eine Rundmail mit genau diesem Inhalt wurde ${what} an Lettermint übergeben und ist für ${formatDateTimeLong(next.scheduledAt)} geplant.`
		: `Eine Rundmail mit genau diesem Inhalt ging ${what} raus.`;
	return {
		message: `${intro} Es wurde nichts verschickt. Willst du sie wirklich noch einmal senden, bestätige das unten.`,
		at: latest.createdAt.toISOString(),
		recipients,
		broadcasts: rows.length
	};
}

/**
 * Eine Lettermint-Nachricht für genau einen Empfänger (nie mehrere in `to`).
 *
 * @param {import('#lib/broadcast/render.js').RenderedMail} mail
 * @param {string} toEmail
 * @param {BroadcastConfig} config
 * @param {{ idempotencyKey?: string, metadata?: Record<string, string>, scheduledAt?: string | null }} [extra]
 *   `scheduledAt`: geplanter Versand (ISO in UTC), wird `scheduled_at`
 * @returns {import('#lib/server/lettermint.js').LettermintMessage}
 */
export function buildMessage(mail, toEmail, config, extra = {}) {
	return {
		from: config.from,
		to: [toEmail],
		subject: mail.subject,
		route: config.route,
		html: mail.html,
		text: mail.text,
		...(config.replyTo ? { reply_to: [config.replyTo] } : {}),
		...(extra.metadata ? { metadata: extra.metadata } : {}),
		...(extra.idempotencyKey ? { idempotency_key: extra.idempotencyKey } : {}),
		...(extra.scheduledAt ? { scheduled_at: extra.scheduledAt } : {})
	};
}

/**
 * Einfache Drosselung im Speicher des Prozesses (eine Instanz).
 *
 * @param {{ limit: number, windowMs: number }} options
 */
export function createRateLimiter({ limit, windowMs }) {
	/** @type {Map<string, number[]>} */
	const hits = new Map();
	return {
		/**
		 * @param {string} key
		 * @param {number} [now]
		 * @returns {boolean} `true`, wenn erlaubt (und gezählt).
		 */
		take(key, now = Date.now()) {
			const recent = (hits.get(key) ?? []).filter((time) => time > now - windowMs);
			if (recent.length >= limit) {
				hits.set(key, recent);
				return false;
			}
			recent.push(now);
			hits.set(key, recent);
			return true;
		}
	};
}

/** Testmails: 10 pro 15 Minuten und Admin. */
export const testMailLimiter = createRateLimiter({ limit: 10, windowMs: 15 * 60 * 1000 });
