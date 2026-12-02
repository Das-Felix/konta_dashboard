import { describe, expect, it } from 'vitest';
import {
	MAX_BODY_LENGTH,
	escapeHtml,
	fillPlaceholders,
	htmlToText,
	renderBroadcast,
	textToHtml,
	unknownPlaceholders,
	validateContent
} from './render.js';

const EVIL = {
	firstName: '<script>alert(1)</script>',
	lastName: 'O\'Brien & "Co"',
	companyName: null
};

describe('rundmail: inhalt', () => {
	it('ersetzt Platzhalter, auch mit Leerzeichen, und lässt Unbekanntes stehen', () => {
		expect(
			fillPlaceholders('Hallo {{firstName}} {{ lastName }}, {{companyName}}! {{foo}}', {
				firstName: 'Anna',
				lastName: 'Berger',
				companyName: 'Berger Design'
			})
		).toBe('Hallo Anna Berger, Berger Design! {{foo}}');
		expect(unknownPlaceholders('{{firstName}} {{vorname}} {{vorname}}')).toEqual(['{{vorname}}']);
	});

	it('escapt Namen im HTML, nicht im Text und Betreff', () => {
		const mail = renderBroadcast(
			{
				subject: 'Hi {{firstName}}',
				mode: 'html',
				body: '<p>Hallo {{firstName}} {{lastName}}</p>'
			},
			EVIL
		);
		expect(mail.html).not.toContain('<script>');
		expect(mail.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
		expect(mail.html).toContain('O&#39;Brien &amp; &quot;Co&quot;');
		expect(mail.subject).toBe('Hi <script>alert(1)</script>');
		expect(mail.text).toBe('Hallo <script>alert(1)</script> O\'Brien & "Co"');
	});

	it('Textmodus: Text bleibt roh, HTML wird escapt, mit Absätzen und Links', () => {
		const mail = renderBroadcast(
			{
				subject: 'Weihnachten',
				mode: 'text',
				body: 'Hallo {{firstName}},\r\n\r\n20 % auf alles: https://konta.at/preise.\nBis bald'
			},
			EVIL
		);
		expect(mail.text).toBe(
			'Hallo <script>alert(1)</script>,\n\n20 % auf alles: https://konta.at/preise.\nBis bald'
		);
		expect(mail.html).not.toContain('<script>');
		expect(mail.html).toContain('<p style="margin:0 0 16px">Hallo &lt;script&gt;');
		expect(mail.html).toContain(
			'<a href="https://konta.at/preise" style="color:#5b2da8">https://konta.at/preise</a>.<br>'
		);
		expect(mail.html).toContain('<title>Weihnachten</title>');
	});

	it('verlinkt keine Anführungszeichen aus dem Text in Attribute', () => {
		const html = textToHtml('https://x.at/"onmouseover="alert(1)x');
		expect(html).not.toContain('"onmouseover');
		expect(html).toContain('href="https://x.at/&quot;onmouseover=&quot;alert(1)x"');
	});

	it('HTML-Fragment bekommt ein Gerüst, ein ganzes Dokument bleibt', () => {
		const fragment = renderBroadcast({ subject: 'S', mode: 'html', body: '<p>Hallo</p>' }, EVIL);
		expect(fragment.html).toMatch(/^<!doctype html>/);
		expect(fragment.html).toContain('<p>Hallo</p>');
		const doc = '<html><body><p>Hallo</p></body></html>';
		expect(renderBroadcast({ subject: 'S', mode: 'html', body: doc }, EVIL).html).toBe(doc);
	});

	it('macht aus HTML lesbaren Text', () => {
		const text = htmlToText(`<html><head><title>x</title><style>p{color:red}</style></head><body>
			<h1>Frohe&nbsp;Weihnachten</h1>
			<p>Hallo Anna,<br>20&nbsp;% Rabatt &amp; mehr.</p>
			<ul><li>Eins</li><li>Zwei</li></ul>
			<p><a href="https://konta.at/preise?a=1&amp;b=2">Zu den Preisen</a> oder <a href="mailto:hallo@konta.at">hallo@konta.at</a></p>
			<a href="javascript:alert(1)">Klick</a>
			<script>alert(1)</script><!-- Kommentar -->
		</body></html>`);
		expect(text).toBe(
			[
				'Frohe Weihnachten',
				'',
				'Hallo Anna,',
				'20 % Rabatt & mehr.',
				'',
				'- Eins',
				'- Zwei',
				'',
				'Zu den Preisen (https://konta.at/preise?a=1&b=2) oder hallo@konta.at',
				'',
				'Klick'
			].join('\n')
		);
		expect(htmlToText('&#228;&#xFC;&unknown;')).toBe('äü&unknown;');
	});

	it('prüft Betreff, Format und Inhalt', () => {
		const ok = validateContent({ subject: '  Hallo  ', mode: 'text', body: 'Hallo {{firstName}}' });
		expect(ok).toEqual({
			ok: true,
			content: { subject: 'Hallo', mode: 'text', body: 'Hallo {{firstName}}' }
		});
		expect(validateContent({ subject: 'x', mode: 'markdown', body: 'abc' }).ok).toBe(false);
		expect(validateContent({ subject: '', mode: 'text', body: 'abc' }).ok).toBe(false);
		expect(validateContent({ subject: 'a'.repeat(201), mode: 'text', body: 'abc' }).ok).toBe(false);
		expect(validateContent({ subject: 'a\nBcc: x', mode: 'text', body: 'abc' }).ok).toBe(false);
		expect(validateContent({ subject: 'x', mode: 'text', body: '  ' }).ok).toBe(false);
		expect(
			validateContent({ subject: 'x', mode: 'text', body: 'a'.repeat(MAX_BODY_LENGTH + 1) }).ok
		).toBe(false);
		expect(validateContent({ subject: 'x', mode: 'text', body: 'abc\u0000' }).ok).toBe(false);
		expect(validateContent({ subject: 'Hi {{vorname}}', mode: 'text', body: 'abc' })).toEqual({
			ok: false,
			error: 'Unbekannter Platzhalter: {{vorname}}'
		});
		expect(validateContent({ subject: 1, mode: 'text', body: ['x'] }).ok).toBe(false);
	});

	it('escapt alle fünf Zeichen', () => {
		expect(escapeHtml(`<a href="x" title='y'>&</a>`)).toBe(
			'&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;'
		);
	});
});
