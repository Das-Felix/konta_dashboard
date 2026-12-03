import { describe, expect, it } from 'vitest';
import {
	AUDIENCE_PRESETS,
	DEFAULT_FILTER,
	audienceGroup,
	conditionViolations,
	describeFilter,
	isSelected,
	matchesFilter,
	matchesSearch,
	parseFilter,
	pruneIds,
	selectRecipients,
	toggleUser
} from './audience.js';

const NOW = new Date('2026-12-02T12:00:00Z');

/**
 * @param {Partial<import('./audience.js').AudienceUser>} overrides
 * @returns {import('./audience.js').AudienceUser}
 */
function user(overrides) {
	return {
		id: 'u1',
		firstName: 'Anna',
		lastName: 'Berger',
		email: 'anna@example.at',
		companyName: 'Berger Design',
		group: 'trial_expired',
		marketing: true,
		verified: true,
		onboarded: true,
		...overrides
	};
}

describe('rundmail: empfänger', () => {
	it('ordnet Abo-Status und Testende den Gruppen zu', () => {
		expect(audienceGroup('ACTIVE', null, NOW)).toBe('paying');
		expect(audienceGroup('PAST_DUE', null, NOW)).toBe('past_due');
		expect(audienceGroup('COMPED', null, NOW)).toBe('comped');
		expect(audienceGroup('CANCELED', null, NOW)).toBe('canceled');
		expect(audienceGroup('TRIAL_EXPIRED', null, NOW)).toBe('trial_expired');
		expect(audienceGroup('TRIALING', new Date('2026-12-10T00:00:00Z'), NOW)).toBe('trial');
		// Status steht noch auf Test, das Testende ist aber vorbei.
		expect(audienceGroup('TRIALING', new Date('2026-11-01T00:00:00Z'), NOW)).toBe('trial_expired');
		expect(audienceGroup('TRIALING', '2026-11-01T00:00:00.000Z', NOW)).toBe('trial_expired');
		expect(audienceGroup('TRIALING', null, NOW)).toBe('trial');
		expect(audienceGroup(null, null, NOW)).toBe('none');
	});

	it('filtert nach Gruppe, Einwilligung, Bestätigung und Onboarding', () => {
		const filter = { ...DEFAULT_FILTER, groups: /** @type {const} */ (['trial_expired']) };
		const mutable = { ...filter, groups: [...filter.groups] };
		expect(matchesFilter(user({}), mutable)).toBe(true);
		expect(matchesFilter(user({ group: 'trial' }), mutable)).toBe(false);
		expect(matchesFilter(user({ marketing: false }), mutable)).toBe(false);
		expect(matchesFilter(user({ marketing: false }), { ...mutable, marketingOnly: false })).toBe(
			true
		);
		expect(matchesFilter(user({ verified: false }), mutable)).toBe(false);
		expect(matchesFilter(user({ onboarded: false }), { ...mutable, onboarding: 'yes' })).toBe(
			false
		);
		expect(matchesFilter(user({ onboarded: false }), { ...mutable, onboarding: 'no' })).toBe(true);
		expect(matchesFilter(user({ onboarded: true }), { ...mutable, onboarding: 'no' })).toBe(false);
	});

	it('Standard: Einwilligung und bestätigte E-Mail an, niemand im laufenden Test', () => {
		expect(DEFAULT_FILTER.marketingOnly).toBe(true);
		expect(DEFAULT_FILTER.verifiedOnly).toBe(true);
		expect(DEFAULT_FILTER.groups).not.toContain('trial');
		const notTrial = AUDIENCE_PRESETS.find((preset) => preset.value === 'not_trial');
		expect(notTrial?.groups).not.toContain('trial');
		expect(notTrial?.groups).toContain('trial_expired');
	});

	it('Auswahl = Filter minus entfernte plus hinzugefügte, ohne Duplikate', () => {
		const users = [
			user({ id: 'a' }),
			user({ id: 'b' }),
			user({ id: 'c', group: 'trial' }),
			user({ id: 'd', marketing: false }),
			user({ id: 'a' })
		];
		const filter = { ...DEFAULT_FILTER, groups: [...DEFAULT_FILTER.groups] };
		const result = selectRecipients(users, filter, new Set(['b']), new Set(['c', 'a']));
		expect(result.recipients.map((entry) => entry.id)).toEqual(['a', 'c']);
		expect(result.matched).toBe(2);
		expect(result.removed).toBe(1);
		expect(result.added).toBe(1);

		expect(isSelected(users[1], filter, new Set(['b']), new Set())).toBe(false);
		expect(isSelected(users[2], filter, new Set(), new Set(['c']))).toBe(true);
		expect(isSelected(users[3], filter, new Set(), new Set())).toBe(false);
	});

	it('nur Einzelne: ohne Gruppe zählen nur die hinzugefügten', () => {
		const users = [user({ id: 'a' }), user({ id: 'b' })];
		const filter = { ...DEFAULT_FILTER, groups: [] };
		const result = selectRecipients(users, filter, new Set(), new Set(['b']));
		expect(result.recipients.map((entry) => entry.id)).toEqual(['b']);
	});

	it('beschreibt die Auswahl lesbar', () => {
		expect(
			describeFilter(
				{
					groups: ['canceled', 'trial_expired'],
					marketingOnly: true,
					verifiedOnly: false,
					onboarding: 'yes'
				},
				{ removed: 2, added: 1 }
			)
		).toBe(
			'Test abgelaufen, Gekündigt; nur mit Marketing-Einwilligung; Onboarding abgeschlossen; 2 entfernt; 1 einzeln hinzugefügt'
		);
		expect(
			describeFilter({ ...DEFAULT_FILTER, groups: [], marketingOnly: false, verifiedOnly: false })
		).toBe('keine Gruppe');
	});

	it('sucht in Name, E-Mail, Unternehmen und ID', () => {
		const entry = user({ id: 'cm123' });
		expect(matchesSearch(entry, 'anna b')).toBe(true);
		expect(matchesSearch(entry, 'example.at')).toBe(true);
		expect(matchesSearch(entry, 'design')).toBe(true);
		expect(matchesSearch(entry, 'cm123')).toBe(true);
		expect(matchesSearch(entry, 'cm12')).toBe(false);
		expect(matchesSearch(entry, '')).toBe(true);
	});

	it('Entfernt bleibt draußen, hinzugefügt bleibt drin, auch beim Filterwechsel', () => {
		const entry = user({ id: 'x', group: 'trial' });
		const other = { ...DEFAULT_FILTER, groups: /** @type {any[]} */ (['paying']) };
		const trial = { ...DEFAULT_FILTER, groups: /** @type {any[]} */ (['trial']) };
		const removed = new Set();
		const added = new Set();

		// Über die Suche hinzugefügt, dann bei passendem Filter entfernt.
		toggleUser(entry, other, removed, added);
		expect(isSelected(entry, other, removed, added)).toBe(true);
		toggleUser(entry, trial, removed, added);
		expect(isSelected(entry, trial, removed, added)).toBe(false);
		expect(isSelected(entry, other, removed, added)).toBe(false);

		// Im Filter entfernt, bei anderem Filter wieder hinzugefügt.
		removed.clear();
		added.clear();
		toggleUser(entry, trial, removed, added);
		expect(isSelected(entry, trial, removed, added)).toBe(false);
		toggleUser(entry, other, removed, added);
		expect(isSelected(entry, other, removed, added)).toBe(true);
		expect(isSelected(entry, trial, removed, added)).toBe(true);
	});

	it('räumt IDs gelöschter Konten weg', () => {
		const ids = new Set(['a', 'gone']);
		pruneIds(ids, [user({ id: 'a' })]);
		expect([...ids]).toEqual(['a']);
	});

	it('liest den Filter aus dem Formular streng', () => {
		expect(
			parseFilter({
				groups: 'trial_expired,canceled,canceled',
				marketingOnly: '1',
				verifiedOnly: '0',
				onboarding: 'yes'
			})
		).toEqual({
			groups: ['trial_expired', 'canceled'],
			marketingOnly: true,
			verifiedOnly: false,
			onboarding: 'yes'
		});
		expect(
			parseFilter({ groups: '', marketingOnly: '1', verifiedOnly: '1', onboarding: 'any' })?.groups
		).toEqual([]);
		const ok = { groups: 'paying', marketingOnly: '1', verifiedOnly: '1', onboarding: 'any' };
		expect(parseFilter({ ...ok, groups: 'paying,vip' })).toBeNull();
		expect(parseFilter({ ...ok, marketingOnly: 'true' })).toBeNull();
		expect(parseFilter({ ...ok, verifiedOnly: '' })).toBeNull();
		expect(parseFilter({ ...ok, onboarding: 'maybe' })).toBeNull();
	});

	it('findet Empfänger, die nicht mehr zu Einwilligung oder Bestätigung passen', () => {
		const list = [
			{ id: 'a', marketing: true, verified: true },
			{ id: 'b', marketing: false, verified: true },
			{ id: 'c', marketing: false, verified: false },
			{ id: 'd', marketing: false, verified: false }
		];
		expect(
			conditionViolations(list, { marketingOnly: true, verifiedOnly: true }, new Set(['d']))
		).toEqual({ marketing: 2, verified: 1, total: 2, ids: ['b', 'c'] });
		expect(
			conditionViolations(list, { marketingOnly: false, verifiedOnly: true }, new Set())
		).toEqual({ marketing: 0, verified: 2, total: 2, ids: ['c', 'd'] });
		expect(
			conditionViolations(list, { marketingOnly: false, verifiedOnly: false }, new Set())
		).toEqual({ marketing: 0, verified: 0, total: 0, ids: [] });
	});
});
