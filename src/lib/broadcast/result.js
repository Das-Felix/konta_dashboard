/**
 * Ergebnis eines Versands für die Anzeige. Reine Funktion, damit Seite und
 * Tests dieselben Texte sehen.
 */

import { formatDateTimeLong, formatNumber } from '#lib/format.js';
import { isScheduledAhead } from './schedule.js';

/**
 * Was die Seite vom Ergebnis braucht (`BroadcastResult` aus
 * `src/lib/server/manage/operations.js`).
 *
 * @typedef {Object} ResultCounts
 * @property {number} sent
 * @property {number} failed
 * @property {number} retryable
 * @property {number} unknown
 * @property {number} retried
 * @property {number} [notIncluded]
 * @property {number} [skipped] beim erneuten Versuch übersprungen: keine Einwilligung oder keine bestätigte E-Mail mehr
 * @property {number} alreadySent
 * @property {number} inProgress
 * @property {number} exhausted
 * @property {number} unrecorded
 * @property {string | null} [scheduledAt] geplanter Versand der übergebenen Mails (ISO in UTC)
 * @property {string | null} error
 */

const count = formatNumber;

/**
 * Geplant heißt: die Mails liegen bei Lettermint (`SENT` in der Datenbank),
 * verschickt werden sie erst zum Zeitpunkt. Solange der in der Zukunft
 * liegt, sagt der Text „übergeben“ und „geplant“, nie „versendet“.
 *
 * @param {ResultCounts} result
 * @param {number} maxAttempts
 * @param {number} [now]
 * @returns {{ tone: 'info' | 'error', title: string, summary: string, canRetry: boolean }}
 */
export function describeResult(result, maxAttempts, now = Date.now()) {
	const problems = result.failed + result.unknown + result.unrecorded;
	const scheduled = result.sent > 0 && isScheduledAhead(result.scheduledAt, now);
	/** @type {string[]} */
	const parts = [];
	if (result.sent > 0 || problems === 0) {
		const again = result.retried > 0 && result.retried === result.sent + problems;
		parts.push(
			scheduled
				? `${count(result.sent)} ${again ? 'erneut ' : ''}an Lettermint übergeben, Versand am ${formatDateTimeLong(/** @type {string} */ (result.scheduledAt))}`
				: again
					? `${count(result.sent)} erneut versendet`
					: `${count(result.sent)} versendet`
		);
	}
	if (result.failed > 0) {
		const final = result.failed - result.retryable;
		parts.push(
			`${count(result.failed)} fehlgeschlagen${final > 0 ? ` (${count(final)} davon ohne weitere Versuche)` : ''}`
		);
	}
	if (result.unknown > 0) {
		parts.push(
			`${count(result.unknown)} unklar, ob Lettermint sie angenommen hat (bitte dort prüfen, sie werden nicht erneut gesendet)`
		);
	}
	if (result.unrecorded > 0) parts.push(`${count(result.unrecorded)} ohne gespeicherten Status`);
	if (result.alreadySent > 0) parts.push(`${count(result.alreadySent)} hatten die Mail schon`);
	if (result.notIncluded) {
		parts.push(
			`${count(result.notIncluded)} neu ausgewählte nicht dabei (dafür braucht es eine neue Rundmail)`
		);
	}
	if (result.skipped) {
		parts.push(
			`${count(result.skipped)} übersprungen, weil Einwilligung oder bestätigte E-Mail inzwischen fehlen`
		);
	}
	if (result.inProgress > 0) {
		parts.push(`${count(result.inProgress)} noch offen oder unklar, nicht erneut gesendet`);
	}
	if (result.exhausted > 0) {
		parts.push(`${count(result.exhausted)} nach ${maxAttempts} Versuchen nicht mehr gesendet`);
	}

	const canRetry = result.retryable > 0 && result.unrecorded === 0;
	let title = scheduled ? 'Rundmail geplant' : 'Rundmail verschickt';
	if (result.sent === 0) title = 'Nichts verschickt';
	else if (problems > 0)
		title = scheduled ? 'Rundmail mit Fehlern geplant' : 'Rundmail mit Fehlern verschickt';
	else if (result.retried > 0) {
		title = scheduled ? 'Fehlgeschlagene erneut geplant' : 'Fehlgeschlagene erneut gesendet';
	}

	return {
		tone: result.sent === 0 || problems > 0 ? 'error' : 'info',
		title,
		summary: `${parts.join(', ')}.`,
		canRetry
	};
}

/**
 * @typedef {'draft' | 'retry' | 'done'} Phase
 */

/**
 * Phase des Entwurfs nach einem Versand. `done` (nur noch „Neue Rundmail“)
 * erst, wenn nichts mehr offen ist: nichts erneut sendbar, nichts `PENDING`
 * (läuft noch oder unklar), kein ungespeicherter Status. Sonst `retry`,
 * damit die `broadcastId` erhalten bleibt.
 *
 * @param {{ retryable?: number, inProgress?: number, unknown?: number, unrecorded?: number, [key: string]: unknown }} counts
 * @returns {Phase}
 */
export function phaseAfter({ retryable = 0, inProgress = 0, unknown = 0, unrecorded = 0 }) {
	return retryable + inProgress + unknown + unrecorded > 0 ? 'retry' : 'done';
}

/**
 * Ist bei einer Fehlerantwort (`result.type === 'error'`) offen, ob der
 * Versand lief? Bei Serverfehlern, Gateway-Zeitlimits und Netzwerkfehlern
 * (kein Status) ja. Bei 4xx (2FA weg, CSRF, Anfrage zu groß) hat der Server
 * die Aktion gar nicht oder nicht bis zum Versand ausgeführt.
 *
 * @param {number | undefined} status
 * @returns {boolean}
 */
export function isUncertainError(status) {
	return status === undefined || status === 0 || status >= 500;
}
