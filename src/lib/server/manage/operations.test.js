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
		const stripe = { stripeSubscriptionId: 'sub_123' };
		const none = { stripeSubscriptionId: null };

		// Freigeschaltet unter /verwaltung, mit oder ohne altes Stripe-Abo.
		for (const sub of [stripe, none]) {
			const comped = { status: 'ACTIVE', lastSyncSource: 'admin', ...sub };
			expect(isComped(comped)).toBe(true);
			expect(isPayingViaStripe(comped)).toBe(false);
		}

		for (const lastSyncSource of ['webhook', 'redirect', 'app', null]) {
			expect(isComped({ status: 'ACTIVE', lastSyncSource, ...stripe })).toBe(false);
			expect(isPayingViaStripe({ status: 'ACTIVE', lastSyncSource, ...stripe })).toBe(true);
		}
		expect(isPayingViaStripe({ status: 'PAST_DUE', lastSyncSource: 'webhook', ...stripe })).toBe(
			true
		);

		// Direkt in der Datenbank auf aktiv gesetzt: kein Stripe-Abo, also freigeschaltet.
		const manual = { status: 'ACTIVE', lastSyncSource: null, ...none };
		expect(isComped(manual)).toBe(true);
		expect(isPayingViaStripe(manual)).toBe(false);

		// Nach dem Beenden bleibt die Quelle stehen, freigeschaltet ist das Konto nicht mehr.
		expect(isComped({ status: 'TRIALING', lastSyncSource: 'admin', ...none })).toBe(false);
		expect(isPayingViaStripe({ status: 'TRIALING', lastSyncSource: null, ...none })).toBe(false);
		expect(isPayingViaStripe({ status: 'CANCELED', lastSyncSource: 'webhook', ...stripe })).toBe(
			false
		);
	});

	it('fällt beim Beenden auf Test oder gekündigt zurück', () => {
		expect(revokedStatus({ stripeSubscriptionId: null })).toBe('TRIALING');
		expect(revokedStatus({ stripeSubscriptionId: 'sub_123' })).toBe('CANCELED');
	});

	it('ändert die Versionsmarke bei Status, Tarif, Quelle und Stripe-Abo', () => {
		const base = {
			status: 'TRIALING',
			plan: 'KOMPLETT',
			lastSyncSource: null,
			stripeSubscriptionId: null
		};
		const version = subscriptionVersion(base);
		expect(subscriptionVersion({ ...base })).toBe(version);
		expect(subscriptionVersion({ ...base, status: 'ACTIVE' })).not.toBe(version);
		expect(subscriptionVersion({ ...base, plan: 'START' })).not.toBe(version);
		expect(subscriptionVersion({ ...base, lastSyncSource: 'admin' })).not.toBe(version);
		expect(subscriptionVersion({ ...base, stripeSubscriptionId: 'sub_123' })).not.toBe(version);
	});
});
