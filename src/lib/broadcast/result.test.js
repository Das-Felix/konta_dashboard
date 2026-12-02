import { describe, expect, it } from 'vitest';
import { describeResult } from './result.js';

const EMPTY = {
	sent: 0,
	failed: 0,
	retryable: 0,
	unknown: 0,
	retried: 0,
	alreadySent: 0,
	inProgress: 0,
	exhausted: 0,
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
