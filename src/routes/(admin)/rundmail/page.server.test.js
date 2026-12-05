import { beforeEach, describe, expect, it, vi } from 'vitest';

// Die Aktion „send“ ohne Datenbank und ohne Lettermint: Abfragen, 2FA und
// Versand sind ersetzt, geprüft wird die Reihenfolge der Prüfungen.

const queries = vi.hoisted(() => ({
	getRecipientsByIds: vi.fn(),
	getBroadcastProgress: vi.fn(),
	findRecentSameContent: vi.fn(),
	countUnclearBroadcastMails: vi.fn(),
	listAudience: vi.fn(),
	listBroadcasts: vi.fn()
}));
const verifyStepUp = vi.hoisted(() => vi.fn());
const sendBroadcast = vi.hoisted(() => vi.fn());

vi.mock('#lib/server/queries/broadcast.js', () => queries);
vi.mock('#lib/server/manage/access.js', () => ({ verifyStepUp }));
vi.mock('#lib/server/manage/operations.js', () => ({
	CONTENT_CHANGED: 'Inhalt geändert.',
	ManageError: class ManageError extends Error {},
	sendBroadcast
}));
vi.mock('#lib/server/broadcast.js', async (importOriginal) => {
	const actual = /** @type {Record<string, unknown>} */ (await importOriginal());
	return {
		...actual,
		getBroadcastAccess: async () => ({
			status: 'ready',
			manager: { id: 'admin1', email: 'admin@konta.at' }
		}),
		getBroadcastConfig: () => ({ token: 't', from: 'Konta <hallo@konta.at>', replyTo: null }),
		getLettermintClient: () => ({ sendBatch: vi.fn() })
	};
});

const { actions } = await import('./+page.server.js');

const BROADCAST_ID = '7d1f0c8e-3b7a-4c55-9a40-2f0b6a1e9c11';

/**
 * @param {Record<string, string>} [extra]
 */
function request(extra = {}) {
	const form = new FormData();
	const fields = {
		broadcastId: BROADCAST_ID,
		subject: 'Neu bei Konta',
		mode: 'text',
		body: 'Hallo {{firstName}}',
		ids: 'u1,u2',
		expectedCount: '2',
		filterGroups: 'trial',
		marketingOnly: '1',
		verifiedOnly: '1',
		onboarding: 'any',
		addedIds: '',
		removedCount: '0',
		code: '123456',
		...extra
	};
	for (const [key, value] of Object.entries(fields)) form.set(key, value);
	return new Request('http://localhost/rundmail?/send', { method: 'POST', body: form });
}

/**
 * @param {Record<string, string>} [extra]
 * @returns {Promise<any>}
 */
function send(extra) {
	const event = /** @type {any} */ ({ locals: { admin: {} }, request: request(extra) });
	return /** @type {Promise<any>} */ (actions.send(event));
}

beforeEach(() => {
	vi.clearAllMocks();
	queries.getRecipientsByIds.mockResolvedValue([
		{ id: 'u1', email: 'a@x.at', marketing: true, verified: true },
		{ id: 'u2', email: 'b@x.at', marketing: true, verified: true }
	]);
	queries.getBroadcastProgress.mockResolvedValue({ hashes: [], rows: [] });
	queries.findRecentSameContent.mockResolvedValue([]);
	verifyStepUp.mockReturnValue('ok');
	sendBroadcast.mockResolvedValue({ sent: 2 });
});

describe('rundmail: aktion senden', () => {
	it('warnt vor demselben Inhalt unter neuer ID, bevor ein Code verbraucht wird', async () => {
		queries.findRecentSameContent.mockResolvedValue([
			{ broadcastId: 'other', createdAt: new Date('2026-12-01T09:00:00Z'), total: 120 }
		]);
		const result = await send();
		expect(result.status).toBe(409);
		expect(result.data.duplicate).toMatchObject({ recipients: 120, broadcasts: 1 });
		expect(result.data.error).toContain('an 120 Empfänger');
		expect(queries.findRecentSameContent).toHaveBeenCalledWith(
			expect.stringMatching(/^[0-9a-f]{64}$/),
			BROADCAST_ID
		);
		expect(verifyStepUp).not.toHaveBeenCalled();
		expect(sendBroadcast).not.toHaveBeenCalled();
	});

	it('sendet denselben Inhalt nach ausdrücklicher Bestätigung', async () => {
		queries.findRecentSameContent.mockResolvedValue([
			{ broadcastId: 'other', createdAt: new Date(), total: 120 }
		]);
		const result = await send({ confirmDuplicate: '1' });
		expect(result).toMatchObject({ action: 'send', broadcastId: BROADCAST_ID });
		expect(queries.findRecentSameContent).not.toHaveBeenCalled();
		expect(sendBroadcast).toHaveBeenCalledTimes(1);
	});

	it('fragt beim erneuten Versuch derselben Rundmail nicht nach', async () => {
		const { broadcastContentHash, broadcastDedupeKey } = await import('#lib/server/broadcast.js');
		queries.getBroadcastProgress.mockResolvedValue({
			hashes: [
				broadcastContentHash({
					subject: 'Neu bei Konta',
					mode: 'text',
					body: 'Hallo {{firstName}}'
				})
			],
			rows: [
				{ dedupeKey: broadcastDedupeKey(BROADCAST_ID, 'u1'), status: 'SENT', attempts: 1 },
				{ dedupeKey: broadcastDedupeKey(BROADCAST_ID, 'u2'), status: 'FAILED', attempts: 1 }
			]
		});
		const result = await send();
		expect(queries.findRecentSameContent).not.toHaveBeenCalled();
		expect(result).toMatchObject({ action: 'send' });
		expect(sendBroadcast).toHaveBeenCalledTimes(1);
	});

	it('nichts zu senden meldet auch, was noch offen ist', async () => {
		const { broadcastContentHash, broadcastDedupeKey } = await import('#lib/server/broadcast.js');
		queries.getBroadcastProgress.mockResolvedValue({
			hashes: [
				broadcastContentHash({
					subject: 'Neu bei Konta',
					mode: 'text',
					body: 'Hallo {{firstName}}'
				})
			],
			rows: [
				{ dedupeKey: broadcastDedupeKey(BROADCAST_ID, 'u1'), status: 'SENT', attempts: 1 },
				{ dedupeKey: broadcastDedupeKey(BROADCAST_ID, 'u2'), status: 'PENDING', attempts: 1 }
			]
		});
		const result = await send();
		expect(result.status).toBe(409);
		expect(result.data).toMatchObject({ nothingToSend: true, inProgress: 1 });
		expect(verifyStepUp).not.toHaveBeenCalled();
	});

	it('überspringt beim erneuten Versuch, wer die Einwilligung zurückgezogen hat', async () => {
		const { broadcastContentHash, broadcastDedupeKey } = await import('#lib/server/broadcast.js');
		queries.getRecipientsByIds.mockResolvedValue([
			{ id: 'u1', email: 'a@x.at', marketing: false, verified: true },
			{ id: 'u2', email: 'b@x.at', marketing: true, verified: true }
		]);
		queries.getBroadcastProgress.mockResolvedValue({
			hashes: [
				broadcastContentHash({
					subject: 'Neu bei Konta',
					mode: 'text',
					body: 'Hallo {{firstName}}'
				})
			],
			rows: [
				{ dedupeKey: broadcastDedupeKey(BROADCAST_ID, 'u1'), status: 'FAILED', attempts: 1 },
				{ dedupeKey: broadcastDedupeKey(BROADCAST_ID, 'u2'), status: 'FAILED', attempts: 1 }
			]
		});
		const result = await send();
		expect(result).toMatchObject({ action: 'send' });
		expect(sendBroadcast).toHaveBeenCalledTimes(1);
		// Ausgeschlossen wird verbindlich unter der Sperre in sendBroadcast.
		expect(sendBroadcast.mock.calls[0][0].excludeFromClaim).toEqual(['u1']);
	});

	it('erneuter Versuch nur mit Übersprungenen: nichts zu senden, mit Grund', async () => {
		const { broadcastContentHash, broadcastDedupeKey } = await import('#lib/server/broadcast.js');
		queries.getRecipientsByIds.mockResolvedValue([
			{ id: 'u1', email: 'a@x.at', marketing: false, verified: true },
			{ id: 'u2', email: 'b@x.at', marketing: true, verified: true }
		]);
		queries.getBroadcastProgress.mockResolvedValue({
			hashes: [
				broadcastContentHash({
					subject: 'Neu bei Konta',
					mode: 'text',
					body: 'Hallo {{firstName}}'
				})
			],
			rows: [
				{ dedupeKey: broadcastDedupeKey(BROADCAST_ID, 'u1'), status: 'FAILED', attempts: 1 },
				{ dedupeKey: broadcastDedupeKey(BROADCAST_ID, 'u2'), status: 'SENT', attempts: 1 }
			]
		});
		const result = await send();
		expect(result.status).toBe(409);
		expect(result.data.error).toContain(
			'1 haben inzwischen keine Einwilligung oder keine bestätigte E-Mail mehr'
		);
		expect(sendBroadcast).not.toHaveBeenCalled();
	});

	it('beim ersten Versand blockiert fehlende Einwilligung weiterhin alles', async () => {
		queries.getRecipientsByIds.mockResolvedValue([
			{ id: 'u1', email: 'a@x.at', marketing: false, verified: true },
			{ id: 'u2', email: 'b@x.at', marketing: true, verified: true }
		]);
		const result = await send();
		expect(result.status).toBe(409);
		expect(result.data.error).toContain('ohne Marketing-Einwilligung');
		expect(result.data.started).toBe(false);
		expect(sendBroadcast).not.toHaveBeenCalled();
	});

	it('überspringt nur, wer erneut beschickt würde', async () => {
		const { broadcastContentHash, broadcastDedupeKey } = await import('#lib/server/broadcast.js');
		queries.getRecipientsByIds.mockResolvedValue([
			{ id: 'u1', email: 'a@x.at', marketing: false, verified: true },
			{ id: 'u2', email: 'b@x.at', marketing: false, verified: true },
			{ id: 'u3', email: 'c@x.at', marketing: true, verified: true }
		]);
		queries.getBroadcastProgress.mockResolvedValue({
			hashes: [
				broadcastContentHash({
					subject: 'Neu bei Konta',
					mode: 'text',
					body: 'Hallo {{firstName}}'
				})
			],
			rows: [
				{ dedupeKey: broadcastDedupeKey(BROADCAST_ID, 'u1'), status: 'SENT', attempts: 1 },
				{ dedupeKey: broadcastDedupeKey(BROADCAST_ID, 'u2'), status: 'PENDING', attempts: 1 },
				{ dedupeKey: broadcastDedupeKey(BROADCAST_ID, 'u3'), status: 'FAILED', attempts: 1 }
			]
		});
		const result = await send({ ids: 'u1,u2,u3', expectedCount: '3' });
		expect(result).toMatchObject({ action: 'send' });
		// Alle bleiben in der Liste (für alreadySent und inProgress), die
		// beiden ohne Einwilligung sind nur vom Beanspruchen ausgeschlossen.
		expect(
			sendBroadcast.mock.calls[0][0].recipients.map((/** @type {{ id: string }} */ r) => r.id)
		).toEqual(['u1', 'u2', 'u3']);
		expect(sendBroadcast.mock.calls[0][0].excludeFromClaim).toEqual(['u1', 'u2']);
	});

	it('plant den Versand: Wiener Zeit, vom Server in UTC umgerechnet', async () => {
		vi.useFakeTimers({ now: new Date('2026-12-05T10:00:00Z'), toFake: ['Date'] });
		try {
			const result = await send({ when: 'later', scheduledLocal: '2026-12-24T09:00' });
			expect(result).toMatchObject({ action: 'send', broadcastId: BROADCAST_ID });
			expect(verifyStepUp).toHaveBeenCalledTimes(1);
			expect(sendBroadcast.mock.calls[0][0].scheduledAt).toBe('2026-12-24T08:00:00.000Z');
		} finally {
			vi.useRealTimers();
		}
	});

	it('sofort: kein Zeitpunkt, auch wenn das Feld etwas enthält', async () => {
		await send({ when: 'now', scheduledLocal: '2026-12-24T09:00' });
		expect(sendBroadcast.mock.calls[0][0].scheduledAt).toBeNull();
	});

	it.each([
		['leer', '', 'Wähl bitte Datum und Uhrzeit'],
		['kaputt', '24.12.2026 09:00', 'ungültig'],
		['vorbei', '2026-12-05T10:30', 'mindestens 5 Minuten'],
		['zu knapp', '2026-12-05T11:03', 'mindestens 5 Minuten'],
		['zu weit', '2027-01-10T09:00', 'höchstens 28 Tage'],
		['Sommerzeit-Lücke', '2027-03-28T02:30', 'nicht'],
		['UTC vom Browser', '2026-12-24T08:00:00.000Z', 'ungültig']
	])('lehnt einen ungültigen Zeitpunkt (%s) vor dem Code ab', async (_, value, message) => {
		vi.useFakeTimers({ now: new Date('2026-12-05T10:00:00Z'), toFake: ['Date'] });
		try {
			const result = await send({ when: 'later', scheduledLocal: value });
			expect(result.status).toBe(400);
			expect(result.data.error).toContain(message);
			expect(verifyStepUp).not.toHaveBeenCalled();
			expect(sendBroadcast).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});

	it('lehnt einen unbekannten Versandmodus ab', async () => {
		const result = await send({ when: 'gestern' });
		expect(result.status).toBe(400);
		expect(verifyStepUp).not.toHaveBeenCalled();
	});

	it('erneuter Versuch ignoriert den Zeitpunkt aus dem Formular', async () => {
		const { broadcastContentHash, broadcastDedupeKey } = await import('#lib/server/broadcast.js');
		queries.getBroadcastProgress.mockResolvedValue({
			hashes: [
				broadcastContentHash({
					subject: 'Neu bei Konta',
					mode: 'text',
					body: 'Hallo {{firstName}}'
				})
			],
			rows: [
				{ dedupeKey: broadcastDedupeKey(BROADCAST_ID, 'u1'), status: 'SENT', attempts: 1 },
				{ dedupeKey: broadcastDedupeKey(BROADCAST_ID, 'u2'), status: 'FAILED', attempts: 1 }
			]
		});
		// Auch ein vergangener Zeitpunkt stört nicht: es gilt der gespeicherte.
		const result = await send({ when: 'later', scheduledLocal: '2020-01-01T09:00' });
		expect(result).toMatchObject({ action: 'send' });
		expect(sendBroadcast.mock.calls[0][0].scheduledAt).toBeNull();
	});

	it('offene Mails von Übersprungenen bleiben offen, die Rundmail ist nicht fertig', async () => {
		const { broadcastContentHash, broadcastDedupeKey } = await import('#lib/server/broadcast.js');
		queries.getRecipientsByIds.mockResolvedValue([
			{ id: 'u1', email: 'a@x.at', marketing: false, verified: true },
			{ id: 'u2', email: 'b@x.at', marketing: true, verified: true }
		]);
		queries.getBroadcastProgress.mockResolvedValue({
			hashes: [
				broadcastContentHash({
					subject: 'Neu bei Konta',
					mode: 'text',
					body: 'Hallo {{firstName}}'
				})
			],
			rows: [
				{ dedupeKey: broadcastDedupeKey(BROADCAST_ID, 'u1'), status: 'PENDING', attempts: 1 },
				{ dedupeKey: broadcastDedupeKey(BROADCAST_ID, 'u2'), status: 'SENT', attempts: 1 }
			]
		});
		const result = await send();
		expect(result.status).toBe(409);
		expect(result.data).toMatchObject({ nothingToSend: true, inProgress: 1 });
		expect(result.data.error).not.toContain('Einwilligung');
		expect(result.data.error).toContain('1 hatten die Mail schon');
	});
});
