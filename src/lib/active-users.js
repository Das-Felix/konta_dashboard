/**
 * Aktive Nutzer pro Tag (DAU), in 7 Tagen (WAU) und in 30 Tagen (MAU).
 * Reine Rechenlogik, die Daten kommen aus `server/queries/active-users.js`.
 */

export const WEEK = 7;
export const MONTH = 30;

/**
 * @typedef {Object} ActivePoint
 * @property {string} day `YYYY-MM-DD` (Wiener Kalendertag)
 * @property {number} dau an diesem Tag aktiv
 * @property {number} wau in den 7 Tagen bis einschließlich diesem Tag aktiv
 * @property {number} mau in den 30 Tagen bis einschließlich diesem Tag aktiv
 */

/**
 * @typedef {Object} ActiveUserStats
 * @property {ActivePoint[]} points ein Eintrag pro Tag des Zeitraums
 * @property {number} dau heute
 * @property {number} dauYesterday
 * @property {number} dauAverage Schnitt der letzten 30 Tage
 * @property {number} wau
 * @property {number} wauPrevious die 7 Tage davor
 * @property {number} mau
 * @property {number} mauPrevious die 30 Tage davor
 * @property {number | null} stickiness `dauAverage / mau`, `null` ohne Aktive
 */

/**
 * So viele Tage braucht es, damit jeder Tag des Zeitraums ein volles
 * 30-Tage-Fenster hat und sich die MAU mit den 30 Tagen davor vergleichen
 * lassen.
 *
 * @param {number} range
 * @returns {number}
 */
export function activityDays(range) {
	return Math.max(range + MONTH - 1, 2 * MONTH);
}

/**
 * Jede Person zählt pro Fenster einmal, egal an wie vielen Tagen und aus
 * welcher Quelle sie darin vorkommt.
 *
 * @param {{
 *   days: string[],
 *   activity: Iterable<{ day: string, userId: string }>,
 *   range: number
 * }} input `days` lückenlos und aufsteigend, der letzte Tag ist heute
 *   (Länge: `activityDays(range)`)
 * @returns {ActiveUserStats}
 */
export function activeUserStats({ days, activity, range }) {
	/** @type {Map<string, Set<string>>} */
	const byDay = new Map(days.map((day) => [day, new Set()]));
	for (const { day, userId } of activity) byDay.get(day)?.add(userId);
	const sets = days.map((day) => /** @type {Set<string>} */ (byDay.get(day)));
	const last = days.length - 1;

	/**
	 * Verschiedene Personen in den `length` Tagen bis einschließlich `end`.
	 *
	 * @param {number} end
	 * @param {number} length
	 */
	const distinct = (end, length) => {
		/** @type {Set<string>} */
		const users = new Set();
		for (let index = Math.max(0, end - length + 1); index <= end; index++) {
			for (const userId of sets[index]) users.add(userId);
		}
		return users.size;
	};

	const month = sets.slice(-MONTH);
	const dauAverage = month.length
		? month.reduce((sum, users) => sum + users.size, 0) / month.length
		: 0;
	const mau = distinct(last, MONTH);
	const first = Math.max(0, days.length - range);

	return {
		points: days.slice(first).map((day, offset) => ({
			day,
			dau: sets[first + offset].size,
			wau: distinct(first + offset, WEEK),
			mau: distinct(first + offset, MONTH)
		})),
		dau: distinct(last, 1),
		dauYesterday: distinct(last - 1, 1),
		dauAverage,
		wau: distinct(last, WEEK),
		wauPrevious: distinct(last - WEEK, WEEK),
		mau,
		mauPrevious: distinct(last - MONTH, MONTH),
		stickiness: mau ? dauAverage / mau : null
	};
}
