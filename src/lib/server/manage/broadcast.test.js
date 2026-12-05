import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Kleine `email_logs`-Tabelle im Speicher, die genau die Anweisungen von
 * `sendBroadcast` versteht.
 *
 * @typedef {{ id: string, dedupeKey: string, status: string, attempts: number, messageId: string | null, error: string | null, toEmail: string, metadata: any }} Row
 */

/** @type {{ text: string, params: any[] }[]} */
const statements = [];
/** @type {{ failUpdates: boolean, rows: Map<string, Row> }} */
const db = { failUpdates: false, rows: new Map() };

/**
 * @param {string} text
 * @param {any[]} params
 */
function execute(text, params) {
	if (text.includes('pg_advisory_xact_lock')) return { rows: [] };
	if (text.includes("metadata->>'contentHash'")) {
		// SELECT DISTINCT über Inhalt und Zeitpunkt.
		const pairs = new Map(
			[...db.rows.values()]
				.filter((row) => row.metadata.broadcastId === params[1])
				.map((row) => {
					const pair = {
						hash: row.metadata.contentHash ?? null,
						scheduledAt: row.metadata.scheduledAt ?? null
					};
					return [JSON.stringify(pair), pair];
				})
		);
		return { rows: [...pairs.values()] };
	}
	if (text.includes('SELECT "dedupeKey", status::text AS status, attempts')) {
		const keys = /** @type {string[]} */ (params[0]);
		return {
			rows: keys.flatMap((key) => {
				const row = db.rows.get(key);
				return row ? [{ dedupeKey: key, status: row.status, attempts: row.attempts }] : [];
			})
		};
	}
	if (text.includes('INSERT INTO email_logs')) {
		const keys = /** @type {string[]} */ (params[4]);
		/** @type {{ dedupeKey: string }[]} */
		const rows = [];
		keys.forEach((key, index) => {
			if (db.rows.has(key)) return;
			db.rows.set(key, {
				id: params[0][index],
				dedupeKey: key,
				status: 'PENDING',
				attempts: 0,
				messageId: null,
				error: null,
				toEmail: params[3][index],
				metadata: JSON.parse(params[6])
			});
			rows.push({ dedupeKey: key });
		});
		return { rows };
	}
	if (text.includes("SET status = 'PENDING', error = NULL")) {
		const keys = /** @type {string[]} */ (params[0]);
		/** @type {{ id: string, dedupeKey: string, attempts: number }[]} */
		const rows = [];
		keys.forEach((key, index) => {
			const row = db.rows.get(key);
			if (!row || row.status !== 'FAILED' || row.attempts >= params[3]) return;
			row.status = 'PENDING';
			row.error = null;
			row.toEmail = params[1][index];
			rows.push({ id: row.id, dedupeKey: key, attempts: row.attempts });
		});
		return { rows };
	}
	if (text.includes('attempts = l.attempts + v.attempted')) {
		if (db.failUpdates) throw new Error('db down');
		const ids = /** @type {string[]} */ (params[0]);
		ids.forEach((id, index) => {
			const row = [...db.rows.values()].find((entry) => entry.id === id);
			if (!row || row.status !== 'PENDING') return;
			row.status = params[1][index];
			row.messageId = params[2][index];
			row.error = params[3][index];
			row.attempts += params[4][index];
		});
		return { rows: [] };
	}
	throw new Error(`Unerwartete Anweisung: ${text}`);
}

vi.mock('./db.js', () => ({
	/** @param {(client: any) => Promise<any>} work */
	withWriteTransaction: async (work) => {
		// Wie eine echte Transaktion: bei einem Fehler zurückrollen.
		const snapshot = new Map([...db.rows].map(([key, row]) => [key, { ...row }]));
		try {
			return await work({
				/**
				 * @param {string} text
				 * @param {any[]} params
				 */
				query: async (text, params) => {
					statements.push({ text, params });
					return execute(text, params);
				}
			});
		} catch (error) {
			db.rows = snapshot;
			throw error;
		}
	}
}));

const { LettermintError } = await import('#lib/server/lettermint.js');
const {
	ManageError,
	SCHEDULE_CONFLICT,
	broadcastErrorMessage,
	chunk,
	isFatalSendError,
	sendBroadcast,
	sendChunk
} = await import('./operations.js');
const {
	broadcastContentHash,
	broadcastDedupeKey,
	buildMessage,
	createRateLimiter,
	describeDuplicate,
	isBroadcastId,
	parseUserIds,
	planBroadcast
} = await import('#lib/server/broadcast.js');

const BROADCAST_ID = '7d1f0c8e-3b7a-4c55-9a40-2f0b6a1e9c11';
const CONFIG = {
	token: 'lm_secret',
	from: 'Konta <hallo@konta.at>',
	replyTo: null,
	route: 'broadcast'
};
const ACTOR = { id: 'admin1', email: 'admin@konta.at' };
/** @type {import('#lib/broadcast/render.js').BroadcastContent} */
const CONTENT = { subject: 'Hallo {{firstName}}', mode: 'text', body: 'Hallo {{firstName}}' };

/** @param {number} count */
function recipients(count) {
	return Array.from({ length: count }, (_, index) => ({
		id: `u${index}`,
		email: `user${index}@example.at`,
		firstName: `Vorname${index}`,
		lastName: 'Muster',
		companyId: `c${index}`,
		companyName: null,
		marketing: true,
		verified: true
	}));
}

/** @param {any[]} messages */
const accept = async (messages) =>
	messages.map((message) => ({ messageId: `id-${message.to[0]}`, status: 'pending' }));

/**
 * @param {Partial<Parameters<typeof sendBroadcast>[0]>} overrides
 */
function run(overrides) {
	return sendBroadcast({
		broadcastId: BROADCAST_ID,
		content: CONTENT,
		recipients: recipients(5),
		audience: 'Test abgelaufen',
		actor: ACTOR,
		config: CONFIG,
		sendBatch: accept,
		chunkSize: 2,
		sleep: async () => {},
		...overrides
	});
}

/** @param {number} index */
function row(index) {
	return /** @type {Row} */ (db.rows.get(broadcastDedupeKey(BROADCAST_ID, `u${index}`)));
}

/**
 * @param {number} status
 * @param {string} message
 * @param {Record<string, any>} [info]
 */
function lmError(status, message, info = {}) {
	return new LettermintError(`Lettermint ${status}: ${message}`, { status, ...info });
}

beforeEach(() => {
	statements.length = 0;
	db.failUpdates = false;
	db.rows = new Map();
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
				return accept(messages);
			}
		});
		expect(result).toMatchObject({
			total: 5,
			sent: 5,
			failed: 0,
			unknown: 0,
			retried: 0,
			alreadySent: 0,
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

		const insert = statements.find((statement) => statement.text.includes('INSERT INTO'));
		expect(insert?.text).toContain('ON CONFLICT ("dedupeKey") DO NOTHING');
		expect(insert?.params[5]).toBe('broadcast');
		expect(JSON.parse(insert?.params[6])).toMatchObject({
			broadcastId: BROADCAST_ID,
			contentHash: broadcastContentHash(CONTENT),
			subject: 'Hallo {{firstName}}',
			mode: 'text',
			audience: 'Test abgelaufen',
			adminUserId: 'admin1',
			adminEmail: 'admin@konta.at',
			source: 'konta-admin'
		});
		expect(JSON.stringify(statements.map((statement) => statement.params))).not.toContain(
			'lm_secret'
		);
		expect([...db.rows.values()].every((entry) => entry.status === 'SENT')).toBe(true);
		expect(row(0)).toMatchObject({ attempts: 1, messageId: 'id-user0@example.at' });
	});

	it('schickt nichts doppelt, wenn dieselbe Rundmail noch einmal abgeschickt wird', async () => {
		const sendBatch = vi.fn(accept);
		await run({ sendBatch });
		expect(sendBatch).toHaveBeenCalledTimes(3);
		sendBatch.mockClear();
		const again = await run({ sendBatch });
		expect(sendBatch).not.toHaveBeenCalled();
		expect(again).toMatchObject({ sent: 0, failed: 0, unknown: 0, alreadySent: 5 });
	});

	it('lehnt dieselbe Rundmail-ID mit anderem Inhalt ab und schickt nichts', async () => {
		await run({});
		const sendBatch = vi.fn(accept);
		const before = statements.length;
		await expect(
			run({ sendBatch, content: { ...CONTENT, body: 'Anderer Text' } })
		).rejects.toBeInstanceOf(ManageError);
		expect(sendBatch).not.toHaveBeenCalled();
		const later = statements.slice(before);
		expect(later.some((statement) => statement.text.includes('INSERT INTO'))).toBe(false);
		// Auch neue Empfänger bekommen unter dieser ID keinen anderen Inhalt.
		await expect(
			run({ sendBatch, recipients: recipients(7).slice(5), content: { ...CONTENT, subject: 'X' } })
		).rejects.toBeInstanceOf(ManageError);
		expect(db.rows.size).toBe(5);
	});

	it('erneuter Versuch schickt nur Fehlgeschlagene, mit demselben Idempotency-Key', async () => {
		const first = await run({
			sendBatch: async (messages) => {
				const bad = messages.findIndex((message) => message.to[0] === 'user1@example.at');
				if (bad >= 0) {
					throw lmError(422, 'Recipient rejected', {
						code: 'VALIDATION_ERROR',
						accepted: messages.slice(0, bad).map((_, index) => ({ index, messageId: `m${index}` })),
						acceptedListed: true
					});
				}
				return accept(messages);
			}
		});
		expect(first).toMatchObject({ sent: 4, failed: 1, retryable: 1 });
		expect(row(1)).toMatchObject({ status: 'FAILED', attempts: 1 });

		/** @type {any[]} */
		const sentAgain = [];
		const retry = await run({
			sendBatch: async (messages) => {
				sentAgain.push(...messages);
				return accept(messages);
			}
		});
		expect(sentAgain.map((message) => message.idempotency_key)).toEqual([
			broadcastDedupeKey(BROADCAST_ID, 'u1')
		]);
		expect(retry).toMatchObject({ sent: 1, failed: 0, retried: 1, alreadySent: 4 });
		expect(row(1)).toMatchObject({ status: 'SENT', attempts: 2, error: null });
	});

	it('geplant: Zeitpunkt in metadata und als scheduled_at an jeder Mail', async () => {
		const at = '2026-12-24T08:00:00.000Z';
		const now = () => Date.parse('2026-12-05T10:00:00Z');
		/** @type {any[]} */
		const sent = [];
		const result = await run({
			scheduledAt: at,
			now,
			sendBatch: async (messages) => {
				sent.push(...messages);
				// Lettermint antwortet bei geplanten Mails mit `scheduled`.
				return messages.map((message) => ({
					messageId: `id-${message.to[0]}`,
					status: 'scheduled',
					scheduledAt: '2026-12-24T08:00:00+00:00'
				}));
			}
		});
		expect(result).toMatchObject({ sent: 5, failed: 0, unknown: 0, scheduledAt: at });
		expect(sent).toHaveLength(5);
		expect(sent.every((message) => message.scheduled_at === at)).toBe(true);
		expect([...db.rows.values()].every((entry) => entry.status === 'SENT')).toBe(true);
		expect([...db.rows.values()].every((entry) => entry.metadata.scheduledAt === at)).toBe(true);
		const insert = statements.find((statement) => statement.text.includes('INSERT INTO'));
		expect(JSON.parse(insert?.params[6])).toMatchObject({ scheduledAt: at });
	});

	it('sofort: kein scheduled_at und kein Zeitpunkt in metadata', async () => {
		/** @type {any[]} */
		const sent = [];
		const result = await run({
			sendBatch: async (messages) => {
				sent.push(...messages);
				return accept(messages);
			}
		});
		expect(result.scheduledAt).toBeNull();
		expect(sent.some((message) => 'scheduled_at' in message)).toBe(false);
		expect(row(0).metadata).not.toHaveProperty('scheduledAt');
	});

	it('erneuter Versuch nimmt den gespeicherten Zeitpunkt, nie einen neuen', async () => {
		const at = '2026-12-24T08:00:00.000Z';
		const start = Date.parse('2026-12-05T10:00:00Z');
		await run({
			scheduledAt: at,
			now: () => start,
			sendBatch: async (messages) => {
				const bad = messages.findIndex((message) => message.to[0] === 'user1@example.at');
				if (bad >= 0) {
					throw lmError(422, 'Recipient rejected', {
						accepted: messages.slice(0, bad).map((_, index) => ({ index, messageId: `m${index}` })),
						acceptedListed: true
					});
				}
				return accept(messages);
			}
		});
		expect(row(1)).toMatchObject({ status: 'FAILED', attempts: 1 });

		// Noch in der Zukunft: derselbe Zeitpunkt, auch wenn die Seite einen
		// anderen (oder keinen) schickt.
		/** @type {any[]} */
		const again = [];
		const retry = await run({
			scheduledAt: '2026-12-30T08:00:00.000Z',
			now: () => start + 3_600_000,
			sendBatch: async (messages) => {
				again.push(...messages);
				return accept(messages);
			}
		});
		expect(again.map((message) => message.scheduled_at)).toEqual([at]);
		expect(retry).toMatchObject({ sent: 1, retried: 1, scheduledAt: at });
		expect([...db.rows.values()].every((entry) => entry.metadata.scheduledAt === at)).toBe(true);
	});

	it('erneuter Versuch nach dem geplanten Zeitpunkt geht sofort raus', async () => {
		const at = '2026-12-24T08:00:00.000Z';
		await run({
			scheduledAt: at,
			now: () => Date.parse('2026-12-05T10:00:00Z'),
			sendBatch: async () => {
				throw lmError(401, 'Unauthenticated.');
			}
		});
		expect(row(0)).toMatchObject({ status: 'FAILED', attempts: 0 });

		/** @type {any[]} */
		const again = [];
		const retry = await run({
			now: () => Date.parse('2026-12-24T08:00:00Z') - 60_000,
			sendBatch: async (messages) => {
				again.push(...messages);
				return accept(messages);
			}
		});
		// Eine Minute vorher ist zu knapp für Lettermint: sofort senden.
		expect(again).toHaveLength(5);
		expect(again.some((message) => 'scheduled_at' in message)).toBe(false);
		expect(retry).toMatchObject({ sent: 5, scheduledAt: null });
		// Die Zeilen behalten den ursprünglichen Zeitpunkt.
		expect(row(0).metadata.scheduledAt).toBe(at);
	});

	it('409 nach geändertem scheduled_at bleibt unklar, nie fehlgeschlagen', async () => {
		// Lettermint lehnt denselben Key mit anderem Inhalt (hier: ohne
		// scheduled_at statt mit) binnen 24 Stunden mit 409 ab.
		const at = '2026-12-24T08:00:00.000Z';
		await run({
			scheduledAt: at,
			now: () => Date.parse('2026-12-05T10:00:00Z'),
			sendBatch: async () => {
				throw lmError(401, 'Unauthenticated.');
			}
		});
		const retry = await run({
			now: () => Date.parse(at) + 60_000,
			sendBatch: async (messages) => {
				throw lmError(409, 'Idempotency conflict', {
					conflicts: messages.map((_, index) => ({ index, key: null, outcomeUnknown: false }))
				});
			}
		});
		expect(retry.failed).toBe(0);
		expect([...db.rows.values()].every((entry) => entry.status === 'PENDING')).toBe(true);
		expect([...db.rows.values()].every((entry) => entry.error?.length)).toBe(true);
	});

	it('zwei Zeitpunkte in den Zeilen: nichts wird verschickt', async () => {
		const at = '2026-12-24T08:00:00.000Z';
		await run({
			scheduledAt: at,
			now: () => Date.parse('2026-12-05T10:00:00Z'),
			sendBatch: async () => {
				throw lmError(401, 'Unauthenticated.');
			}
		});
		row(1).metadata = { ...row(1).metadata, scheduledAt: '2026-12-25T08:00:00.000Z' };
		const sendBatch = vi.fn(accept);
		await expect(run({ sendBatch })).rejects.toThrow(SCHEDULE_CONFLICT);
		expect(sendBatch).not.toHaveBeenCalled();
		expect([...db.rows.values()].every((entry) => entry.status === 'FAILED')).toBe(true);
	});

	it('Wiederholungen eines Batches mit offenem Ausgang tragen denselben Zeitpunkt', async () => {
		const at = '2026-12-24T08:00:00.000Z';
		let clock = Date.parse(at) - 2 * 60_000 - 1;
		/** @type {any[][]} */
		const calls = [];
		let failOnce = true;
		await run({
			scheduledAt: at,
			recipients: recipients(2),
			now: () => clock,
			sendBatch: async (messages) => {
				calls.push(messages);
				// Die Zeit läuft weiter, der Batch bleibt derselbe.
				clock += 10 * 60_000;
				if (failOnce) {
					failOnce = false;
					throw lmError(503, 'Service unavailable');
				}
				return accept(messages);
			}
		});
		expect(calls).toHaveLength(2);
		expect(calls[0]).toEqual(calls[1]);
		expect(calls[0][0].scheduled_at).toBe(at);
	});

	it('nimmt beim erneuten Versuch keine neuen Empfänger und keine offenen dazu', async () => {
		await run({ recipients: recipients(3) });
		row(1).status = 'FAILED';
		row(2).status = 'PENDING';
		row(2).error = 'Unklar, ob angenommen: Lettermint 500';
		const before = statements.length;
		const sendBatch = vi.fn(accept);
		const result = await run({ sendBatch, recipients: recipients(5) });
		expect(sendBatch.mock.calls.flat(2).map((message) => message.to[0])).toEqual([
			'user1@example.at'
		]);
		expect(result).toMatchObject({
			sent: 1,
			alreadySent: 1,
			inProgress: 1,
			notIncluded: 2,
			retried: 1
		});
		expect(
			statements.slice(before).some((statement) => statement.text.includes('INSERT INTO'))
		).toBe(false);
		expect(db.rows.size).toBe(3);
		expect(row(2).status).toBe('PENDING');
	});

	it('zählt Fehler des Kontos (Token, Drosselung) nicht als Versuch', async () => {
		const reject = vi.fn(async () => {
			throw lmError(401, 'Unauthenticated.');
		});
		for (let round = 0; round < 4; round += 1) {
			const result = await run({ recipients: recipients(1), sendBatch: reject });
			expect(result).toMatchObject({ failed: 1, retryable: 1 });
		}
		expect(reject).toHaveBeenCalledTimes(4);
		expect(row(0)).toMatchObject({ status: 'FAILED', attempts: 0 });
		const later = await run({ recipients: recipients(1), sendBatch: vi.fn(accept) });
		expect(later).toMatchObject({ sent: 1 });
	});

	it('schließt Empfänger erst unter der Sperre aus (bei der Prüfung noch offen, jetzt fehlgeschlagen)', async () => {
		await run({ recipients: recipients(3) });
		// Bei der Prüfung lief u1 noch (PENDING), inzwischen hat der andere
		// Versand die Zeile als fehlgeschlagen abgeschlossen. u0 hat die Mail, u2 ist unklar.
		row(1).status = 'FAILED';
		row(2).status = 'PENDING';
		row(2).error = 'Unklar, ob angenommen: Lettermint 500';
		const sendBatch = vi.fn(accept);
		const result = await run({
			sendBatch,
			recipients: recipients(3),
			excludeFromClaim: ['u1', 'u2', 'u0']
		});
		expect(sendBatch).not.toHaveBeenCalled();
		expect(result).toMatchObject({ sent: 0, skipped: 1, alreadySent: 1, inProgress: 1 });
		expect(row(1).status).toBe('FAILED');
	});

	it('neue Zeilen für ausgeschlossene Empfänger gibt es nie', async () => {
		const sendBatch = vi.fn(accept);
		const result = await run({ sendBatch, recipients: recipients(3), excludeFromClaim: ['u1'] });
		expect(sendBatch.mock.calls.flat(2).map((message) => message.to[0])).toEqual([
			'user0@example.at',
			'user2@example.at'
		]);
		expect(result).toMatchObject({ sent: 2, skipped: 1 });
		expect(db.rows.size).toBe(2);
	});

	it('versucht eine Zeile höchstens dreimal', async () => {
		const reject = vi.fn(async () => {
			throw lmError(422, 'Invalid recipient', {
				code: 'VALIDATION_ERROR',
				accepted: [],
				acceptedListed: true,
				fields: { '0.to': ['invalid'] }
			});
		});
		await run({ recipients: recipients(1), sendBatch: reject });
		await run({ recipients: recipients(1), sendBatch: reject });
		const third = await run({ recipients: recipients(1), sendBatch: reject });
		expect(third).toMatchObject({ failed: 1, retryable: 0 });
		expect(row(0)).toMatchObject({ status: 'FAILED', attempts: 3 });
		reject.mockClear();
		const fourth = await run({ recipients: recipients(1), sendBatch: reject });
		expect(reject).not.toHaveBeenCalled();
		expect(fourth).toMatchObject({ sent: 0, exhausted: 1 });
	});

	it('macht nach einer abgelehnten Mail mit dem Rest des Batches weiter', async () => {
		/** @type {string[][]} */
		const calls = [];
		const result = await run({
			chunkSize: 4,
			recipients: recipients(4),
			sendBatch: async (messages) => {
				calls.push(messages.map((message) => message.to[0]));
				const bad = messages.findIndex((message) => message.to[0] === 'user1@example.at');
				if (bad >= 0) {
					throw lmError(422, 'Invalid recipient', {
						code: 'VALIDATION_ERROR',
						accepted: [{ index: 0, messageId: 'early' }],
						acceptedListed: true
					});
				}
				return accept(messages);
			}
		});
		expect(calls).toEqual([
			['user0@example.at', 'user1@example.at', 'user2@example.at', 'user3@example.at'],
			['user2@example.at', 'user3@example.at']
		]);
		expect(result).toMatchObject({ sent: 3, failed: 1 });
		expect(row(0)).toMatchObject({ status: 'SENT', messageId: 'early' });
		expect(row(1)).toMatchObject({ status: 'FAILED', error: 'Lettermint 422: Invalid recipient' });
		expect(row(3)).toMatchObject({ status: 'SENT', messageId: 'id-user3@example.at' });
	});

	it('findet die abgelehnte Mail auch über Feldfehler', async () => {
		let call = 0;
		const result = await run({
			chunkSize: 3,
			recipients: recipients(3),
			sendBatch: async (messages) => {
				call += 1;
				if (call === 1) {
					throw lmError(422, 'The given data was invalid.', {
						fields: { '2.to': ['The to.0 field must be a valid email address.'] }
					});
				}
				return accept(messages);
			}
		});
		expect(result).toMatchObject({ sent: 2, failed: 1 });
		expect(row(2).error).toBe(
			'Lettermint 422: 2.to: The to.0 field must be a valid email address.'
		);
	});

	it('markiert den Rest als nicht versucht, wenn unklar ist, welche Mail scheiterte', async () => {
		const sendBatch = vi.fn(async () => {
			throw lmError(422, 'Something odd');
		});
		const result = await run({ chunkSize: 5, sendBatch });
		expect(sendBatch).toHaveBeenCalledTimes(1);
		expect(result).toMatchObject({ sent: 0, failed: 5, retryable: 5 });
		// Eingereicht und abgelehnt: zählt als Versuch.
		expect(row(0)).toMatchObject({
			status: 'FAILED',
			attempts: 1,
			error: 'Batch abgelehnt: Lettermint 422: Something odd'
		});
	});

	it('wiederholt bei offenem Ausgang denselben Batch mit denselben Keys', async () => {
		const sleep = vi.fn(async () => {});
		/** @type {(string | undefined)[][]} */
		const keys = [];
		let call = 0;
		const result = await run({
			sleep,
			sendBatch: async (messages) => {
				call += 1;
				keys.push(messages.map((message) => message.idempotency_key));
				if (call === 1) {
					throw new LettermintError('Lettermint antwortet nicht (Zeitüberschreitung).', {
						status: 0,
						code: 'TIMEOUT'
					});
				}
				return accept(messages);
			}
		});
		expect(keys[0]).toEqual(keys[1]);
		expect(sleep).toHaveBeenCalledTimes(1);
		expect(result).toMatchObject({ sent: 5, failed: 0, unknown: 0 });
	});

	it('Zeitüberschreitung, dann 429: die Mails bleiben unklar, nie fehlgeschlagen', async () => {
		let call = 0;
		const result = await run({
			chunkSize: 3,
			sleep: async () => {},
			sendBatch: async () => {
				call += 1;
				if (call === 1) {
					throw new LettermintError('Lettermint antwortet nicht (Zeitüberschreitung).', {
						status: 0,
						code: 'TIMEOUT'
					});
				}
				throw lmError(429, 'Too Many Requests');
			}
		});
		expect(call).toBe(2);
		expect(result).toMatchObject({ sent: 0, unknown: 3, failed: 2, retryable: 2 });
		for (const index of [0, 1, 2]) {
			expect(row(index).status).toBe('PENDING');
			expect(row(index).error).toMatch(/^Unklar, ob angenommen: Lettermint 429/);
		}
		expect(row(3)).toMatchObject({ status: 'FAILED', attempts: 0 });
		expect(row(3).error).toMatch(/^Nicht versucht: /);
	});

	it('Zeitüberschreitung, dann 422 ohne Index: unklar statt „Batch abgelehnt“', async () => {
		let call = 0;
		const result = await run({
			chunkSize: 3,
			sleep: async () => {},
			sendBatch: async () => {
				call += 1;
				if (call === 1) throw lmError(502, 'Bad Gateway');
				throw lmError(422, 'Something odd');
			}
		});
		expect(call).toBe(2);
		expect(result).toMatchObject({ unknown: 3, failed: 2 });
		expect(row(0).status).toBe('PENDING');
		expect(row(0).error).toMatch(/^Unklar, ob angenommen: /);
		expect(row(4).error).toMatch(/^Nicht versucht: /);
	});

	it('Zeitüberschreitung, dann einzeln per Index abgelehnt: nur diese fehlgeschlagen', async () => {
		let call = 0;
		const result = await run({
			chunkSize: 3,
			recipients: recipients(3),
			sleep: async () => {},
			sendBatch: async (messages) => {
				call += 1;
				if (call === 1) throw lmError(503, 'Unavailable');
				if (call === 2) {
					throw lmError(422, 'invalid', { fields: { '1.to': ['invalid'] } });
				}
				return accept(messages);
			}
		});
		expect(result).toMatchObject({ sent: 2, failed: 1, unknown: 0 });
		expect(row(1).status).toBe('FAILED');
	});

	it('lässt Mails mit bleibend offenem Ausgang PENDING und versucht den Rest nicht', async () => {
		const sendBatch = vi.fn(async () => {
			throw new LettermintError('Lettermint antwortet nicht (Zeitüberschreitung).', {
				status: 0,
				code: 'TIMEOUT'
			});
		});
		const result = await run({ sendBatch, retryDelays: [1, 1] });
		expect(sendBatch).toHaveBeenCalledTimes(3);
		expect(result).toMatchObject({ sent: 0, unknown: 2, failed: 3, retryable: 3 });
		expect(row(0)).toMatchObject({ status: 'PENDING', attempts: 1 });
		expect(row(0).error).toMatch(/^Unklar, ob angenommen: /);
		expect(row(2)).toMatchObject({ status: 'FAILED', attempts: 0 });
		expect(row(2).error).toMatch(/^Nicht versucht: /);

		// Erneuter Versuch: nur die nicht versuchten, nie die unklaren.
		const retry = vi.fn(accept);
		const again = await run({ sendBatch: retry });
		expect(retry.mock.calls.flat(2).map((message) => message.to[0])).toEqual([
			'user2@example.at',
			'user3@example.at',
			'user4@example.at'
		]);
		expect(again).toMatchObject({ sent: 3, inProgress: 2 });
	});

	it('wertet 409 nach einem Serverfehler aus: Konflikte unklar, Rest geht raus', async () => {
		let call = 0;
		/** @type {string[][]} */
		const calls = [];
		const result = await run({
			chunkSize: 3,
			recipients: recipients(3),
			sendBatch: async (messages) => {
				call += 1;
				calls.push(messages.map((message) => message.to[0]));
				if (call === 1) throw lmError(500, 'Internal error', { code: 'INTERNAL_ERROR' });
				if (call === 2) {
					throw lmError(409, 'Idempotency conflict', {
						code: 'IDEMPOTENCY_CONFLICT',
						conflicts: [{ index: 0, key: null, outcomeUnknown: true }]
					});
				}
				return accept(messages);
			}
		});
		expect(calls).toEqual([
			['user0@example.at', 'user1@example.at', 'user2@example.at'],
			['user0@example.at', 'user1@example.at', 'user2@example.at'],
			['user1@example.at', 'user2@example.at']
		]);
		expect(result).toMatchObject({ sent: 2, unknown: 1, failed: 0 });
		expect(row(0).status).toBe('PENDING');
	});

	it('bricht nach einem 409 auf einen Serverfehler ab, folgende Batches gehen nicht raus', async () => {
		let call = 0;
		/** @type {string[][]} */
		const calls = [];
		const result = await run({
			chunkSize: 2,
			recipients: recipients(4),
			retryDelays: [1],
			sleep: async () => {},
			sendBatch: async (messages) => {
				call += 1;
				calls.push(messages.map((message) => message.to[0]));
				if (call === 1) throw lmError(503, 'Unavailable', { code: 'SERVICE_UNAVAILABLE' });
				if (call === 2) {
					throw lmError(409, 'Idempotency conflict', {
						code: 'IDEMPOTENCY_CONFLICT',
						conflicts: [{ index: 0, key: null, outcomeUnknown: false }]
					});
				}
				return accept(messages);
			}
		});
		expect(calls).toEqual([
			['user0@example.at', 'user1@example.at'],
			['user0@example.at', 'user1@example.at'],
			['user1@example.at']
		]);
		expect(result).toMatchObject({ sent: 1, unknown: 1, failed: 2, retryable: 2 });
		expect(row(2)).toMatchObject({ status: 'FAILED', attempts: 0 });
		expect(row(2).error).toMatch(/^Nicht versucht: /);
	});

	it('bricht ab, wenn Lettermint selbst einen offenen Ausgang meldet', async () => {
		let call = 0;
		const result = await run({
			chunkSize: 2,
			recipients: recipients(4),
			sendBatch: async (messages) => {
				call += 1;
				if (call === 1) {
					throw lmError(409, 'Idempotency conflict', {
						code: 'IDEMPOTENCY_CONFLICT',
						conflicts: [{ index: 1, key: null, outcomeUnknown: true }]
					});
				}
				return accept(messages);
			}
		});
		expect(call).toBe(2);
		expect(result).toMatchObject({ sent: 1, unknown: 1, failed: 2 });
		expect(row(3).error).toMatch(/^Nicht versucht: /);
	});

	it('409 ohne Angaben: alle unklar, Rest nicht versucht', async () => {
		const sendBatch = vi.fn(async () => {
			throw lmError(409, 'Another request with the same idempotency key is being processed.');
		});
		const result = await run({ sendBatch });
		expect(sendBatch).toHaveBeenCalledTimes(1);
		expect(result).toMatchObject({ unknown: 2, failed: 3 });
	});

	it('bricht nach einem schweren Fehler ab und markiert den Rest, ohne ihn zu versuchen', async () => {
		const sendBatch = vi.fn(async () => {
			throw lmError(401, 'Unauthenticated.');
		});
		const result = await run({ sendBatch });
		expect(sendBatch).toHaveBeenCalledTimes(1);
		expect(result).toMatchObject({ sent: 0, failed: 5, retryable: 5 });
		expect(row(0)).toMatchObject({
			status: 'FAILED',
			attempts: 0,
			error: 'Lettermint 401: Unauthenticated.'
		});
		expect(row(4)).toMatchObject({
			status: 'FAILED',
			attempts: 0,
			error: 'Nicht versucht: Lettermint 401: Unauthenticated.'
		});
	});

	it('meldet, wenn sich der Status nicht speichern lässt, und versucht keine weiteren Batches', async () => {
		db.failUpdates = true;
		const sendBatch = vi.fn(accept);
		const result = await run({ sendBatch });
		expect(sendBatch).toHaveBeenCalledTimes(1);
		expect(result).toMatchObject({ sent: 0, failed: 0, unrecorded: 5 });
		expect(console.error).toHaveBeenCalledWith(
			'[verwaltung] BROADCAST STATUS NOT RECORDED',
			expect.stringContaining(BROADCAST_ID),
			expect.any(Error)
		);
	});

	it('rendert erst pro Batch, nie alle Mails auf einmal', async () => {
		const rendered = new Set();
		const list = recipients(5).map((recipient) => {
			const { firstName, ...rest } = recipient;
			return Object.defineProperty({ ...rest, firstName: '' }, 'firstName', {
				get() {
					rendered.add(recipient.id);
					return firstName;
				}
			});
		});
		/** @type {number[]} */
		const seen = [];
		await run({
			recipients: list,
			sendBatch: async (messages) => {
				seen.push(rendered.size);
				return accept(messages);
			}
		});
		expect(seen).toEqual([2, 4, 5]);
	});
});

describe('rundmail: ein batch', () => {
	/** @param {number} count */
	function items(count) {
		return Array.from({ length: count }, (_, index) => ({
			logId: `l${index}`,
			dedupeKey: `k${index}`,
			message: { from: 'a@b.at', to: [`r${index}@b.at`], subject: 'S', text: 'T' }
		}));
	}

	it('endet auch, wenn jede Mail abgelehnt wird', async () => {
		const sendBatch = vi.fn(async () => {
			throw lmError(422, 'Invalid recipient', { acceptedListed: true });
		});
		const { outcomes } = await sendChunk(items(20), sendBatch, { maxRejected: 3 });
		expect(sendBatch).toHaveBeenCalledTimes(3);
		expect(outcomes.slice(0, 3).map((outcome) => [outcome.status, outcome.attempted])).toEqual([
			['FAILED', 1],
			['FAILED', 1],
			['FAILED', 1]
		]);
		expect(outcomes.slice(3).every((outcome) => outcome.attempted === 0)).toBe(true);
		expect(outcomes[3].error).toBe('Nicht versucht: 3 Mails in diesem Batch abgelehnt.');
	});

	it('ordnet Konflikte auch über den Idempotency-Key zu', async () => {
		let call = 0;
		const { outcomes, abort } = await sendChunk(items(3), async (messages) => {
			call += 1;
			if (call === 1) {
				throw lmError(409, 'conflict', {
					code: 'IDEMPOTENCY_CONFLICT',
					conflicts: [{ index: null, key: 'k2', outcomeUnknown: false }]
				});
			}
			return messages.map((_, index) => ({ messageId: `m${index}`, status: 'pending' }));
		});
		expect(outcomes.map((outcome) => outcome.status)).toEqual(['SENT', 'SENT', 'UNKNOWN']);
		expect(abort).toBeNull();
	});

	it('eigene Fehler gelten nicht als unklar und verraten nichts', async () => {
		const { outcomes, abort } = await sendChunk(items(2), async () => {
			throw new Error('secret stack');
		});
		expect(outcomes.every((outcome) => outcome.status === 'FAILED')).toBe(true);
		expect(outcomes[0].error).toBe('Interner Fehler beim Versand.');
		expect(abort).toBe('Interner Fehler beim Versand.');
	});

	it('teilt Fehler ein', () => {
		expect(broadcastErrorMessage(new Error('secret'))).toBe('Interner Fehler beim Versand.');
		expect(isFatalSendError(new LettermintError('x', { status: 422 }))).toBe(false);
		expect(isFatalSendError(new LettermintError('x', { status: 413 }))).toBe(false);
		expect(isFatalSendError(new LettermintError('x', { status: 401 }))).toBe(true);
		expect(isFatalSendError(new LettermintError('x', { status: 429 }))).toBe(true);
		expect(isFatalSendError(new Error('x'))).toBe(true);
		expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
	});
});

describe('rundmail: plan und inhalt', () => {
	it('plant neue, erneute und übersprungene Zeilen', () => {
		const plan = planBroadcast(
			['a', 'b', 'c', 'd', 'e', 'f'],
			[
				{ dedupeKey: 'b', status: 'SENT', attempts: 1 },
				{ dedupeKey: 'c', status: 'FAILED', attempts: 1 },
				{ dedupeKey: 'd', status: 'FAILED', attempts: 3 },
				{ dedupeKey: 'e', status: 'PENDING', attempts: 1 },
				{ dedupeKey: 'f', status: 'FAILED', attempts: 0 }
			],
			{ retry: false }
		);
		expect(plan).toEqual({
			insert: ['a'],
			notIncluded: 0,
			claim: ['c', 'f'],
			alreadySent: 1,
			inProgress: 1,
			exhausted: 1
		});
	});

	it('nimmt bei einem erneuten Versuch keine neuen Empfänger dazu', () => {
		const plan = planBroadcast(
			['a', 'b', 'c'],
			[
				{ dedupeKey: 'b', status: 'SENT', attempts: 1 },
				{ dedupeKey: 'c', status: 'FAILED', attempts: 1 }
			],
			{ retry: true }
		);
		expect(plan).toEqual({
			insert: [],
			notIncluded: 1,
			claim: ['c'],
			alreadySent: 1,
			inProgress: 0,
			exhausted: 0
		});
	});

	it('beschreibt denselben Inhalt unter anderer ID', () => {
		expect(describeDuplicate([])).toBeNull();
		const one = describeDuplicate([
			{ broadcastId: 'a', createdAt: new Date('2026-12-01T09:05:00Z'), total: 1200 }
		]);
		expect(one).toMatchObject({ recipients: 1200, broadcasts: 1, at: '2026-12-01T09:05:00.000Z' });
		expect(one?.message).toMatch(
			/^Eine Rundmail mit genau diesem Inhalt ging am .+ an 1\.200 Empfänger raus\./
		);
		const two = describeDuplicate([
			{ broadcastId: 'a', createdAt: new Date('2026-12-01T09:05:00Z'), total: 3 },
			{ broadcastId: 'b', createdAt: new Date('2026-12-01T11:00:00Z'), total: 2 }
		]);
		expect(two).toMatchObject({ recipients: 5, broadcasts: 2, at: '2026-12-01T11:00:00.000Z' });
		expect(two?.message).toContain('2-mal, zuletzt am');
		const planned = describeDuplicate(
			[
				{
					broadcastId: 'a',
					createdAt: new Date('2026-12-01T09:05:00Z'),
					total: 40,
					scheduledAt: new Date('2026-12-24T08:00:00Z')
				}
			],
			Date.parse('2026-12-05T10:00:00Z')
		);
		expect(planned?.message).toMatch(
			/^Eine Rundmail mit genau diesem Inhalt wurde am .+ an 40 Empfänger an Lettermint übergeben und ist für 24\. Dezember 2026, 09:00 geplant\./
		);
		// Nach dem Zeitpunkt wieder wie verschickt.
		expect(
			describeDuplicate(
				[
					{
						broadcastId: 'a',
						createdAt: new Date('2026-12-01T09:05:00Z'),
						total: 40,
						scheduledAt: new Date('2026-12-01T10:00:00Z')
					}
				],
				Date.parse('2026-12-01T12:00:00Z')
			)?.message
		).toContain('raus.');
	});

	it('Fingerabdruck hängt an Format, Betreff und Inhalt', () => {
		const base = broadcastContentHash(CONTENT);
		expect(base).toMatch(/^[0-9a-f]{64}$/);
		expect(broadcastContentHash({ ...CONTENT })).toBe(base);
		expect(broadcastContentHash({ ...CONTENT, mode: 'html' })).not.toBe(base);
		expect(broadcastContentHash({ ...CONTENT, subject: 'Hallo' })).not.toBe(base);
		expect(broadcastContentHash({ ...CONTENT, body: 'Hallo {{firstName}}!' })).not.toBe(base);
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
		expect(
			buildMessage(mail, 'a@b.at', CONFIG, { scheduledAt: '2026-12-24T08:00:00.000Z' }).scheduled_at
		).toBe('2026-12-24T08:00:00.000Z');
		expect(buildMessage(mail, 'a@b.at', CONFIG, { scheduledAt: null })).not.toHaveProperty(
			'scheduled_at'
		);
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
