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

// Leerzeichen und Tabs in den Klammern sind erlaubt (`{{ firstName }}`),
// Zeilenumbrüche nicht: das bleibt Text.
const PLACEHOLDER_PATTERN = /\{\{[ \t]*([A-Za-z_]+)[ \t]*\}\}/g;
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

const PLAIN_ASCII = /^[A-Za-z0-9]$/;
const LETTER_OR_DIGIT = /^[\p{L}\p{N}\p{M}]$/u;

/**
 * Wert eines Platzhalters für HTML. Strenger als `escapeHtml`: alles außer
 * Buchstaben und Ziffern (auch Umlaute und andere Schriften bleiben lesbar)
 * wird zur numerischen Zeichenreferenz, also auch Leerraum, `=`, Backtick
 * und alle Satzzeichen. Im Text sieht das gleich aus, in einem Attribut
 * (auch ohne Anführungszeichen) bleibt der Wert ein einziger Wert. Zweite
 * Schutzschicht neben `hasPlaceholderInTag`.
 *
 * @param {string} value
 * @returns {string}
 */
export function encodePlaceholderValue(value) {
	let out = '';
	for (const char of value) {
		const code = /** @type {number} */ (char.codePointAt(0));
		if (code < 128 ? PLAIN_ASCII.test(char) : LETTER_OR_DIGIT.test(char)) out += char;
		else out += `&#${code};`;
	}
	return out;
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

// Adressen enden vor Leerraum, spitzen Klammern und Anführungszeichen (auch
// typografischen), damit „https://konta.at/x“ oder <https://konta.at/x> nicht
// das Zeichen danach in den Link ziehen.
const URL_PATTERN = /https?:\/\/[^\s<>"'“”„‚‘’]+/g;
const TRAILING_PUNCTUATION = '.,;:!?';

/**
 * Satzzeichen am Ende gehören nicht zur Adresse. Eine schließende Klammer
 * nur dann, wenn in der Adresse keine offene dazu steht.
 *
 * @param {string} url
 * @returns {string}
 */
function trimUrl(url) {
	let end = url.length;
	let open = 0;
	for (let index = 0; index < end; index += 1) {
		if (url[index] === '(') open += 1;
		else if (url[index] === ')') open -= 1;
	}
	while (end > 0) {
		const char = url[end - 1];
		if (TRAILING_PUNCTUATION.includes(char)) {
			end -= 1;
		} else if (char === ')' && open < 0) {
			open += 1;
			end -= 1;
		} else {
			break;
		}
	}
	return url.slice(0, end);
}

/**
 * Escapt reinen Text und verlinkt darin http(s)-Adressen. Die Adressen werden
 * im Rohtext gesucht, Text und Adresse dann getrennt escapt.
 *
 * @param {string} text
 * @returns {string}
 */
export function linkify(text) {
	let html = '';
	let last = 0;
	for (const match of text.matchAll(URL_PATTERN)) {
		const url = trimUrl(match[0]);
		if (!/^https?:\/\/./.test(url)) continue;
		const href = escapeHtml(url);
		html += `${escapeHtml(text.slice(last, match.index))}<a href="${href}" style="color:#5b2da8">${href}</a>`;
		last = match.index + url.length;
	}
	return html + escapeHtml(text.slice(last));
}

/**
 * Bekannte Platzhalter in der Schreibweise `{{key}}`, ohne Leerraum in den
 * Klammern. Nötig, bevor aus der Vorlage HTML entsteht: sonst schnitte die
 * Linkerkennung `{{ firstName }}` an einer Adresse auseinander.
 *
 * @param {string} template
 * @returns {string}
 */
export function canonicalPlaceholders(template) {
	return template.replace(PLACEHOLDER_PATTERN, (match, key) =>
		PLACEHOLDERS.some((entry) => entry.key === key) ? `{{${key}}}` : match
	);
}

const HAS_PLACEHOLDER_IN_URL = /\{\{[A-Za-z_]+\}\}/;

/**
 * Steht im Textmodus ein Platzhalter in einer Adresse, die verlinkt würde
 * (`https://konta.at/{{firstName}}`)? Dort könnte ein Name Host, Abfrage
 * oder Anker der Adresse ändern. Wie im HTML-Modus gehören Platzhalter nur
 * in den Text.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function hasPlaceholderInUrl(text) {
	for (const match of canonicalPlaceholders(text).matchAll(URL_PATTERN)) {
		if (HAS_PLACEHOLDER_IN_URL.test(trimUrl(match[0]))) return true;
	}
	return false;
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
			(paragraph) => `<p style="margin:0 0 16px">${linkify(paragraph).replace(/\n/g, '<br>\n')}</p>`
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
	if (!value.includes('&')) return value;
	return value.replace(/&(#x[0-9a-f]{1,8}|#\d{1,8}|[a-z][a-z0-9]{0,31});/gi, (match, entity) => {
		if (entity[0] === '#') {
			const code =
				entity[1] === 'x' || entity[1] === 'X'
					? parseInt(entity.slice(2), 16)
					: parseInt(entity.slice(1), 10);
			return Number.isFinite(code) && code > 0 && code <= 0x10ffff
				? String.fromCodePoint(code)
				: match;
		}
		return Object.hasOwn(NAMED_ENTITIES, entity) ? NAMED_ENTITIES[entity] : match;
	});
}

/** Inhalt dieser Elemente gehört nicht in die Text-Fassung. */
const SKIPPED_ELEMENTS = ['head', 'style', 'script', 'title'];
const SKIPPED_END = new Map(
	SKIPPED_ELEMENTS.map((name) => [name, new RegExp(`</${name}(?=[\\t\\n\\f\\r />])`, 'gi')])
);
/** Nach diesen schließenden Tags beginnt ein neuer Absatz. */
const BLOCK_ELEMENTS = new Set([
	'p',
	'div',
	'h1',
	'h2',
	'h3',
	'h4',
	'h5',
	'h6',
	'tr',
	'table',
	'ul',
	'ol',
	'blockquote',
	'section'
]);
const TAG_NAME = /\/?([a-zA-Z][a-zA-Z0-9-]*)/y;
const HREF = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;

/** Leerraum im Sinne des HTML-Tokenizers (CR wird vorher zu LF). */
const TAG_SPACE = new Set(['\t', '\n', '\f', '\r', ' ']);

/**
 * Ende eines Tags (`>`), ab dem Zeichen nach `<` bzw. `</` und dem Anfang
 * des Tag-Namens. Folgt den Zuständen des HTML-Tokenizers für Tags
 * (Tag-Name, vor/in/nach dem Attributnamen, vor dem Wert, Wert in doppelten,
 * einfachen oder ohne Anführungszeichen, nach dem Wert, `/`): ein `>` in
 * einem Wert in Anführungszeichen beendet den Tag nicht, in einem Wert ohne
 * Anführungszeichen sind `=` und Anführungszeichen gewöhnliche Zeichen.
 * `-1`, wenn der Tag bis zum Ende offen bleibt. Jedes Zeichen wird nur einmal
 * angesehen.
 *
 * @param {string} html
 * @param {number} from
 * @returns {number}
 */
function tagEnd(html, from) {
	/** @type {'tagName' | 'beforeName' | 'name' | 'afterName' | 'beforeValue' | 'double' | 'single' | 'unquoted' | 'afterQuoted' | 'selfClosing'} */
	let state = 'tagName';
	for (let index = from; index < html.length; index += 1) {
		const char = html[index];
		const space = TAG_SPACE.has(char);
		switch (state) {
			case 'tagName':
				if (space) state = 'beforeName';
				else if (char === '/') state = 'selfClosing';
				else if (char === '>') return index;
				break;
			case 'beforeName':
				if (space) break;
				if (char === '/') state = 'selfClosing';
				else if (char === '>') return index;
				// Auch ein führendes `=` gehört zum Namen.
				else state = 'name';
				break;
			case 'name':
				if (space) state = 'afterName';
				else if (char === '/') state = 'selfClosing';
				else if (char === '=') state = 'beforeValue';
				else if (char === '>') return index;
				break;
			case 'afterName':
				if (space) break;
				if (char === '/') state = 'selfClosing';
				else if (char === '=') state = 'beforeValue';
				else if (char === '>') return index;
				else state = 'name';
				break;
			case 'beforeValue':
				if (space) break;
				if (char === '"') state = 'double';
				else if (char === "'") state = 'single';
				else if (char === '>') return index;
				else state = 'unquoted';
				break;
			case 'double':
				if (char === '"') state = 'afterQuoted';
				break;
			case 'single':
				if (char === "'") state = 'afterQuoted';
				break;
			case 'unquoted':
				if (space) state = 'beforeName';
				else if (char === '>') return index;
				break;
			case 'afterQuoted':
				if (space) state = 'beforeName';
				else if (char === '/') state = 'selfClosing';
				else if (char === '>') return index;
				else state = 'name';
				break;
			case 'selfClosing':
				if (char === '>') return index;
				// Sonst wie im Zustand vor dem Attributnamen, mit diesem Zeichen.
				if (space) state = 'beforeName';
				else if (char !== '/') state = 'name';
				break;
		}
	}
	return -1;
}

/**
 * Text eines Links: Beschriftung und Adresse, wenn sie sich unterscheiden.
 * Nur http(s)- und mailto-Adressen, alles andere bleibt bloßer Text.
 *
 * @param {string} label schon dekodierter Text
 * @param {string | null} href schon dekodiert
 * @returns {string}
 */
function linkText(label, href) {
	const inner = label.trim();
	const url = href?.trim() ?? '';
	if (!/^(https?:|mailto:)/i.test(url)) return inner;
	const shown = url.replace(/^mailto:/i, '');
	return !inner || inner === shown ? shown : `${inner} (${shown})`;
}

/**
 * Text-Fassung einer HTML-Mail. Keine vollständige HTML-Umwandlung, aber gut
 * genug für den Text-Teil: Absätze, Umbrüche, Listen und Links bleiben
 * lesbar.
 *
 * Läuft in einem Durchgang über den Text (keine Regex, die bei offenen Tags,
 * Kommentaren oder vielen Links quadratisch wird): sie läuft bei jedem
 * Tastendruck in der Vorschau. Entities werden genau einmal dekodiert.
 *
 * @param {string} html
 * @returns {string}
 */
export function htmlToText(html) {
	/** @type {string[]} */
	const parts = [];
	/** @type {{ href: string | null, start: number } | null} */
	let link = null;
	const length = html.length;
	let index = 0;

	const closeLink = () => {
		if (!link) return;
		const label = parts.splice(link.start).join('');
		parts.push(linkText(label, link.href));
		link = null;
	};

	while (index < length) {
		const open = html.indexOf('<', index);
		if (open === -1) {
			parts.push(decodeEntities(html.slice(index)));
			break;
		}
		if (open > index) parts.push(decodeEntities(html.slice(index, open)));

		if (html.startsWith('<!--', open)) {
			// Wie der Browser und die Prüfung der Platzhalter (`commentEnd`).
			index = commentEnd(html, open);
			continue;
		}
		TAG_NAME.lastIndex = open + 1;
		const name = TAG_NAME.exec(html);
		if (!name) {
			const next = html[open + 1];
			if (next === '!' || next === '?') {
				// <!doctype …>, <?xml …?>
				const end = html.indexOf('>', open);
				index = end === -1 ? length : end + 1;
			} else {
				parts.push('<');
				index = open + 1;
			}
			continue;
		}
		const end = tagEnd(html, TAG_NAME.lastIndex);
		if (end === -1) break; // offener Tag bis zum Ende: wie im Browser weg
		const tag = name[1].toLowerCase();
		const closing = name[0][0] === '/';
		index = end + 1;

		const pattern = closing ? undefined : SKIPPED_END.get(tag);
		if (pattern) {
			pattern.lastIndex = index;
			const close = pattern.exec(html);
			const closeEnd = close ? html.indexOf('>', close.index) : -1;
			index = closeEnd === -1 ? length : closeEnd + 1;
			continue;
		}
		if (tag === 'a') {
			closeLink();
			if (!closing) {
				const href = HREF.exec(html.slice(open, end));
				const raw = href ? (href[1] ?? href[2] ?? href[3]) : null;
				link = { href: raw === null ? null : decodeEntities(raw), start: parts.length };
			}
		} else if (tag === 'br' && !closing) {
			parts.push('\n');
		} else if (tag === 'li' && !closing) {
			parts.push('\n- ');
		} else if (closing && BLOCK_ELEMENTS.has(tag)) {
			parts.push('\n\n');
		}
	}
	closeLink();

	return tidyText(parts.join('').replace(/\u00a0/g, ' '));
}

/**
 * Leerraum pro Zeile zusammenfassen, höchstens eine Leerzeile.
 *
 * @param {string} text
 * @returns {string}
 */
function tidyText(text) {
	return text
		.split('\n')
		.map((line) => line.replace(/[ \t]+/g, ' ').trim())
		.join('\n')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
}

/**
 * Was pro Rundmail nur einmal zu tun ist (unabhängig vom Empfänger): im
 * HTML-Modus die Text-Fassung. Die Platzhalter darin bleiben stehen und
 * werden pro Empfänger roh eingesetzt.
 *
 * @typedef {Object} PreparedBroadcast
 * @property {BroadcastContent} content
 * @property {string | null} textTemplate nur im HTML-Modus
 * @property {boolean} wrap HTML-Fragment, bekommt ein Gerüst
 */

/**
 * @param {BroadcastContent} content
 * @returns {PreparedBroadcast}
 */
export function prepareBroadcast(content) {
	if (content.mode === 'text') return { content, textTemplate: null, wrap: false };
	return {
		content,
		textTemplate: htmlToText(content.body),
		wrap: !/<html[\s>]/i.test(content.body)
	};
}

/**
 * Eine Mail für einen Empfänger aus einer vorbereiteten Rundmail.
 *
 * @param {PreparedBroadcast} prepared
 * @param {RecipientVars} vars
 * @returns {RenderedMail}
 */
export function renderPrepared({ content, textTemplate, wrap }, vars) {
	const subject = fillPlaceholders(content.subject, vars).replace(/\s+/g, ' ').trim();
	if (content.mode === 'text' || textTemplate === null) {
		const text = fillPlaceholders(content.body, vars).replace(/\r\n?/g, '\n').trim();
		// HTML aus der Vorlage, erst dann die Werte (kodiert) einsetzen: Namen
		// werden so nie zu Links und können kein Markup bilden.
		const template = textToHtml(
			canonicalPlaceholders(content.body.replace(/\r\n?/g, '\n')).trim(),
			canonicalPlaceholders(content.subject)
		);
		return { subject, text, html: fillPlaceholders(template, vars, encodePlaceholderValue) };
	}
	const filled = fillPlaceholders(content.body, vars, encodePlaceholderValue);
	return {
		subject,
		html: wrap ? wrapDocument(filled, subject) : filled,
		// Leere Platzhalter können Leerraum hinterlassen.
		text: tidyText(fillPlaceholders(textTemplate, vars))
	};
}

/**
 * Eine Mail für einen Empfänger.
 *
 * @param {BroadcastContent} content
 * @param {RecipientVars} vars
 * @returns {RenderedMail}
 */
export function renderBroadcast(content, vars) {
	return renderPrepared(prepareBroadcast(content), vars);
}

const HAS_PLACEHOLDER = /\{\{[ \t]*[A-Za-z_]+[ \t]*\}\}/;
/**
 * Elemente, deren Inhalt der Browser nicht als Markup liest (RAWTEXT,
 * RCDATA, Skript): bis zum passenden End-Tag ist alles Inhalt, auch ein
 * `<` oder Anführungszeichen. Dort ist kein Platzhalter erlaubt.
 */
const RAW_ELEMENTS = new Map(
	['style', 'script', 'title', 'textarea', 'xmp', 'iframe', 'noembed', 'noframes'].map((name) => [
		name,
		new RegExp(`</${name}(?=[\\t\\n\\f\\r />])`, 'gi')
	])
);
/**
 * Ab diesen Elementen liest der Browser anders oder abhängig von
 * Einstellungen (`plaintext` bis zum Ende, `noscript` mit oder ohne Skripte,
 * SVG und MathML mit CDATA): ab hier ist vorsichtshalber kein Platzhalter
 * mehr erlaubt.
 */
const UNTIL_END = new Set(['plaintext', 'noscript', 'svg', 'math']);

/**
 * Ende eines Kommentars ab `<!--` wie im HTML-Tokenizer: `<!-->` und
 * `<!--->` enden sofort, sonst beim ersten `-->` oder `--!>`. Gibt den Index
 * nach dem Kommentar zurück (Länge, wenn er nicht endet).
 *
 * @param {string} html
 * @param {number} open Index von `<!--`
 * @returns {number}
 */
function commentEnd(html, open) {
	const start = open + 4;
	if (html[start] === '>') return start + 1;
	if (html[start] === '-' && html[start + 1] === '>') return start + 2;
	const dash = html.indexOf('-->', start);
	const bang = html.indexOf('--!>', start);
	if (dash === -1 && bang === -1) return html.length;
	if (bang === -1 || (dash !== -1 && dash < bang)) return dash + 3;
	return bang + 4;
}

/**
 * Stehen Platzhalter irgendwo außerhalb des Textes: in Tags oder Attributen
 * (`<a href="{{companyName}}">`), in `<style>`, `<script>`, Kommentaren und
 * ähnlichem? Dort würden sie nur als Text escapt, das ergibt kaputte Links
 * oder Code. Platzhalter gehören im HTML in den Text. Der Scanner folgt dem
 * HTML-Tokenizer so weit, wie es dafür nötig ist (Tags mit Attributen,
 * Kommentare, Elemente mit Rohtext), und lehnt im Zweifel ab; lineare
 * Laufzeit. Eine Garantie ist das nicht: die zweite Schutzschicht ist
 * `encodePlaceholderValue`.
 *
 * @param {string} html
 * @returns {boolean}
 */
export function hasPlaceholderInTag(html) {
	const length = html.length;
	/** Alles ab `from` muss frei von Platzhaltern sein. */
	const restHasPlaceholder = (/** @type {number} */ from) => HAS_PLACEHOLDER.test(html.slice(from));
	let index = 0;
	while (index < length) {
		const open = html.indexOf('<', index);
		if (open === -1) return false;
		if (html.startsWith('<!--', open)) {
			const end = commentEnd(html, open);
			if (HAS_PLACEHOLDER.test(html.slice(open, end))) return true;
			index = end;
			continue;
		}
		// CDATA zählt in SVG und MathML anders als im übrigen HTML.
		if (html.startsWith('<![CDATA[', open)) return restHasPlaceholder(open);
		TAG_NAME.lastIndex = open + 1;
		const name = TAG_NAME.exec(html);
		if (!name) {
			const next = html[open + 1];
			// `<!…>`, `<?…>` und `</` ohne Buchstaben danach (`</{{x}}>`) liest
			// der Browser als Kommentar bis zum nächsten `>`.
			if (next === '!' || next === '?' || (next === '/' && open + 2 < length)) {
				const end = html.indexOf('>', open);
				if (HAS_PLACEHOLDER.test(html.slice(open, end === -1 ? length : end + 1))) return true;
				index = end === -1 ? length : end + 1;
			} else {
				index = open + 1;
			}
			continue;
		}
		const end = tagEnd(html, TAG_NAME.lastIndex);
		if (HAS_PLACEHOLDER.test(html.slice(open, end === -1 ? length : end + 1))) return true;
		if (end === -1) return false;
		index = end + 1;
		if (name[0][0] === '/') continue;

		const tag = name[1].toLowerCase();
		if (UNTIL_END.has(tag)) return restHasPlaceholder(index);
		const pattern = RAW_ELEMENTS.get(tag);
		if (pattern) {
			pattern.lastIndex = index;
			const close = pattern.exec(html);
			let contentEnd = close ? close.index : length;
			// `<!--` in einem Skript kann dessen Ende verschieben (escaped
			// Script-Zustände). Dann zählt vorsichtshalber der ganze Rest.
			if (tag === 'script' && html.slice(index, contentEnd).includes('<!--')) {
				contentEnd = length;
			}
			if (HAS_PLACEHOLDER.test(html.slice(index, contentEnd))) return true;
			index = contentEnd;
		}
	}
	return false;
}

/**
 * Beispiel-Empfänger für Vorschau und Testmail, wenn niemand ausgewählt ist.
 * Beide nehmen denselben, damit die Testmail aussieht wie die Vorschau.
 *
 * @type {RecipientVars}
 */
export const SAMPLE_RECIPIENT = Object.freeze({
	firstName: 'Max',
	lastName: 'Muster',
	companyName: 'Muster GmbH'
});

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
	if (mode === 'text' && hasPlaceholderInUrl(body)) {
		return {
			ok: false,
			error:
				'Platzhalter gehen nicht in Adressen (https://…). Lass zwischen Adresse und Platzhalter ein Leerzeichen.'
		};
	}
	if (mode === 'html' && hasPlaceholderInTag(body)) {
		return {
			ok: false,
			error:
				'Platzhalter gehen im HTML nur im Text, nicht in Tags, Attributen (etwa in einem Link), Kommentaren, <style>, <script>, <title> oder ähnlichen Elementen und nicht nach <svg> oder <math>.'
		};
	}
	return { ok: true, content: { subject, mode, body } };
}
