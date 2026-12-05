import { describe, expect, it, vi } from 'vitest';
import {
	LettermintError,
	createLettermintClient,
	isUnknownOutcome,
	parseErrorResponse,
	parseRetryAfter
} from './lettermint.js';

const TOKEN = 'lm_secret_token_123';

/**
 * @param {number} status
 * @param {unknown} body
 * @param {Record<string, string>} [headers]
 */
function reply(status, body, headers = {}) {
	return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json', ...headers }
	});
}

/** @param {number} [count] */
function messages(count = 2) {
	return Array.from({ length: count }, (_, index) => ({
		from: 'Konta <hallo@konta.at>',
		to: [`user${index}@example.at`],
		subject: 'Hallo',
		route: 'broadcast',
		text: 'Hallo Welt',
		idempotency_key: `broadcast:b:${index}`
	}));
}

describe('lettermint', () => {
	it('schickt einen Batch mit Token im Header und liest die Message-IDs', async () => {
		const fetch = vi.fn(async () =>
			reply(202, [
				{ message_id: 'm1', status: 'pending' },
				{ message_id: 'm2', status: 'pending' }
			])
		);
		const client = createLettermintClient({ token: TOKEN, fetch });
		const results = await client.sendBatch(messages());
		expect(results).toEqual([
			{ messageId: 'm1', status: 'pending', scheduledAt: null },
			{ messageId: 'm2', status: 'pending', scheduledAt: null }
		]);
		const [url, init] = /** @type {any} */ (fetch.mock.calls[0]);
		expect(url).toBe('https://api.lettermint.co/v1/send/batch');
		expect(init.method).toBe('POST');
		expect(init.headers['x-lettermint-token']).toBe(TOKEN);
		expect(init.headers['content-type']).toBe('application/json');
		expect(init.signal).toBeInstanceOf(AbortSignal);
		expect(JSON.parse(init.body)).toHaveLength(2);
	});

	it('schickt scheduled_at pro Mail mit und nimmt „scheduled“ als angenommen', async () => {
		const at = '2026-12-24T08:00:00.000Z';
		const fetch = vi.fn(async () =>
			reply(202, [
				{ message_id: 'm1', status: 'scheduled', scheduled_at: '2026-12-24T08:00:00+00:00' },
				{ message_id: 'm2', status: 'scheduled', scheduled_at: '2026-12-24T08:00:00+00:00' }
			])
		);
		const client = createLettermintClient({ token: TOKEN, fetch });
		const results = await client.sendBatch(
			messages().map((message) => ({ ...message, scheduled_at: at }))
		);
		expect(results).toEqual([
			{ messageId: 'm1', status: 'scheduled', scheduledAt: '2026-12-24T08:00:00+00:00' },
			{ messageId: 'm2', status: 'scheduled', scheduledAt: '2026-12-24T08:00:00+00:00' }
		]);
		const [, init] = /** @type {any} */ (fetch.mock.calls[0]);
		const body = JSON.parse(init.body);
		expect(body.map((/** @type {any} */ item) => item.scheduled_at)).toEqual([at, at]);
		expect(body[0].idempotency_key).toBe('broadcast:b:0');
	});

	it('Einzelversand setzt den Idempotency-Key als Header', async () => {
		const fetch = vi.fn(async () => reply(202, { message_id: 'm1', status: 'pending' }));
		const client = createLettermintClient({ token: TOKEN, fetch });
		const [message] = messages(1);
		expect(await client.send(message, { idempotencyKey: 'test:1' })).toEqual({
			messageId: 'm1',
			status: 'pending',
			scheduledAt: null
		});
		const [url, init] = /** @type {any} */ (fetch.mock.calls[0]);
		expect(url).toBe('https://api.lettermint.co/v1/send');
		expect(init.headers['Idempotency-Key']).toBe('test:1');
	});

	it('wiederholt 429 nach Retry-After, begrenzt', async () => {
		const sleep = vi.fn(async () => {});
		const fetch = vi
			.fn()
			.mockResolvedValueOnce(
				reply(
					429,
					{ error: { code: 'RATE_LIMITED', message: 'Slow down' } },
					{ 'retry-after': '3' }
				)
			)
			.mockResolvedValueOnce(reply(202, [{ message_id: 'm1', status: 'pending' }]));
		const client = createLettermintClient({ token: TOKEN, fetch, sleep });
		expect(await client.sendBatch(messages(1))).toHaveLength(1);
		expect(sleep).toHaveBeenCalledWith(3000);

		const always429 = vi.fn(async () =>
			reply(
				429,
				{ error: { code: 'RATE_LIMITED', message: 'Slow down' } },
				{ 'retry-after': '999' }
			)
		);
		const limited = createLettermintClient({
			token: TOKEN,
			fetch: always429,
			sleep,
			maxRetries: 2
		});
		await expect(limited.sendBatch(messages(1))).rejects.toMatchObject({
			status: 429,
			code: 'RATE_LIMITED'
		});
		expect(always429).toHaveBeenCalledTimes(3);
		// Höchstens 30 Sekunden warten, egal was der Server sagt.
		expect(sleep).toHaveBeenLastCalledWith(30_000);
	});

	it('liefert bei Teilannahme die schon angenommenen Mails', async () => {
		const fetch = vi.fn(async () =>
			reply(422, {
				error: {
					code: 'VALIDATION_ERROR',
					message: 'Invalid recipient',
					details: { accepted: [{ index: 0, message_id: 'm1' }, { index: 'x' }] }
				}
			})
		);
		const client = createLettermintClient({ token: TOKEN, fetch });
		const error = await client.sendBatch(messages()).catch((err) => err);
		expect(error).toBeInstanceOf(LettermintError);
		expect(error.status).toBe(422);
		expect(error.accepted).toEqual([{ index: 0, messageId: 'm1' }]);
		expect(error.message).toBe('Lettermint 422 VALIDATION_ERROR: Invalid recipient');
	});

	it('versteht alle drei Fehlerformen und verrät kein Token', () => {
		expect(parseErrorResponse(401, { message: 'Unauthenticated.' }).message).toBe(
			'Lettermint 401: Unauthenticated.'
		);
		const validation = parseErrorResponse(422, {
			message: 'The given data was invalid.',
			errors: { '0.to': ['The to field is required.'] }
		});
		expect(validation.message).toBe(
			'Lettermint 422: The given data was invalid.: 0.to: The to field is required.'
		);
		expect(validation.fields).toEqual({ '0.to': ['The to field is required.'] });
		expect(parseErrorResponse(502, '<html>Bad gateway</html>').message).toBe(
			'Lettermint 502: HTTP 502'
		);
		expect(parseErrorResponse(500, 'x'.repeat(1000)).message.length).toBeLessThanOrEqual(300);
	});

	it('Netzwerkfehler und Zeitüberschreitung ohne Token in der Meldung', async () => {
		const fetch = vi.fn(async () => {
			throw new TypeError(`fetch failed for ${TOKEN}`);
		});
		const client = createLettermintClient({ token: TOKEN, fetch });
		const error = await client.sendBatch(messages()).catch((err) => err);
		expect(error).toBeInstanceOf(LettermintError);
		expect(error.status).toBe(0);
		expect(error.message).not.toContain(TOKEN);

		const timeout = vi.fn(async () => {
			throw new DOMException('timed out', 'TimeoutError');
		});
		const slow = createLettermintClient({ token: TOKEN, fetch: timeout });
		await expect(slow.sendBatch(messages())).rejects.toMatchObject({ code: 'TIMEOUT' });
	});

	it('lehnt unerwartete Antworten und zu große Batches ab', async () => {
		const fetch = vi.fn(async () => reply(202, [{ message_id: 'm1', status: 'pending' }]));
		const client = createLettermintClient({ token: TOKEN, fetch });
		await expect(client.sendBatch(messages(2))).rejects.toMatchObject({
			code: 'UNEXPECTED_RESPONSE'
		});
		await expect(client.sendBatch(messages(501))).rejects.toThrow('Höchstens 500');
		expect(await client.sendBatch([])).toEqual([]);
		expect(() => createLettermintClient({ token: '' })).toThrow();
	});

	it('liest Retry-After als Sekunden oder Datum', () => {
		const now = Date.parse('2026-12-02T12:00:00Z');
		expect(parseRetryAfter('5', now)).toBe(5);
		expect(parseRetryAfter('Wed, 02 Dec 2026 12:00:10 GMT', now)).toBe(10);
		expect(parseRetryAfter('quatsch', now)).toBeNull();
		expect(parseRetryAfter(null, now)).toBeNull();
	});

	it('liest Konflikte und ob angenommene Mails gelistet sind', () => {
		const conflict = parseErrorResponse(409, {
			error: {
				code: 'IDEMPOTENCY_CONFLICT',
				message: 'Idempotency conflict',
				details: {
					conflicts: [
						{ index: 1, idempotency_key: 'k1', outcome_unknown: true },
						{ idempotency_key: 'k3' },
						{ foo: 'bar' }
					]
				}
			}
		});
		expect(conflict.conflicts).toEqual([
			{ index: 1, key: 'k1', outcomeUnknown: true },
			{ index: null, key: 'k3', outcomeUnknown: false }
		]);
		expect(parseErrorResponse(409, { message: 'busy' }).conflicts).toBeNull();

		const listed = parseErrorResponse(422, {
			error: { code: 'VALIDATION_ERROR', message: 'x', details: { accepted: [] } }
		});
		expect(listed.acceptedListed).toBe(true);
		expect(parseErrorResponse(422, { message: 'x' }).acceptedListed).toBe(false);
	});

	it('erkennt offene Ausgänge', () => {
		expect(isUnknownOutcome(new LettermintError('x', { status: 0, code: 'TIMEOUT' }))).toBe(true);
		expect(isUnknownOutcome(new LettermintError('x', { status: 502 }))).toBe(true);
		expect(
			isUnknownOutcome(new LettermintError('x', { status: 202, code: 'UNEXPECTED_RESPONSE' }))
		).toBe(true);
		expect(isUnknownOutcome(new LettermintError('x', { status: 422 }))).toBe(false);
		expect(isUnknownOutcome(new LettermintError('x', { status: 409 }))).toBe(false);
		expect(isUnknownOutcome(new Error('x'))).toBe(false);
	});
});
