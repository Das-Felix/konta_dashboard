import { describe, expect, it } from 'vitest';
import {
	ManageError,
	isComped,
	isPayingViaStripe,
	normalizeFlags,
	revokedStatus,
	subscriptionVersion
} from './operations.js';

const ALLOWED = ['BANKING', 'EXTRACTION_SETTINGS', 'ACCOUNT_ARCHIVE'];

describe('verwaltung', () => {
	it('sortiert Flags in Enum-Reihenfolge und entfernt Duplikate', () => {
		expect(normalizeFlags(['ACCOUNT_ARCHIVE', 'BANKING', 'BANKING'], ALLOWED)).toEqual([
			'BANKING',
			'ACCOUNT_ARCHIVE'
		]);
		expect(normalizeFlags([], ALLOWED)).toEqual([]);
	});

	it('lehnt unbekannte Flags ab', () => {
		expect(() => normalizeFlags(['BANKING', 'ADMIN'], ALLOWED)).toThrow(ManageError);
		expect(() => normalizeFlags(['banking'], ALLOWED)).toThrow(ManageError);
	});

	it('unterscheidet Freischaltung und Stripe-Abo', () => {
		const comped = { status: 'ACTIVE', lastSyncSource: 'admin' };
		expect(isComped(comped)).toBe(true);
		expect(isPayingViaStripe(comped)).toBe(false);

		for (const lastSyncSource of ['webhook', 'redirect', 'app', null]) {
			expect(isComped({ status: 'ACTIVE', lastSyncSource })).toBe(false);
			expect(isPayingViaStripe({ status: 'ACTIVE', lastSyncSource })).toBe(true);
		}
		expect(isPayingViaStripe({ status: 'PAST_DUE', lastSyncSource: 'webhook' })).toBe(true);
		// Nach dem Beenden bleibt die Quelle stehen, freigeschaltet ist das Konto nicht mehr.
		expect(isComped({ status: 'TRIALING', lastSyncSource: 'admin' })).toBe(false);
		expect(isPayingViaStripe({ status: 'TRIALING', lastSyncSource: null })).toBe(false);
		expect(isPayingViaStripe({ status: 'CANCELED', lastSyncSource: 'webhook' })).toBe(false);
	});

	it('fällt beim Beenden auf Test oder gekündigt zurück', () => {
		expect(revokedStatus({ stripeSubscriptionId: null })).toBe('TRIALING');
		expect(revokedStatus({ stripeSubscriptionId: 'sub_123' })).toBe('CANCELED');
	});

	it('ändert die Versionsmarke bei Status, Tarif und Quelle', () => {
		const base = { status: 'TRIALING', plan: 'KOMPLETT', lastSyncSource: null };
		const version = subscriptionVersion(base);
		expect(subscriptionVersion({ ...base })).toBe(version);
		expect(subscriptionVersion({ ...base, status: 'ACTIVE' })).not.toBe(version);
		expect(subscriptionVersion({ ...base, plan: 'START' })).not.toBe(version);
		expect(subscriptionVersion({ ...base, lastSyncSource: 'admin' })).not.toBe(version);
	});
});
