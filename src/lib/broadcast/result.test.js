import { describe, expect, it } from 'vitest';
import { describeResult, isUncertainError, phaseAfter } from './result.js';

const EMPTY = {
	sent: 0,
	failed: 0,
	retryable: 0,
	unknown: 0,
	retried: 0,
	alreadySent: 0,
	inProgress: 0,
	exhausted: 0,
	notIncluded: 0,
	unrecorded: 0,
	error: null
};

describe('rundmail: ergebnis', () => {
	it('alles verschickt', () => {
		expect(describeResult({ ...EMPTY, sent: 1200 }, 3)).toEqual({
			tone: 'info',
			title: 'Rundmail verschickt',
			summary: '1.200 versendet.',
			canRetry: false
		});
	});

	it('mit Fehlern: erneut sendbar, unklare getrennt', () => {
		const result = describeResult(
			{ ...EMPTY, sent: 8, failed: 3, retryable: 2, unknown: 1, error: 'Lettermint 422: x' },
			3
		);
		expect(result.tone).toBe('error');
		expect(result.title).toBe('Rundmail mit Fehlern verschickt');
		expect(result.canRetry).toBe(true);
		expect(result.summary).toBe(
			'8 versendet, 3 fehlgeschlagen (1 davon ohne weitere Versuche), 1 unklar, ob Lettermint sie angenommen hat (bitte dort prüfen, sie werden nicht erneut gesendet).'
		);
	});

	it('erneuter Versuch und nichts mehr zu tun', () => {
		expect(describeResult({ ...EMPTY, sent: 2, retried: 2, alreadySent: 5 }, 3)).toMatchObject({
			tone: 'info',
			title: 'Fehlgeschlagene erneut gesendet',
			summary: '2 erneut versendet, 5 hatten die Mail schon.'
		});
		expect(describeResult({ ...EMPTY, alreadySent: 5, inProgress: 1, exhausted: 2 }, 3)).toEqual({
			tone: 'error',
			title: 'Nichts verschickt',
			summary:
				'0 versendet, 5 hatten die Mail schon, 1 noch offen oder unklar, nicht erneut gesendet, 2 nach 3 Versuchen nicht mehr gesendet.',
			canRetry: false
		});
		expect(describeResult({ ...EMPTY, failed: 2, retryable: 2 }, 3)).toMatchObject({
			title: 'Nichts verschickt',
			summary: '2 fehlgeschlagen.',
			canRetry: true
		});
	});
});

describe('rundmail: phase nach dem versand', () => {
	it('abgeschlossen nur, wenn nichts mehr offen ist', () => {
		expect(phaseAfter({ ...EMPTY, sent: 10, alreadySent: 3, exhausted: 2 })).toBe('done');
		expect(phaseAfter({})).toBe('done');
		expect(phaseAfter({ ...EMPTY, retryable: 1 })).toBe('retry');
		expect(phaseAfter({ ...EMPTY, inProgress: 1 })).toBe('retry');
		expect(phaseAfter({ ...EMPTY, unknown: 1 })).toBe('retry');
		expect(phaseAfter({ ...EMPTY, unrecorded: 1 })).toBe('retry');
		// „Nichts zu senden“, aber noch etwas offen: bleibt beim erneuten Versuch.
		expect(phaseAfter({ inProgress: 2 })).toBe('retry');
		expect(phaseAfter({ inProgress: 0 })).toBe('done');
	});

	it('nur 5xx oder keine Antwort heißt Ausgang offen', () => {
		expect(isUncertainError(undefined)).toBe(true);
		expect(isUncertainError(0)).toBe(true);
		expect(isUncertainError(500)).toBe(true);
		expect(isUncertainError(504)).toBe(true);
		expect(isUncertainError(403)).toBe(false);
		expect(isUncertainError(413)).toBe(false);
		expect(isUncertainError(400)).toBe(false);
	});
});

describe('rundmail: übersprungene beim erneuten versuch', () => {
	it('nennt Übersprungene', () => {
		expect(describeResult({ ...EMPTY, sent: 2, retried: 2, skipped: 1 }, 3).summary).toBe(
			'2 erneut versendet, 1 übersprungen, weil Einwilligung oder bestätigte E-Mail inzwischen fehlen.'
		);
	});

	it('geplant: übergeben statt versendet, solange der Zeitpunkt vor uns liegt', () => {
		const now = Date.parse('2026-12-05T10:00:00Z');
		const planned = { ...EMPTY, sent: 40, scheduledAt: '2026-12-24T08:00:00.000Z' };
		expect(describeResult(planned, 3, now)).toEqual({
			tone: 'info',
			title: 'Rundmail geplant',
			summary: '40 an Lettermint übergeben, Versand am 24. Dezember 2026, 09:00.',
			canRetry: false
		});
		expect(describeResult({ ...planned, failed: 2, retryable: 2 }, 3, now)).toMatchObject({
			title: 'Rundmail mit Fehlern geplant',
			canRetry: true
		});
		expect(describeResult({ ...planned, sent: 2, retried: 2 }, 3, now)).toMatchObject({
			title: 'Fehlgeschlagene erneut geplant',
			summary: '2 erneut an Lettermint übergeben, Versand am 24. Dezember 2026, 09:00.'
		});
		// Danach wie ein normaler Versand.
		expect(describeResult(planned, 3, Date.parse('2026-12-24T09:00:00Z'))).toMatchObject({
			title: 'Rundmail verschickt',
			summary: '40 versendet.'
		});
	});
});
