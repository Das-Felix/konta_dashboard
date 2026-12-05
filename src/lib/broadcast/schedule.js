/**
 * Geplanter Versand einer Rundmail. Reine Funktionen, dieselben für Seite
 * und Server: das Formular schickt die Wiener Ortszeit aus dem Feld
 * `datetime-local` (`2026-12-24T09:00`), der Server rechnet sie selbst in
 * UTC um und prüft die Grenzen. Eine im Browser berechnete UTC-Zeit zählt
 * nie.
 *
 * Lettermint nimmt geplante Mails 30 Sekunden bis 30 Tage nach Eingang der
 * Anfrage an (https://lettermint.co/docs/platform/emails/scheduling). Die
 * Grenzen hier liegen bewusst innerhalb davon.
 */

import { formatDate, formatDateTimeLong, formatDayMonth, formatTime } from '#lib/format.js';

export const SCHEDULE_TIME_ZONE = 'Europe/Vienna';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** Frühester Zeitpunkt: so weit nach dem Absenden. */
export const SCHEDULE_MIN_LEAD_MS = 5 * MINUTE_MS;
/** Spätester Zeitpunkt: 28 Tage nach dem Absenden (Lettermint erlaubt 30). */
export const SCHEDULE_MAX_LEAD_DAYS = 28;
export const SCHEDULE_MAX_LEAD_MS = SCHEDULE_MAX_LEAD_DAYS * DAY_MS;
/**
 * Liegt der Zeitpunkt beim Übergeben eines Batches weniger als das in der
 * Zukunft (etwa beim erneuten Versuch kurz davor), geht der Batch sofort
 * raus. Lettermint lehnt Zeitpunkte unter 30 Sekunden ab.
 */
export const SCHEDULE_SEND_MARGIN_MS = 2 * MINUTE_MS;

/**
 * @typedef {Object} LocalDateTime
 * @property {number} year
 * @property {number} month 1 bis 12
 * @property {number} day
 * @property {number} hour
 * @property {number} minute
 */

/**
 * @param {string} text
 * @param {number} start
 * @param {number} length
 * @returns {number | null}
 */
function digits(text, start, length) {
	let value = 0;
	for (let index = start; index < start + length; index += 1) {
		const code = text.charCodeAt(index);
		if (code < 48 || code > 57) return null;
		value = value * 10 + (code - 48);
	}
	return value;
}

/**
 * Liest den Wert eines `datetime-local`-Felds: `YYYY-MM-DDTHH:MM`, optional
 * mit `:00` Sekunden. Prüft Zeichen für Zeichen (keine Regex) und ob es den
 * Kalendertag gibt. `null`, wenn nicht.
 *
 * @param {string} value
 * @returns {LocalDateTime | null}
 */
export function parseLocalDateTime(value) {
	if (typeof value !== 'string') return null;
	const text = value.trim();
	if (text.length !== 16 && text.length !== 19) return null;
	if (text[4] !== '-' || text[7] !== '-' || (text[10] !== 'T' && text[10] !== ' ')) return null;
	if (text[13] !== ':') return null;
	if (text.length === 19 && (text[16] !== ':' || digits(text, 17, 2) !== 0)) return null;
	const year = digits(text, 0, 4);
	const month = digits(text, 5, 2);
	const day = digits(text, 8, 2);
	const hour = digits(text, 11, 2);
	const minute = digits(text, 14, 2);
	if (year === null || month === null || day === null || hour === null || minute === null) {
		return null;
	}
	if (year < 2000 || month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59) return null;
	// Gibt es den Tag (kein 30. Februar)?
	const check = new Date(Date.UTC(year, month - 1, day));
	if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
	return { year, month, day, hour, minute };
}

const viennaFormat = new Intl.DateTimeFormat('en-GB', {
	timeZone: SCHEDULE_TIME_ZONE,
	year: 'numeric',
	month: 'numeric',
	day: 'numeric',
	hour: 'numeric',
	minute: 'numeric',
	hourCycle: 'h23'
});

/**
 * Wiener Ortszeit zu einem Zeitpunkt.
 *
 * @param {number} time ms seit 1970 (UTC)
 * @returns {LocalDateTime}
 */
export function viennaLocal(time) {
	/** @type {Record<string, number>} */
	const parts = {};
	for (const part of viennaFormat.formatToParts(new Date(time))) {
		if (part.type !== 'literal') parts[part.type] = Number(part.value);
	}
	return {
		year: parts.year,
		month: parts.month,
		day: parts.day,
		hour: parts.hour === 24 ? 0 : parts.hour,
		minute: parts.minute
	};
}

/**
 * @param {LocalDateTime} local
 * @returns {number} dieselbe Wanduhrzeit, als wäre sie UTC
 */
function wallClock(local) {
	return Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute);
}

/**
 * Wert für ein `datetime-local`-Feld (`2026-12-24T09:00`), Wiener Zeit.
 *
 * @param {number} time
 * @returns {string}
 */
export function toLocalInputValue(time) {
	const local = viennaLocal(time);
	const pad = (/** @type {number} */ value) => String(value).padStart(2, '0');
	return `${local.year}-${pad(local.month)}-${pad(local.day)}T${pad(local.hour)}:${pad(local.minute)}`;
}

/**
 * Alle UTC-Zeitpunkte, an denen in Wien diese Wanduhrzeit gilt: meist
 * einer, keiner in der Lücke bei der Umstellung auf Sommerzeit (Ende März,
 * 02:00 bis 02:59), zwei in der doppelten Stunde bei der Umstellung auf
 * Winterzeit (Ende Oktober, 02:00 bis 02:59).
 *
 * @param {LocalDateTime} local
 * @returns {number[]} aufsteigend
 */
export function viennaToUtcCandidates(local) {
	const wall = wallClock(local);
	// Die Abstände zu UTC rund um den Tag (vor und nach einer Umstellung).
	const offsets = new Set(
		[wall - DAY_MS, wall, wall + DAY_MS].map((time) => wallClock(viennaLocal(time)) - time)
	);
	/** @type {number[]} */
	const matches = [];
	for (const offset of offsets) {
		const time = wall - offset;
		if (wallClock(viennaLocal(time)) === wall && !matches.includes(time)) matches.push(time);
	}
	return matches.sort((a, b) => a - b);
}

/**
 * @typedef {{ ok: true, scheduledAt: string } | { ok: false, error: string }} ScheduleResult
 */

/**
 * Prüft einen Zeitpunkt aus dem Formular (Wiener Ortszeit) und rechnet ihn
 * in UTC um. Nicht vorhandene Uhrzeiten (Lücke bei der Sommerzeit) und
 * doppelte (Ende der Sommerzeit) werden abgelehnt, mit Grund: welche der
 * beiden gemeint ist, lässt sich nicht sagen.
 *
 * @param {string} value Wert des `datetime-local`-Felds
 * @param {number} now ms seit 1970
 * @returns {ScheduleResult}
 */
export function parseSchedule(value, now) {
	if (typeof value !== 'string' || value.trim() === '') {
		return { ok: false, error: 'Wähl bitte Datum und Uhrzeit für den Versand.' };
	}
	const local = parseLocalDateTime(value);
	if (!local) return { ok: false, error: 'Datum und Uhrzeit für den Versand sind ungültig.' };
	const candidates = viennaToUtcCandidates(local);
	const day = formatDate(new Date(Date.UTC(local.year, local.month - 1, local.day, 12)));
	if (candidates.length === 0) {
		return {
			ok: false,
			error: `Diese Uhrzeit gibt es am ${day} nicht, weil die Uhr auf Sommerzeit vorgestellt wird. Wähl bitte eine andere.`
		};
	}
	if (candidates.length > 1) {
		return {
			ok: false,
			error: `Diese Uhrzeit gibt es am ${day} zweimal, weil die Uhr auf Winterzeit zurückgestellt wird. Wähl bitte eine andere.`
		};
	}
	const time = candidates[0];
	if (time - now < SCHEDULE_MIN_LEAD_MS) {
		return {
			ok: false,
			error: `Der Zeitpunkt muss mindestens ${SCHEDULE_MIN_LEAD_MS / MINUTE_MS} Minuten in der Zukunft liegen.`
		};
	}
	if (time - now > SCHEDULE_MAX_LEAD_MS) {
		return {
			ok: false,
			error: `Planen geht höchstens ${SCHEDULE_MAX_LEAD_DAYS} Tage im Voraus.`
		};
	}
	return { ok: true, scheduledAt: new Date(time).toISOString() };
}

/**
 * Gespeicherter Zeitpunkt (ISO in UTC) oder `null`, wenn er fehlt oder
 * kaputt ist.
 *
 * @param {unknown} value
 * @returns {number | null}
 */
export function scheduleTime(value) {
	if (typeof value !== 'string' && !(value instanceof Date)) return null;
	const time = value instanceof Date ? value.getTime() : Date.parse(value);
	return Number.isFinite(time) ? time : null;
}

/**
 * `scheduled_at` für einen Batch, der jetzt an Lettermint geht: der
 * Zeitpunkt der Rundmail, solange er noch mindestens
 * `SCHEDULE_SEND_MARGIN_MS` entfernt ist, sonst `null` (sofort senden).
 *
 * @param {string | null | undefined} scheduledAt
 * @param {number} now
 * @returns {string | null}
 */
export function scheduleForSend(scheduledAt, now) {
	const time = scheduleTime(scheduledAt);
	if (time === null || time - now < SCHEDULE_SEND_MARGIN_MS) return null;
	return new Date(time).toISOString();
}

/**
 * Liegt der geplante Versand noch in der Zukunft? Dann sind Mails `SENT`
 * zwar bei Lettermint, aber noch nicht verschickt.
 *
 * @param {Date | string | null | undefined} scheduledAt
 * @param {number} [now]
 * @returns {boolean}
 */
export function isScheduledAhead(scheduledAt, now = Date.now()) {
	const time = scheduleTime(scheduledAt);
	return time !== null && time > now;
}

/**
 * `Geplant für 24. Dezember 2026, 09:00`.
 *
 * @param {Date | string} scheduledAt
 * @returns {string}
 */
export function describeSchedule(scheduledAt) {
	return `Geplant für ${formatDateTimeLong(scheduledAt)}`;
}

/**
 * Beschriftung des Knopfs: `Für 24. Dezember um 09:00 planen`.
 *
 * @param {Date | string} scheduledAt
 * @returns {string}
 */
export function scheduleButtonLabel(scheduledAt) {
	return `Für ${formatDayMonth(scheduledAt)} um ${formatTime(scheduledAt)} planen`;
}
