import { beforeEach, describe, expect, it, vi } from 'vitest';

/** @type {{ text: string, params: any[] }[]} */
const statements = [];
/** @type {{ failUpdates: boolean, existing: Set<string> }} */
const db = { failUpdates: false, existing: new Set() };

vi.mock('./db.js', () => ({
	/** @param {(client: any) => Promise<any>} work */
	withWriteTransaction: async (work) =>
		work({
			/**
			 * @param {string} text
			 * @param {any[]} params
			 */
			query: async (text, params) => {
				statements.push({ text, params });
				if (text.includes('INSERT INTO email_logs')) {
					const keys = /** @type {string[]} */ (params[4]);
					const fresh = keys.filter((key) => !db.existing.has(key));
					for (const key of fresh) db.existing.add(key);
					return { rows: fresh.map((dedupeKey) => ({ dedupeKey })) };
				}
				if (text.includes('UPDATE email_logs') && db.failUpdates) throw new Error('db down');
				return { rows: [] };
			}
		})
}));

const { LettermintError } = await import('#lib/server/lettermint.js');
const { batchOutcomes, broadcastErrorMessage, chunk, isFatalSendError, sendBroadcast } =
	await import('./operations.js');
const { broadcastDedupeKey, buildMessage, createRateLimiter, isBroadcastId, parseUserIds } =
	await import('#lib/server/broadcast.js');

const BROADCAST_ID = '7d1f0c8e-3b7a-4c55-9a40-2f0b6a1e9c11';
const CONFIG = {
	token: 'lm_secret',
	from: 'Konta <hallo@konta.at>',
	replyTo: null,
	route: 'broadcast'
};
const ACTOR = { id: 'admin1', email: 'admin@konta.at' };

/** @param {number} count */
function recipients(count) {
	return Array.from({ length: count }, (_, index) => ({
		id: `u${index}`,
		email: `user${index}@example.at`,
		firstName: `Vorname${index}`,
		lastName: 'Muster',
		companyId: `c${index}`,
		companyName: null
	}));
}

/**
 * @param {Partial<Parameters<typeof sendBroadcast>[0]>} overrides
 */
function run(overrides) {
	return sendBroadcast({
		broadcastId: BROADCAST_ID,
		content: { subject: 'Hallo {{firstName}}', mode: 'text', body: 'Hallo {{firstName}}' },
		recipients: recipients(5),
		audience: 'Test abgelaufen',
		actor: ACTOR,
		config: CONFIG,
		sendBatch: async (messages) =>
			messages.map((_, index) => ({ messageId: `m${index}`, status: 'pending' })),
		chunkSize: 2,
		...overrides
	});
}

/** @returns {{ id: string, status: string, messageId: string | null, error: string | null, attempts: number }[]} */
function updates() {
	return statements
		.filter((statement) => statement.text.includes('UPDATE email_logs'))
		.flatMap(({ params }) =>
			params[0].map((/** @type {string} */ id, /** @type {number} */ index) => ({
				id,
				status: params[1][index],
				messageId: params[2][index],
				error: params[3][index],
				attempts: params[4][index]
			}))
		);
}

beforeEach(() => {
	statements.length = 0;
	db.failUpdates = false;
	db.existing = new Set();
	vi.spyOn(console, 'info').mockImplementation(() => {});
	vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('rundmail: versand', () => {
	it('legt Zeilen an, schickt in Batches und markiert alle als versendet', async () => {
		/** @type {any[][]} */
		const batches = [];
		const result = await run({
			sendBatch: async (messages) => {
				batches.push(messages);
				return messages.map((message) => ({ messageId: `id-${message.to[0]}`, status: 'pending' }));
			}
		});
		expect(result).toEqual({
			total: 5,
			sent: 5,
			failed: 0,
			skipped: 0,
			unrecorded: 0,
			error: null
		});
		expect(batches.map((batch) => batch.length)).toEqual([2, 2, 1]);

		const message = batches[0][0];
		expect(message).toMatchObject({
			from: CONFIG.from,
			to: ['user0@example.at'],
			subject: 'Hallo Vorname0',
			route: 'broadcast',
			text: 'Hallo Vorname0',
			idempotency_key: `broadcast:${BROADCAST_ID}:u0`,
			metadata: { broadcastId: BROADCAST_ID, userId: 'u0', type: 'broadcast' }
		});
		expect(message.html).toContain('Hallo Vorname0');
		// Nie mehrere Empfänger in einer Nachricht.
		expect(batches.flat().every((entry) => entry.to.length === 1)).toBe(true);

		const insert = statements[0];
		expect(insert.text).toContain('ON CONFLICT ("dedupeKey") DO NOTHING');
		expect(insert.params[5]).toBe('broadcast');
		expect(JSON.parse(insert.params[6])).toMatchObject({
			broadcastId: BROADCAST_ID,
			subject: 'Hallo {{firstName}}',
			mode: 'text',
			audience: 'Test abgelaufen',
			adminUserId: 'admin1',
			adminEmail: 'admin@konta.at',
			source: 'konta-admin'
		});
		expect(JSON.stringify(insert.params)).not.toContain('lm_secret');

		const rows = updates();
		expect(rows).toHaveLength(5);
		expect(rows.every((row) => row.status === 'SENT' && row.attempts === 1)).toBe(true);
		expect(rows[0].messageId).toBe('id-user0@example.at');
	});

	it('schickt nichts doppelt, wenn dieselbe Rundmail zweimal abgeschickt wird', async () => {
		const sendBatch = vi.fn(async (/** @type {any[]} */ messages) =>
			messages.map((_, index) => ({ messageId: `m${index}`, status: 'pending' }))
		);
		await run({ sendBatch });
		expect(sendBatch).toHaveBeenCalledTimes(3);
		sendBatch.mockClear();
		const again = await run({ sendBatch });
		expect(sendBatch).not.toHaveBeenCalled();
		expect(again).toMatchObject({ sent: 0, failed: 0, skipped: 5 });
	});

	it('übernimmt bei Teilannahme die angenommenen und macht mit dem nächsten Batch weiter', async () => {
		let call = 0;
		const result = await run({
			sendBatch: async (messages) => {
				call += 1;
				if (call === 1) {
					throw new LettermintError('Lettermint 422 VALIDATION_ERROR: Invalid recipient', {
						status: 422,
						accepted: [{ index: 0, messageId: 'early' }]
					});
				}
				return messages.map((_, index) => ({ messageId: `m${call}-${index}`, status: 'pending' }));
			}
		});
		expect(result).toMatchObject({ sent: 4, failed: 1, skipped: 0 });
		expect(result.error).toContain('Invalid recipient');
		const rows = updates();
		expect(rows[0]).toMatchObject({ status: 'SENT', messageId: 'early' });
		expect(rows[1]).toMatchObject({ status: 'FAILED', messageId: null, attempts: 1 });
	});

	it('bricht nach einem schweren Fehler ab und markiert den Rest, ohne ihn zu versuchen', async () => {
		const sendBatch = vi.fn(async () => {
			throw new LettermintError('Lettermint 401: Unauthenticated.', { status: 401 });
		});
		const result = await run({ sendBatch });
		expect(sendBatch).toHaveBeenCalledTimes(1);
		expect(result).toMatchObject({ sent: 0, failed: 5 });
		const rows = updates();
		expect(rows.every((row) => row.status === 'FAILED')).toBe(true);
		expect(rows.slice(2).every((row) => row.attempts === 0)).toBe(true);
		expect(rows[4].error).toBe('Nicht versucht: Lettermint 401: Unauthenticated.');
	});

	it('meldet, wenn sich der Status nicht speichern lässt, und versucht keine weiteren Batches', async () => {
		db.failUpdates = true;
		const sendBatch = vi.fn(async (/** @type {any[]} */ messages) =>
			messages.map((_, index) => ({ messageId: `m${index}`, status: 'pending' }))
		);
		const result = await run({ sendBatch });
		expect(sendBatch).toHaveBeenCalledTimes(1);
		expect(result).toMatchObject({ sent: 0, failed: 0, unrecorded: 5 });
		expect(console.error).toHaveBeenCalledWith(
			'[verwaltung] BROADCAST STATUS NOT RECORDED',
			expect.stringContaining(BROADCAST_ID),
			expect.any(Error)
		);
	});

	it('wertet Batch-Ergebnisse und Fehler aus', () => {
		const items = [{ logId: 'a' }, { logId: 'b' }];
		expect(
			batchOutcomes(items, {
				results: [
					{ messageId: 'm1', status: 'pending' },
					{ messageId: 'm2', status: 'pending' }
				]
			}).map((outcome) => outcome.status)
		).toEqual(['SENT', 'SENT']);
		const unknown = batchOutcomes(items, { error: new Error('secret stack') });
		expect(unknown.every((outcome) => outcome.status === 'FAILED')).toBe(true);
		expect(unknown[0].error).toBe('Interner Fehler beim Versand.');
		expect(broadcastErrorMessage(new Error('secret'))).toBe('Interner Fehler beim Versand.');

		expect(isFatalSendError(new LettermintError('x', { status: 422 }))).toBe(false);
		expect(isFatalSendError(new LettermintError('x', { status: 409 }))).toBe(false);
		expect(isFatalSendError(new LettermintError('x', { status: 401 }))).toBe(true);
		expect(isFatalSendError(new LettermintError('x', { status: 429 }))).toBe(true);
		expect(isFatalSendError(new LettermintError('x', { status: 0 }))).toBe(true);
		expect(isFatalSendError(new Error('x'))).toBe(true);
		expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
	});
});

describe('rundmail: eingaben', () => {
	it('prüft die Liste der User-IDs', () => {
		expect(parseUserIds('a, b,a,,c')).toEqual(['a', 'b', 'c']);
		expect(parseUserIds('')).toEqual([]);
		expect(parseUserIds("a,b'; DROP TABLE users")).toBeNull();
		expect(parseUserIds('a,b,c', 2)).toBeNull();
		expect(parseUserIds('x'.repeat(65))).toBeNull();
	});

	it('prüft die Rundmail-ID', () => {
		expect(isBroadcastId(BROADCAST_ID)).toBe(true);
		expect(isBroadcastId(BROADCAST_ID.toUpperCase())).toBe(false);
		expect(isBroadcastId('broadcast')).toBe(false);
		expect(broadcastDedupeKey(BROADCAST_ID, 'u1')).toBe(`broadcast:${BROADCAST_ID}:u1`);
	});

	it('baut eine Nachricht für genau einen Empfänger', () => {
		const mail = { subject: 'S', html: '<p>x</p>', text: 'xxx' };
		expect(buildMessage(mail, 'a@b.at', CONFIG)).toEqual({
			from: CONFIG.from,
			to: ['a@b.at'],
			subject: 'S',
			route: 'broadcast',
			html: '<p>x</p>',
			text: 'xxx'
		});
		expect(
			buildMessage(mail, 'a@b.at', { ...CONFIG, replyTo: 'support@konta.at' }).reply_to
		).toEqual(['support@konta.at']);
	});

	it('drosselt Testmails pro Admin', () => {
		const limiter = createRateLimiter({ limit: 2, windowMs: 1000 });
		expect(limiter.take('a', 0)).toBe(true);
		expect(limiter.take('a', 10)).toBe(true);
		expect(limiter.take('a', 20)).toBe(false);
		expect(limiter.take('b', 20)).toBe(true);
		expect(limiter.take('a', 1001)).toBe(true);
	});
});
