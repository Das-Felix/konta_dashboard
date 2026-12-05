import { describe, expect, it } from 'vitest';
import {
	SCHEDULE_MAX_LEAD_MS,
	SCHEDULE_MIN_LEAD_MS,
	SCHEDULE_SEND_MARGIN_MS,
	describeSchedule,
	isScheduledAhead,
	parseLocalDateTime,
	parseSchedule,
	scheduleButtonLabel,
	scheduleForSend,
	toLocalInputValue,
	viennaToUtcCandidates
} from './schedule.js';

const NOW = Date.parse('2026-12-05T10:00:00Z');

describe('rundmail: planen', () => {
	it('liest nur das Format von datetime-local', () => {
		expect(parseLocalDateTime('2026-12-24T09:00')).toEqual({
			year: 2026,
			month: 12,
			day: 24,
			hour: 9,
			minute: 0
		});
		expect(parseLocalDateTime('2026-12-24T09:00:00')).toMatchObject({ hour: 9 });
		expect(parseLocalDateTime('2026-12-24T09:00:30')).toBeNull();
		expect(parseLocalDateTime('2026-12-24T09:00Z')).toBeNull();
		expect(parseLocalDateTime('2026-12-24T09:00+01:00')).toBeNull();
		expect(parseLocalDateTime('2026-02-30T09:00')).toBeNull();
		expect(parseLocalDateTime('2026-12-24T24:00')).toBeNull();
		expect(parseLocalDateTime('2026-13-01T09:00')).toBeNull();
		expect(parseLocalDateTime('２026-12-24T09:00')).toBeNull();
		expect(parseLocalDateTime('tomorrow at 9am')).toBeNull();
		expect(parseLocalDateTime('')).toBeNull();
	});

	it('rechnet Wiener Zeit in UTC um, Winter und Sommer', () => {
		expect(parseSchedule('2026-12-24T09:00', NOW)).toEqual({
			ok: true,
			scheduledAt: '2026-12-24T08:00:00.000Z'
		});
		const summer = Date.parse('2027-06-01T10:00:00Z');
		expect(parseSchedule('2027-06-20T09:00', summer)).toEqual({
			ok: true,
			scheduledAt: '2027-06-20T07:00:00.000Z'
		});
		expect(toLocalInputValue(Date.parse('2026-12-24T08:00:00Z'))).toBe('2026-12-24T09:00');
	});

	it('lehnt die Lücke bei der Umstellung auf Sommerzeit ab', () => {
		const march = Date.parse('2027-03-10T10:00:00Z');
		// 28. März 2027: 02:00 wird zu 03:00.
		expect(viennaToUtcCandidates({ year: 2027, month: 3, day: 28, hour: 2, minute: 30 })).toEqual(
			[]
		);
		const gap = parseSchedule('2027-03-28T02:30', march);
		expect(gap.ok).toBe(false);
		expect(!gap.ok && gap.error).toContain('gibt es am 28. März 2027 nicht');
		// Direkt davor und danach gibt es die Zeit.
		expect(parseSchedule('2027-03-28T01:59', march)).toEqual({
			ok: true,
			scheduledAt: '2027-03-28T00:59:00.000Z'
		});
		expect(parseSchedule('2027-03-28T03:00', march)).toEqual({
			ok: true,
			scheduledAt: '2027-03-28T01:00:00.000Z'
		});
	});

	it('lehnt die doppelte Stunde bei der Umstellung auf Winterzeit ab', () => {
		const october = Date.parse('2026-10-10T10:00:00Z');
		// 25. Oktober 2026: 03:00 wird zu 02:00, 02:30 gibt es zweimal.
		expect(viennaToUtcCandidates({ year: 2026, month: 10, day: 25, hour: 2, minute: 30 })).toEqual([
			Date.parse('2026-10-25T00:30:00Z'),
			Date.parse('2026-10-25T01:30:00Z')
		]);
		const twice = parseSchedule('2026-10-25T02:30', october);
		expect(twice.ok).toBe(false);
		expect(!twice.ok && twice.error).toContain('gibt es am 25. Oktober 2026 zweimal');
		expect(parseSchedule('2026-10-25T01:59', october)).toEqual({
			ok: true,
			scheduledAt: '2026-10-24T23:59:00.000Z'
		});
		expect(parseSchedule('2026-10-25T03:00', october)).toEqual({
			ok: true,
			scheduledAt: '2026-10-25T02:00:00.000Z'
		});
	});

	it('prüft frühesten und spätesten Zeitpunkt', () => {
		// NOW ist 11:00 in Wien.
		expect(parseSchedule('2026-12-05T11:04', NOW).ok).toBe(false);
		expect(parseSchedule('2026-12-05T11:05', NOW)).toMatchObject({ ok: true });
		expect(parseSchedule('2026-12-05T10:00', NOW)).toMatchObject({
			ok: false,
			error: 'Der Zeitpunkt muss mindestens 5 Minuten in der Zukunft liegen.'
		});
		expect(parseSchedule('2027-01-02T11:00', NOW)).toMatchObject({ ok: true });
		expect(parseSchedule('2027-01-02T11:01', NOW)).toMatchObject({
			ok: false,
			error: 'Planen geht höchstens 28 Tage im Voraus.'
		});
		expect(parseSchedule('', NOW)).toMatchObject({ ok: false });
		expect(SCHEDULE_MIN_LEAD_MS).toBe(5 * 60_000);
		// Lettermint erlaubt bis 30 Tage.
		expect(SCHEDULE_MAX_LEAD_MS).toBeLessThan(30 * 24 * 3_600_000);
	});

	it('plant beim Übergeben nur, wenn der Zeitpunkt weit genug weg ist', () => {
		const at = '2026-12-24T08:00:00.000Z';
		const time = Date.parse(at);
		expect(scheduleForSend(at, NOW)).toBe(at);
		expect(scheduleForSend(at, time - SCHEDULE_SEND_MARGIN_MS)).toBe(at);
		expect(scheduleForSend(at, time - SCHEDULE_SEND_MARGIN_MS + 1)).toBeNull();
		expect(scheduleForSend(at, time + 1)).toBeNull();
		expect(scheduleForSend(null, NOW)).toBeNull();
		expect(scheduleForSend('kaputt', NOW)).toBeNull();
	});

	it('beschreibt den geplanten Versand', () => {
		expect(isScheduledAhead('2026-12-24T08:00:00.000Z', NOW)).toBe(true);
		expect(isScheduledAhead('2026-12-01T08:00:00.000Z', NOW)).toBe(false);
		expect(isScheduledAhead(null, NOW)).toBe(false);
		expect(describeSchedule('2026-12-24T08:00:00.000Z')).toBe(
			'Geplant für 24. Dezember 2026, 09:00'
		);
		expect(scheduleButtonLabel('2027-01-06T08:30:00.000Z')).toBe('Für 6. Jänner um 09:30 planen');
	});
});
