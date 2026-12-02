/**
 * Inhalt einer Rundmail pro Empfänger rendern. Reine Funktionen, die die
 * Vorschau im Browser und der Versand auf dem Server teilen, damit die
 * Vorschau genau das zeigt, was rausgeht.
 *
 * Lettermint hat keine Vorlagen auf dem Server: wir setzen die Platzhalter
 * selbst ein und schicken pro Empfänger eine eigene Nachricht. Den
 * Abmeldelink hängt die Broadcast-Route von Lettermint an.
 */

export const BROADCAST_MODES = /** @type {const} */ (['html', 'text']);

/** @typedef {(typeof BROADCAST_MODES)[number]} BroadcastMode */

/** Höchstlänge Betreff (Lettermint erlaubt 998, wir bleiben weit darunter). */
export const MAX_SUBJECT_LENGTH = 200;
/** Höchstlänge des Inhalts in Zeichen. */
export const MAX_BODY_LENGTH = 100_000;

/** Platzhalter, die pro Empfänger ersetzt werden. */
export const PLACEHOLDERS = /** @type {const} */ ([
	{ key: 'firstName', label: 'Vorname' },
	{ key: 'lastName', label: 'Nachname' },
	{ key: 'companyName', label: 'Unternehmen' }
]);

/** @typedef {(typeof PLACEHOLDERS)[number]['key']} PlaceholderKey */

/**
 * @typedef {Object} BroadcastContent
 * @property {string} subject
 * @property {BroadcastMode} mode
 * @property {string} body
 */

/**
 * @typedef {Object} RecipientVars
 * @property {string} firstName
 * @property {string} lastName
 * @property {string | null} companyName
 */

/**
 * @typedef {Object} RenderedMail
 * @property {string} subject
 * @property {string} html
 * @property {string} text
 */

const PLACEHOLDER_PATTERN = /\{\{\s*([A-Za-z_]+)\s*\}\}/g;
// Steuerzeichen außer Tab und Zeilenumbrüchen.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/**
 * @param {string} value
 * @returns {string}
 */
export function escapeHtml(value) {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

/**
 * Platzhalter im Text, die wir nicht kennen (Tippfehler).
 *
 * @param {string} template
 * @returns {string[]}
 */
export function unknownPlaceholders(template) {
	const known = PLACEHOLDERS.map((entry) => /** @type {string} */ (entry.key));
	const unknown = new Set();
	for (const match of template.matchAll(PLACEHOLDER_PATTERN)) {
		if (!known.includes(match[1])) unknown.add(match[0]);
	}
	return [...unknown];
}

/**
 * Ersetzt `{{firstName}}`, `{{lastName}}` und `{{companyName}}`.
 *
 * @param {string} template
 * @param {RecipientVars} vars
 * @param {(value: string) => string} [encode] z. B. `escapeHtml` für HTML
 * @returns {string}
 */
export function fillPlaceholders(template, vars, encode = (value) => value) {
	return template.replace(PLACEHOLDER_PATTERN, (match, key) => {
		if (key !== 'firstName' && key !== 'lastName' && key !== 'companyName') return match;
		// Zeilenumbrüche in Namen hätten im Betreff nichts verloren.
		const value = String(vars[/** @type {PlaceholderKey} */ (key)] ?? '').replace(/\s+/g, ' ');
		return encode(value.trim());
	});
}

/**
 * Verlinkt http(s)-Adressen in bereits escaptem Text.
 *
 * @param {string} escaped
 * @returns {string}
 */
function autolink(escaped) {
	return escaped.replace(/https?:\/\/[^\s<>"]+/g, (url) => {
		const trailing = /[.,;:!?)]+$/.exec(url)?.[0] ?? '';
		const href = trailing ? url.slice(0, -trailing.length) : url;
		return `<a href="${href}" style="color:#5b2da8">${href}</a>${trailing}`;
	});
}

/**
 * Einfaches, mailtaugliches HTML-Gerüst.
 *
 * @param {string} inner
 * @param {string} title
 * @returns {string}
 */
function wrapDocument(inner, title) {
	return `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
</head>
<body style="margin:0;padding:24px 16px;background:#ffffff;color:#0d0d0d;font-family:'Albert Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;font-size:16px;line-height:1.6">
<div style="max-width:560px;margin:0 auto">
${inner}
</div>
</body>
</html>`;
}

/**
 * HTML aus reinem Text: alles escapt, Absätze bei Leerzeilen, Zeilenumbrüche
 * als `<br>`, Adressen verlinkt.
 *
 * @param {string} text
 * @param {string} [title]
 * @returns {string}
 */
export function textToHtml(text, title = '') {
	const paragraphs = text
		.replace(/\r\n?/g, '\n')
		.split(/\n\s*\n/)
		.map((paragraph) => paragraph.trim())
		.filter(Boolean)
		.map(
			(paragraph) =>
				`<p style="margin:0 0 16px">${autolink(escapeHtml(paragraph)).replace(/\n/g, '<br>\n')}</p>`
		);
	return wrapDocument(paragraphs.join('\n'), title);
}

/** @type {Record<string, string>} */
const NAMED_ENTITIES = {
	amp: '&',
	lt: '<',
	gt: '>',
	quot: '"',
	apos: "'",
	nbsp: ' ',
	auml: 'ä',
	ouml: 'ö',
	uuml: 'ü',
	Auml: 'Ä',
	Ouml: 'Ö',
	Uuml: 'Ü',
	szlig: 'ß',
	euro: '€',
	hellip: '…',
	bdquo: '„',
	ldquo: '“',
	rdquo: '”',
	copy: '©'
};

/**
 * @param {string} value
 * @returns {string}
 */
function decodeEntities(value) {
	return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
		if (entity[0] === '#') {
			const code =
				entity[1] === 'x' || entity[1] === 'X'
					? parseInt(entity.slice(2), 16)
					: parseInt(entity.slice(1), 10);
			return Number.isFinite(code) && code > 0 && code <= 0x10ffff
				? String.fromCodePoint(code)
				: match;
		}
		return NAMED_ENTITIES[entity] ?? match;
	});
}

/**
 * Text-Fassung einer HTML-Mail. Keine vollständige HTML-Umwandlung, aber gut
 * genug für den Text-Teil: Absätze, Umbrüche, Listen und Links bleiben
 * lesbar.
 *
 * @param {string} html
 * @returns {string}
 */
export function htmlToText(html) {
	const text = html
		.replace(/<!--[\s\S]*?-->/g, '')
		.replace(/<(head|style|script|title)\b[\s\S]*?<\/\1\s*>/gi, '')
		.replace(
			/<a\b[^>]*?\bhref\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a\s*>/gi,
			(_match, _quote, href, label) => {
				const inner = label.replace(/<[^>]*>/g, '').trim();
				const url = decodeEntities(href.trim());
				if (!/^(https?:|mailto:)/i.test(url)) return inner;
				const shown = url.replace(/^mailto:/i, '');
				return !inner || decodeEntities(inner) === shown ? shown : `${inner} (${shown})`;
			}
		)
		.replace(/<br\s*\/?>/gi, '\n')
		.replace(/<li\b[^>]*>/gi, '\n- ')
		.replace(/<\/(p|div|h[1-6]|tr|table|ul|ol|blockquote|section)\s*>/gi, '\n\n')
		.replace(/<\/li\s*>/gi, '')
		.replace(/<[^>]*>/g, '');
	return decodeEntities(text)
		.replace(/\u00a0/g, ' ')
		.split('\n')
		.map((line) => line.replace(/[ \t]+/g, ' ').trim())
		.join('\n')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
}

/**
 * Eine Mail für einen Empfänger.
 *
 * @param {BroadcastContent} content
 * @param {RecipientVars} vars
 * @returns {RenderedMail}
 */
export function renderBroadcast(content, vars) {
	const subject = fillPlaceholders(content.subject, vars).replace(/\s+/g, ' ').trim();
	if (content.mode === 'text') {
		const text = fillPlaceholders(content.body, vars).replace(/\r\n?/g, '\n').trim();
		return { subject, text, html: textToHtml(text, subject) };
	}
	const filled = fillPlaceholders(content.body, vars, escapeHtml);
	const html = /<html[\s>]/i.test(filled) ? filled : wrapDocument(filled, subject);
	return { subject, html, text: htmlToText(filled) };
}

/**
 * Prüft Betreff, Modus und Inhalt. Gilt auf dem Server als harte Grenze, im
 * Browser nur als Hinweis.
 *
 * @param {{ subject: unknown, mode: unknown, body: unknown }} input
 * @returns {{ ok: true, content: BroadcastContent } | { ok: false, error: string }}
 */
export function validateContent(input) {
	const subject = typeof input.subject === 'string' ? input.subject.trim() : '';
	const body = typeof input.body === 'string' ? input.body.replace(/\r\n?/g, '\n') : '';
	const mode = BROADCAST_MODES.find((value) => value === input.mode);

	if (!mode) return { ok: false, error: 'Unbekanntes Format.' };
	if (!subject) return { ok: false, error: 'Der Betreff fehlt.' };
	if (subject.length > MAX_SUBJECT_LENGTH) {
		return { ok: false, error: `Der Betreff ist länger als ${MAX_SUBJECT_LENGTH} Zeichen.` };
	}
	if (/[\r\n]/.test(subject) || CONTROL_CHARS.test(subject)) {
		return { ok: false, error: 'Der Betreff enthält ungültige Zeichen.' };
	}
	if (body.trim().length < 3) return { ok: false, error: 'Der Inhalt fehlt.' };
	if (body.length > MAX_BODY_LENGTH) {
		return {
			ok: false,
			error: `Der Inhalt ist länger als ${MAX_BODY_LENGTH.toLocaleString('de-AT')} Zeichen.`
		};
	}
	if (CONTROL_CHARS.test(body))
		return { ok: false, error: 'Der Inhalt enthält ungültige Zeichen.' };
	const unknown = unknownPlaceholders(`${subject}\n${body}`);
	if (unknown.length > 0) {
		return { ok: false, error: `Unbekannter Platzhalter: ${unknown.join(', ')}` };
	}
	return { ok: true, content: { subject, mode, body } };
}
