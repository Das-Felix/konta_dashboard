/**
 * Ergebnis eines Versands für die Anzeige. Reine Funktion, damit Seite und
 * Tests dieselben Texte sehen.
 */

import { formatNumber } from '#lib/format.js';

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
 * @property {number} alreadySent
 * @property {number} inProgress
 * @property {number} exhausted
 * @property {number} unrecorded
 * @property {string | null} error
 */

const count = formatNumber;

/**
 * @param {ResultCounts} result
 * @param {number} maxAttempts
 * @returns {{ tone: 'info' | 'error', title: string, summary: string, canRetry: boolean }}
 */
export function describeResult(result, maxAttempts) {
	const problems = result.failed + result.unknown + result.unrecorded;
	/** @type {string[]} */
	const parts = [];
	if (result.sent > 0 || problems === 0) {
		parts.push(
			result.retried > 0 && result.retried === result.sent + problems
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
	if (result.inProgress > 0) {
		parts.push(`${count(result.inProgress)} noch offen oder unklar, nicht erneut gesendet`);
	}
	if (result.exhausted > 0) {
		parts.push(`${count(result.exhausted)} nach ${maxAttempts} Versuchen nicht mehr gesendet`);
	}

	const canRetry = result.retryable > 0 && result.unrecorded === 0;
	let title = 'Rundmail verschickt';
	if (result.sent === 0) title = 'Nichts verschickt';
	else if (problems > 0) title = 'Rundmail mit Fehlern verschickt';
	else if (result.retried > 0) title = 'Fehlgeschlagene erneut gesendet';

	return {
		tone: result.sent === 0 || problems > 0 ? 'error' : 'info',
		title,
		summary: `${parts.join(', ')}.`,
		canRetry
	};
}
