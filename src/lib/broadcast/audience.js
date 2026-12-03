/**
 * Empfängerauswahl für Rundmails (/rundmail). Reine Funktionen, die Seite
 * (live im Browser) und Tests teilen.
 *
 * Endgültige Auswahl = (Treffer des Filters − entfernte) ∪ hinzugefügte.
 * Der Server vertraut dieser Auswahl nur als Liste von User-IDs und liest
 * Adressen und Namen beim Versand selbst aus der Datenbank.
 */

/**
 * Gruppen nach Abo-Stand. Ein Test mit `trialEndsAt` in der Vergangenheit
 * zählt als abgelaufen, auch wenn der Status noch `TRIALING` ist (so sperrt
 * die App das Konto). Freigeschaltete Abos (`COMPED`) zählen nie als zahlend.
 */
export const AUDIENCE_GROUPS = /** @type {const} */ ([
	{ value: 'paying', label: 'Zahlend' },
	{ value: 'past_due', label: 'Zahlung offen' },
	{ value: 'comped', label: 'Freigeschaltet' },
	{ value: 'trial', label: 'Test läuft' },
	{ value: 'trial_expired', label: 'Test abgelaufen' },
	{ value: 'canceled', label: 'Gekündigt' },
	{ value: 'none', label: 'Kein Abo' }
]);

/** @typedef {(typeof AUDIENCE_GROUPS)[number]['value']} AudienceGroup */

/** @typedef {'any' | 'yes' | 'no'} OnboardingFilter */

/**
 * @typedef {Object} AudienceFilter
 * @property {AudienceGroup[]} groups
 * @property {boolean} marketingOnly nur mit Marketing-Einwilligung
 * @property {boolean} verifiedOnly nur mit bestätigter E-Mail
 * @property {OnboardingFilter} onboarding
 */

/**
 * Was die Seite pro Nutzer kennt. Mehr braucht der Filter nicht.
 *
 * @typedef {Object} AudienceUser
 * @property {string} id
 * @property {string} firstName
 * @property {string} lastName
 * @property {string} email
 * @property {string | null} companyName
 * @property {AudienceGroup} group
 * @property {boolean} marketing
 * @property {boolean} verified
 * @property {boolean} onboarded
 */

export const ONBOARDING_OPTIONS = /** @type {const} */ ([
	{ value: 'any', label: 'Egal' },
	{ value: 'yes', label: 'Abgeschlossen' },
	{ value: 'no', label: 'Offen' }
]);

/** Vorlagen für häufige Auswahlen. */
export const AUDIENCE_PRESETS = /** @type {const} */ ([
	{
		value: 'not_trial',
		label: 'Nicht mehr im Test',
		groups: ['paying', 'past_due', 'comped', 'trial_expired', 'canceled']
	},
	{ value: 'no_plan', label: 'Test vorbei, ohne Abo', groups: ['trial_expired', 'canceled'] },
	{ value: 'trial', label: 'Im Test', groups: ['trial'] },
	{ value: 'paying', label: 'Zahlend', groups: ['paying', 'past_due'] },
	{
		value: 'all',
		label: 'Alle',
		groups: ['paying', 'past_due', 'comped', 'trial', 'trial_expired', 'canceled', 'none']
	}
]);

/** @type {AudienceFilter} */
export const DEFAULT_FILTER = {
	groups: ['paying', 'past_due', 'comped', 'trial_expired', 'canceled'],
	marketingOnly: true,
	verifiedOnly: true,
	onboarding: 'any'
};

/**
 * Gruppe aus dem Abo-Status (`statusSql()`, also mit `COMPED`) und dem
 * Testende.
 *
 * @param {string | null | undefined} status
 * @param {Date | string | null | undefined} trialEndsAt
 * @param {Date} [now]
 * @returns {AudienceGroup}
 */
export function audienceGroup(status, trialEndsAt, now = new Date()) {
	switch (status) {
		case 'ACTIVE':
			return 'paying';
		case 'PAST_DUE':
			return 'past_due';
		case 'COMPED':
			return 'comped';
		case 'TRIAL_EXPIRED':
			return 'trial_expired';
		case 'CANCELED':
			return 'canceled';
		case 'TRIALING': {
			const end = trialEndsAt ? new Date(trialEndsAt) : null;
			return end && end.getTime() <= now.getTime() ? 'trial_expired' : 'trial';
		}
		default:
			return 'none';
	}
}

/**
 * @param {string} group
 * @returns {string}
 */
export function groupLabel(group) {
	return AUDIENCE_GROUPS.find((entry) => entry.value === group)?.label ?? group;
}

/**
 * @param {AudienceUser} user
 * @param {AudienceFilter} filter
 * @returns {boolean}
 */
export function matchesFilter(user, filter) {
	if (!filter.groups.includes(user.group)) return false;
	if (filter.marketingOnly && !user.marketing) return false;
	if (filter.verifiedOnly && !user.verified) return false;
	if (filter.onboarding === 'yes' && !user.onboarded) return false;
	if (filter.onboarding === 'no' && user.onboarded) return false;
	return true;
}

/**
 * @template {AudienceUser} T
 * @typedef {Object} Selection
 * @property {T[]} recipients endgültige Auswahl, Reihenfolge wie `users`
 * @property {number} matched Treffer des Filters
 * @property {number} removed davon entfernt
 * @property {number} added zusätzlich hinzugefügt (nicht im Filter)
 */

/**
 * @template {AudienceUser} T
 * @param {T[]} users
 * @param {AudienceFilter} filter
 * @param {Set<string>} removed IDs, die trotz Filter nicht bekommen
 * @param {Set<string>} added IDs, die zusätzlich bekommen
 * @returns {Selection<T>}
 */
export function selectRecipients(users, filter, removed, added) {
	/** @type {T[]} */
	const recipients = [];
	const seen = new Set();
	let matched = 0;
	let removedCount = 0;
	let addedCount = 0;
	for (const user of users) {
		if (seen.has(user.id)) continue;
		seen.add(user.id);
		if (matchesFilter(user, filter)) {
			matched += 1;
			if (removed.has(user.id)) removedCount += 1;
			else recipients.push(user);
		} else if (added.has(user.id)) {
			addedCount += 1;
			recipients.push(user);
		}
	}
	return { recipients, matched, removed: removedCount, added: addedCount };
}

/**
 * Ist dieser Nutzer in der Auswahl? Für die Häkchen in der Liste.
 *
 * @param {AudienceUser} user
 * @param {AudienceFilter} filter
 * @param {Set<string>} removed
 * @param {Set<string>} added
 * @returns {boolean}
 */
export function isSelected(user, filter, removed, added) {
	return matchesFilter(user, filter) ? !removed.has(user.id) : added.has(user.id);
}

/**
 * Häkchen in der Liste setzen oder entfernen. Wer entfernt wird, bleibt auch
 * bei einem anderen Filter draußen; wer hinzugefügt wird, bleibt drin. Dafür
 * räumt jede Änderung die jeweils andere Menge auf (sonst käme ein entfernter,
 * vorher einzeln hinzugefügter Nutzer beim Zurückschalten des Filters wieder).
 *
 * @param {AudienceUser} user
 * @param {AudienceFilter} filter
 * @param {Set<string>} removed
 * @param {Set<string>} added
 */
export function toggleUser(user, filter, removed, added) {
	if (isSelected(user, filter, removed, added)) {
		added.delete(user.id);
		removed.add(user.id);
	} else {
		removed.delete(user.id);
		added.add(user.id);
	}
}

/**
 * Entfernt IDs, die es in `users` nicht mehr gibt (Konto inzwischen gelöscht).
 *
 * @param {Set<string>} ids
 * @param {AudienceUser[]} users
 */
export function pruneIds(ids, users) {
	if (ids.size === 0) return;
	const known = new Set(users.map((user) => user.id));
	for (const id of [...ids]) {
		if (!known.has(id)) ids.delete(id);
	}
}

/**
 * Filter aus dem Formular, streng geprüft: nur bekannte Gruppen, Schalter
 * nur als `1` oder `0`. `null`, wenn etwas nicht passt.
 *
 * @param {{ groups: string, marketingOnly: string, verifiedOnly: string, onboarding: string }} raw
 * @returns {AudienceFilter | null}
 */
export function parseFilter(raw) {
	const values = raw.groups ? raw.groups.split(',') : [];
	/** @type {AudienceGroup[]} */
	const groups = [];
	for (const value of values) {
		const group = AUDIENCE_GROUPS.find((entry) => entry.value === value)?.value;
		if (!group) return null;
		if (!groups.includes(group)) groups.push(group);
	}
	const flag = (/** @type {string} */ value) =>
		value === '1' ? true : value === '0' ? false : null;
	const marketingOnly = flag(raw.marketingOnly);
	const verifiedOnly = flag(raw.verifiedOnly);
	const onboarding = ONBOARDING_OPTIONS.find((entry) => entry.value === raw.onboarding)?.value;
	if (marketingOnly === null || verifiedOnly === null || !onboarding) return null;
	return { groups, marketingOnly, verifiedOnly, onboarding };
}

/**
 * Empfänger, die laut Datenbank nicht mehr zu den Bedingungen des Filters
 * passen (Einwilligung zurückgezogen, E-Mail nicht mehr bestätigt). Einzeln
 * hinzugefügte zählen nicht: die hat der Admin bewusst gewählt.
 *
 * @param {{ id: string, marketing: boolean, verified: boolean }[]} recipients
 * @param {Pick<AudienceFilter, 'marketingOnly' | 'verifiedOnly'>} filter
 * @param {Set<string>} added
 * @returns {{ marketing: number, verified: number, total: number, ids: string[] }}
 */
export function conditionViolations(recipients, filter, added) {
	let marketing = 0;
	let verified = 0;
	let total = 0;
	/** @type {string[]} */
	const ids = [];
	for (const recipient of recipients) {
		if (added.has(recipient.id)) continue;
		const noMarketing = filter.marketingOnly && !recipient.marketing;
		const notVerified = filter.verifiedOnly && !recipient.verified;
		if (noMarketing) marketing += 1;
		if (notVerified) verified += 1;
		if (noMarketing || notVerified) {
			total += 1;
			ids.push(recipient.id);
		}
	}
	return { marketing, verified, total, ids };
}

/**
 * Lesbare Beschreibung der Auswahl für das Protokoll (`metadata.audience`).
 *
 * @param {AudienceFilter} filter
 * @param {{ removed: number, added: number }} [changes]
 * @returns {string}
 */
export function describeFilter(filter, changes = { removed: 0, added: 0 }) {
	const groups = AUDIENCE_GROUPS.filter((group) =>
		/** @type {readonly string[]} */ (filter.groups).includes(group.value)
	).map((group) => group.label);
	const parts = [groups.length > 0 ? groups.join(', ') : 'keine Gruppe'];
	if (filter.marketingOnly) parts.push('nur mit Marketing-Einwilligung');
	if (filter.verifiedOnly) parts.push('nur bestätigte E-Mail');
	if (filter.onboarding === 'yes') parts.push('Onboarding abgeschlossen');
	if (filter.onboarding === 'no') parts.push('Onboarding offen');
	if (changes.removed > 0) parts.push(`${changes.removed} entfernt`);
	if (changes.added > 0) parts.push(`${changes.added} einzeln hinzugefügt`);
	return parts.join('; ');
}

/**
 * Suche in Name, E-Mail, Unternehmen und ID.
 *
 * @param {AudienceUser} user
 * @param {string} term bereits klein geschrieben und getrimmt
 * @returns {boolean}
 */
export function matchesSearch(user, term) {
	if (!term) return true;
	return (
		`${user.firstName} ${user.lastName}`.toLowerCase().includes(term) ||
		user.email.toLowerCase().includes(term) ||
		(user.companyName ?? '').toLowerCase().includes(term) ||
		user.id.toLowerCase() === term
	);
}
