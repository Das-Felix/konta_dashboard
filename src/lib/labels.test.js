import { describe, expect, it } from 'vitest';
import { auditActor, membershipSummary, permissionSummary } from './labels.js';

describe('membershipSummary', () => {
	it('nennt die Anzahl fremder Unternehmen', () => {
		expect(membershipSummary(2)).toBe('Mitglied in 2 Unternehmen');
		expect(membershipSummary(0)).toBe('');
	});
});

describe('permissionSummary', () => {
	it('übersetzt Berechtigungen und lässt unbekannte stehen', () => {
		expect(permissionSummary(['bookkeeping.write', 'neu.write'])).toBe('Buchhaltung, neu.write');
	});

	it('ohne Berechtigung darf ein Mitglied nur ansehen', () => {
		expect(permissionSummary([])).toBe('Nur ansehen');
		expect(permissionSummary(null)).toBe('Nur ansehen');
	});
});

describe('auditActor', () => {
	it('nimmt den Namen beim Schreiben vor dem heutigen', () => {
		expect(auditActor({ actorType: 'USER', actorName: 'Eva Alt', name: 'Eva Neu' })).toEqual({
			name: 'Eva Alt',
			via: null
		});
		expect(auditActor({ actorType: 'USER', name: 'Eva Neu' }).name).toBe('Eva Neu');
	});

	it('kennzeichnet Änderungen über Konta MCP', () => {
		expect(auditActor({ actorType: 'AGENT', actorName: 'Eva Neu' })).toEqual({
			name: 'Eva Neu',
			via: 'über Konta MCP'
		});
	});

	it('fällt ohne Namen auf den Auslöser zurück', () => {
		expect(auditActor({ actorType: 'SYSTEM', name: ' ' }).name).toBe('System');
		expect(auditActor({ actorType: 'USER' }).name).toBe('Unbekannt');
	});
});
