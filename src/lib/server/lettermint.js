/**
 * Kleiner Client für die Sending-API von Lettermint
 * (https://api.lettermint.co/v1), nur was /rundmail braucht.
 *
 * - `POST /send` für eine Mail (Testmail), `POST /send/batch` für bis zu 500.
 * - Batch: Lettermint nimmt Mails der Reihe nach an und rollt nichts zurück.
 *   Scheitert eine, stehen die schon angenommenen im Fehler unter
 *   `details.accepted` (Index und `message_id`). Jede Mail trägt einen
 *   eigenen `idempotency_key`, ein erneuter Versuch schickt also nichts
 *   doppelt.
 * - 429 wird mit `Retry-After` begrenzt wiederholt.
 * - Das Token steht nur im Header, nie in Fehlern oder Logs.
 */

export const LETTERMINT_API_URL = 'https://api.lettermint.co/v1';
/** Obergrenze der API pro Batch. */
export const MAX_BATCH_SIZE = 500;

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RETRIES = 3;
const MAX_RETRY_WAIT_SECONDS = 30;

/**
 * @typedef {Object} LettermintMessage
 * @property {string} from
 * @property {string[]} to
 * @property {string} subject
 * @property {string} [route]
 * @property {string} [html]
 * @property {string} [text]
 * @property {string[]} [reply_to]
 * @property {Record<string, string>} [metadata]
 * @property {{ name: string, value: string }[]} [tags]
 * @property {string} [idempotency_key] nur im Batch, pro Mail
 */

/**
 * @typedef {Object} SendResult
 * @property {string} messageId
 * @property {string} status `pending` oder `scheduled`
 */

/**
 * @typedef {Object} AcceptedItem
 * @property {number} index Position im Batch
 * @property {string} messageId
 */

/** Fehler der API, mit einer Meldung ohne Geheimnisse. */
export class LettermintError extends Error {
	/**
	 * @param {string} message
	 * @param {{ status?: number, code?: string | null, accepted?: AcceptedItem[], retryAfter?: number | null, fields?: Record<string, string[]> }} [info]
	 */
	constructor(message, info = {}) {
		super(message);
		this.name = 'LettermintError';
		/** HTTP-Status, 0 bei Netzwerkfehler oder Zeitüberschreitung. */
		this.status = info.status ?? 0;
		this.code = info.code ?? null;
		/** Im Batch schon angenommene Mails (vor dem Fehler). */
		this.accepted = info.accepted ?? [];
		this.retryAfter = info.retryAfter ?? null;
		this.fields = info.fields ?? {};
	}
}

/**
 * Sekunden aus `Retry-After` (Zahl oder HTTP-Datum).
 *
 * @param {string | null} header
 * @param {number} [now]
 * @returns {number | null}
 */
export function parseRetryAfter(header, now = Date.now()) {
	if (!header) return null;
	const trimmed = header.trim();
	if (/^\d+$/.test(trimmed)) return Number(trimmed);
	const date = Date.parse(trimmed);
	if (Number.isNaN(date)) return null;
	return Math.max(0, Math.ceil((date - now) / 1000));
}

/**
 * @param {unknown} value
 * @returns {AcceptedItem[]}
 */
function parseAccepted(value) {
	if (!Array.isArray(value)) return [];
	return value.flatMap((item) => {
		const index = Number(item?.index);
		const messageId = item?.message_id;
		return Number.isInteger(index) && typeof messageId === 'string' && messageId
			? [{ index, messageId }]
			: [];
	});
}

/**
 * Kürzt Texte aus der API, damit nichts Riesiges in Datenbank oder UI landet.
 *
 * @param {string} value
 * @param {number} [max]
 */
function clip(value, max = 300) {
	const clean = value.replace(/\s+/g, ' ').trim();
	return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/**
 * Baut aus einer Fehlerantwort einen `LettermintError`. Die API kennt drei
 * Formen: `{ error: { code, message, details } }`, `{ message }` und
 * `{ message, errors: { feld: [meldung] } }`.
 *
 * @param {number} status
 * @param {unknown} body geparstes JSON oder Rohtext
 * @param {string | null} [retryAfterHeader]
 * @returns {LettermintError}
 */
export function parseErrorResponse(status, body, retryAfterHeader = null) {
	const retryAfter = parseRetryAfter(retryAfterHeader);
	/** @type {any} */
	const data = body && typeof body === 'object' ? body : {};
	const structured = data.error && typeof data.error === 'object' ? data.error : null;

	const code = typeof structured?.code === 'string' ? structured.code : null;
	let message =
		typeof structured?.message === 'string'
			? structured.message
			: typeof data.message === 'string'
				? data.message
				: typeof data.error === 'string'
					? data.error
					: typeof body === 'string' && body.trim() && !body.trim().startsWith('<')
						? body
						: '';

	/** @type {Record<string, string[]>} */
	const fields = {};
	if (data.errors && typeof data.errors === 'object') {
		for (const [field, messages] of Object.entries(data.errors)) {
			fields[field] = (Array.isArray(messages) ? messages : [messages]).map(String);
		}
		const first = Object.entries(fields)[0];
		if (first) message = `${message ? `${message}: ` : ''}${first[0]}: ${first[1].join(', ')}`;
	}

	if (!message) message = `HTTP ${status}`;
	const prefix = code ? `${status} ${code}` : String(status);
	return new LettermintError(clip(`Lettermint ${prefix}: ${message}`), {
		status,
		code,
		accepted: parseAccepted(structured?.details?.accepted),
		retryAfter,
		fields
	});
}

/**
 * @param {unknown} item
 * @returns {SendResult | null}
 */
function parseSendResult(item) {
	/** @type {any} */
	const data = item;
	if (!data || typeof data.message_id !== 'string' || !data.message_id) return null;
	return { messageId: data.message_id, status: String(data.status ?? 'pending') };
}

/**
 * @typedef {Object} ClientOptions
 * @property {string} token Projekt-Token (`x-lettermint-token`)
 * @property {string} [baseUrl]
 * @property {typeof fetch} [fetch]
 * @property {number} [timeoutMs] pro Anfrage
 * @property {number} [maxRetries] Wiederholungen bei 429
 * @property {(ms: number) => Promise<void>} [sleep]
 */

/**
 * @param {ClientOptions} options
 */
export function createLettermintClient({
	token,
	baseUrl = LETTERMINT_API_URL,
	fetch: fetchImpl = globalThis.fetch,
	timeoutMs = DEFAULT_TIMEOUT_MS,
	maxRetries = DEFAULT_MAX_RETRIES,
	sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
}) {
	if (!token) throw new Error('Lettermint-Token fehlt.');
	const base = baseUrl.replace(/\/+$/, '');

	/**
	 * @param {string} path
	 * @param {unknown} payload
	 * @param {Record<string, string>} [extraHeaders]
	 * @returns {Promise<unknown>}
	 */
	async function post(path, payload, extraHeaders = {}) {
		const body = JSON.stringify(payload);
		for (let attempt = 0; ; attempt += 1) {
			/** @type {Response} */
			let response;
			try {
				response = await fetchImpl(`${base}${path}`, {
					method: 'POST',
					headers: {
						'content-type': 'application/json',
						accept: 'application/json',
						'x-lettermint-token': token,
						...extraHeaders
					},
					body,
					signal: AbortSignal.timeout(timeoutMs)
				});
			} catch (error) {
				const timeout =
					error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
				throw new LettermintError(
					timeout
						? 'Lettermint antwortet nicht (Zeitüberschreitung). Ob Mails angenommen wurden, ist unklar.'
						: 'Lettermint ist nicht erreichbar.',
					{ status: 0, code: timeout ? 'TIMEOUT' : 'NETWORK' }
				);
			}

			const raw = await response.text().catch(() => '');
			/** @type {unknown} */
			let data = raw;
			try {
				data = raw ? JSON.parse(raw) : null;
			} catch {
				// Kein JSON (Proxy-Fehlerseite o. Ä.): Rohtext bleibt.
			}

			if (response.ok) return data;

			const error = parseErrorResponse(response.status, data, response.headers.get('retry-after'));
			if (response.status === 429 && attempt < maxRetries) {
				const wait = Math.min(error.retryAfter ?? 2 ** attempt, MAX_RETRY_WAIT_SECONDS);
				await sleep(Math.max(wait, 1) * 1000);
				continue;
			}
			throw error;
		}
	}

	return {
		/**
		 * Eine Mail. `idempotencyKey` landet im Header `Idempotency-Key`.
		 *
		 * @param {LettermintMessage} message
		 * @param {{ idempotencyKey?: string }} [options]
		 * @returns {Promise<SendResult>}
		 */
		async send(message, { idempotencyKey } = {}) {
			const data = await post(
				'/send',
				message,
				idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}
			);
			const result = parseSendResult(data);
			if (!result) throw new LettermintError('Lettermint hat keine Message-ID geliefert.');
			return result;
		},

		/**
		 * Bis zu 500 Mails. Ergebnis in derselben Reihenfolge wie `messages`.
		 *
		 * @param {LettermintMessage[]} messages
		 * @returns {Promise<SendResult[]>}
		 */
		async sendBatch(messages) {
			if (messages.length === 0) return [];
			if (messages.length > MAX_BATCH_SIZE) {
				throw new Error(`Höchstens ${MAX_BATCH_SIZE} Mails pro Batch.`);
			}
			const data = await post('/send/batch', messages);
			const results = Array.isArray(data) ? data.map(parseSendResult) : [];
			if (results.length !== messages.length || results.some((result) => !result)) {
				throw new LettermintError(
					'Lettermint hat eine unerwartete Antwort geliefert. Ob Mails angenommen wurden, ist unklar.',
					{ status: 202, code: 'UNEXPECTED_RESPONSE' }
				);
			}
			return /** @type {SendResult[]} */ (results);
		}
	};
}

/** @typedef {ReturnType<typeof createLettermintClient>} LettermintClient */
