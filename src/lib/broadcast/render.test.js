import { describe, expect, it } from 'vitest';
import {
	MAX_BODY_LENGTH,
	SAMPLE_RECIPIENT,
	canonicalPlaceholders,
	encodePlaceholderValue,
	hasPlaceholderInUrl,
	escapeHtml,
	fillPlaceholders,
	hasPlaceholderInTag,
	htmlToText,
	linkify,
	prepareBroadcast,
	renderBroadcast,
	renderPrepared,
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
		expect(mail.html).toContain('&#60;script&#62;alert&#40;1&#41;&#60;&#47;script&#62;');
		expect(mail.html).toContain('O&#39;Brien&#32;&#38;&#32;&#34;Co&#34;');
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
		expect(mail.html).toContain('<p style="margin:0 0 16px">Hallo &#60;script&#62;');
		expect(mail.html).toContain(
			'<a href="https://konta.at/preise" style="color:#5b2da8">https://konta.at/preise</a>.<br>'
		);
		expect(mail.html).toContain('<title>Weihnachten</title>');
	});

	it('kodiert Platzhalter-Werte so, dass sie in keinem Attribut ausbrechen', () => {
		const vars = {
			firstName: 'y onerror=alert(1)',
			lastName: '`x`',
			companyName: 'Müller & Söhne'
		};
		// Vorlage, die die Prüfung nie durchließe: Platzhalter in einem Attribut ohne Anführungszeichen.
		const { html } = renderBroadcast(
			{
				subject: 'x',
				mode: 'html',
				body: '<img alt={{firstName}} title={{lastName}}><p>{{companyName}}</p>'
			},
			vars
		);
		const alt = /<img alt=([^ >]*) title=([^ >]*)>/.exec(html);
		expect(alt?.[1]).toBe('y&#32;onerror&#61;alert&#40;1&#41;');
		expect(alt?.[2]).toBe('&#96;x&#96;');
		for (const value of [alt?.[1], alt?.[2]]) expect(value).toMatch(/^[^\s"'=<>`]+$/);
		// Umlaute bleiben lesbar.
		expect(html).toContain('<p>Müller&#32;&#38;&#32;Söhne</p>');
		expect(encodePlaceholderValue('Zoë 😀-Ålborg')).toBe('Zoë&#32;&#128512;&#45;Ålborg');
	});

	it('Textmodus: Namen werden nie zu Links oder Markup', () => {
		const mail = renderBroadcast(
			{ subject: 'Hi {{firstName}}', mode: 'text', body: 'Hallo {{firstName}}' },
			{ firstName: 'https://evil.at/"><b>x', lastName: '', companyName: '' }
		);
		expect(mail.html).not.toContain('<a ');
		expect(mail.html).not.toContain('<b>');
		expect(mail.html).toContain('<title>Hi https&#58;&#47;&#47;evil');
		expect(mail.text).toBe('Hallo https://evil.at/"><b>x');
	});

	it('verlinkt keine Anführungszeichen aus dem Text in Attribute', () => {
		const html = textToHtml('https://x.at/"onmouseover="alert(1)x');
		expect(html).not.toContain('"onmouseover');
		expect(html).toContain(
			'<a href="https://x.at/" style="color:#5b2da8">https://x.at/</a>&quot;onmouseover=&quot;alert(1)x'
		);
	});

	it('Adressen enden vor Anführungszeichen, spitzen Klammern und Satzzeichen', () => {
		/** @param {string} url */
		const link = (url) => `<a href="${url}" style="color:#5b2da8">${url}</a>`;
		expect(linkify('Mehr auf „https://konta.at/aktion“ lesen')).toBe(
			`Mehr auf „${link('https://konta.at/aktion')}“ lesen`
		);
		expect(linkify('Link: <https://konta.at/x>')).toBe(
			`Link: &lt;${link('https://konta.at/x')}&gt;`
		);
		expect(linkify('Siehe "https://konta.at/y".')).toBe(
			`Siehe &quot;${link('https://konta.at/y')}&quot;.`
		);
		expect(linkify("Siehe 'https://konta.at/z'!")).toBe(
			`Siehe &#39;${link('https://konta.at/z')}&#39;!`
		);
		expect(linkify('(https://konta.at/a), https://de.wikipedia.org/wiki/X_(Y).')).toBe(
			`(${link('https://konta.at/a')}), ${link('https://de.wikipedia.org/wiki/X_(Y)')}.`
		);
		expect(linkify('https://konta.at/?a=1&b=2')).toBe(link('https://konta.at/?a=1&amp;b=2'));
		expect(linkify('nur https:// und Text <b>')).toBe('nur https:// und Text &lt;b&gt;');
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
		expect(htmlToText('&#228;&#xFC;&unknown;&constructor;')).toBe('äü&unknown;&constructor;');
	});

	it('dekodiert Link-Adressen genau einmal', () => {
		expect(htmlToText('<a href="https://x.at/?q=a&amp;amp;lt;b">x</a>')).toBe(
			'x (https://x.at/?q=a&amp;lt;b)'
		);
		expect(htmlToText('<p>&amp;lt;b&amp;gt;</p>')).toBe('&lt;b&gt;');
	});

	it('verträgt offene Tags, Kommentare und viele Links in linearer Zeit', () => {
		const started = performance.now();
		for (const html of [
			'<style'.repeat(20_000),
			'<a href="https://x.at">'.repeat(5_000),
			'<!--'.repeat(25_000),
			'<a'.repeat(50_000),
			'<<<<'.repeat(25_000) + '>',
			'<p title="'.repeat(10_000)
		]) {
			htmlToText(html);
			hasPlaceholderInTag(html);
		}
		expect(performance.now() - started).toBeLessThan(1000);
		expect(htmlToText('Hallo <style>p{} und Rest')).toBe('Hallo');
		expect(htmlToText('<a href="https://x.at">Hier')).toBe('Hier (https://x.at)');
		expect(htmlToText('1 < 2 und <b>fett</b>')).toBe('1 < 2 und fett');
	});

	it('Text-Fassung einmal vorbereiten ergibt dasselbe wie pro Empfänger', () => {
		const content = /** @type {const} */ ({
			subject: 'Hi {{firstName}}',
			mode: 'html',
			body: '<h1>Hallo {{ firstName }}</h1><p>{{companyName}} &amp; <a href="https://konta.at">mehr</a></p>'
		});
		const prepared = prepareBroadcast(content);
		const mail = renderPrepared(prepared, EVIL);
		expect(mail).toEqual(renderBroadcast(content, EVIL));
		expect(mail.text).toBe('Hallo <script>alert(1)</script>\n\n& mehr (https://konta.at)');
	});

	it('Platzhalter in Tags oder Attributen sind im HTML nicht erlaubt', () => {
		expect(hasPlaceholderInTag('<a href="{{companyName}}">x</a>')).toBe(true);
		expect(hasPlaceholderInTag('<img alt="{{ firstName }}"')).toBe(true);
		expect(hasPlaceholderInTag('<p>Hallo {{firstName}}</p>')).toBe(false);
		expect(hasPlaceholderInTag('1 < {{firstName}} > 0')).toBe(false);
		expect(
			validateContent({
				subject: 'x',
				mode: 'html',
				body: '<a href="https://x.at/{{firstName}}">x</a>'
			})
		).toEqual({
			ok: false,
			error:
				'Platzhalter gehen im HTML nur im Text, nicht in Tags, Attributen (etwa in einem Link), Kommentaren, <style>, <script>, <title> oder ähnlichen Elementen und nicht nach <svg> oder <math>.'
		});
		// Im Textmodus gibt es keine Tags.
		expect(
			validateContent({ subject: 'x', mode: 'text', body: '<a href="{{firstName}}">' }).ok
		).toBe(true);
	});

	it('Platzhalter-Prüfung lässt sich nicht mit Zeichen in Attributwerten umgehen', () => {
		expect(hasPlaceholderInTag('<a title=">" href="{{firstName}}">x</a>')).toBe(true);
		expect(hasPlaceholderInTag("<img alt='<' src='{{firstName}}'>")).toBe(true);
		expect(hasPlaceholderInTag('<img alt="<" src="{{firstName}}">')).toBe(true);
		expect(hasPlaceholderInTag('<a title=">" href={{firstName}}>x</a>')).toBe(true);
		expect(hasPlaceholderInTag('<a title = ">" href="x">{{firstName}}</a>')).toBe(false);
		expect(hasPlaceholderInTag('<a href="{{firstName}}')).toBe(true);
	});

	it('liest Attribute wie der Browser (Werte ohne Anführungszeichen)', () => {
		// In einem Wert ohne Anführungszeichen sind `=` und Anführungszeichen
		// gewöhnliche Zeichen: href bekommt hier den Platzhalter ohne Anführungszeichen.
		const injected = `<p>Hallo <a b=x"=" c='y" d>' href={{companyName}}>Link</a></p>`;
		expect(hasPlaceholderInTag(injected)).toBe(true);
		expect(validateContent({ subject: 'x', mode: 'html', body: injected }).ok).toBe(false);
		const inTitle = `<a b=x"=" title='y" d>{{companyName}}'>`;
		expect(hasPlaceholderInTag(inTitle)).toBe(true);
		expect(validateContent({ subject: 'x', mode: 'html', body: inTitle }).ok).toBe(false);
		// Gegenproben, wie Chromium sie liest:
		// führendes `=` ist Teil des Namens, der Wert danach normal in Anführungszeichen
		expect(hasPlaceholderInTag('<a =x=">">{{firstName}}</a>')).toBe(false);
		// Anführungszeichen mitten im Namen öffnen keinen Wert
		expect(hasPlaceholderInTag(`<a b"c=">" d>{{firstName}}</a>`)).toBe(false);
		// … aber `b"=` beginnt einen Wert, der hier nie endet: vorsichtshalber abgelehnt
		expect(hasPlaceholderInTag(`<a b"=">{{firstName}}`)).toBe(true);
		// Wert ohne Anführungszeichen endet am Leerraum, dann neues Attribut
		expect(hasPlaceholderInTag(`<a b=x c=">">{{firstName}}</a>`)).toBe(false);
		// `/` vor einem Attribut, `=` nach Leerraum
		expect(hasPlaceholderInTag(`<img / alt = ">" >{{firstName}}`)).toBe(false);
		expect(hasPlaceholderInTag(`<img//alt='>{{firstName}}'>`)).toBe(true);
		// fehlender Wert: `>` beendet den Tag
		expect(hasPlaceholderInTag(`<a href=>{{firstName}}</a>`)).toBe(false);
	});

	it('Text-Fassung beendet Kommentare wie der Browser', () => {
		expect(htmlToText('<!--><p>Hallo</p><p>Welt</p>')).toBe('Hallo\n\nWelt');
		expect(htmlToText('<!--->Hallo')).toBe('Hallo');
		expect(htmlToText('<!-- x --!>Hallo<!-- y -->')).toBe('Hallo');
		expect(htmlToText('<!--[if mso]>Outlook<![endif]--><p>Alle</p>')).toBe('Alle');
	});

	it('Textmodus: Platzhalter mit Leerraum in den Klammern', () => {
		const mail = renderBroadcast(
			{
				subject: 'Hi {{ firstName }}',
				mode: 'text',
				body: 'Hallo {{ firstName\t}}, mehr unter https://konta.at/x {{ lastName }}'
			},
			{ firstName: 'Anna', lastName: 'Berg', companyName: '' }
		);
		expect(mail.html).toContain(
			'Hallo Anna, mehr unter <a href="https://konta.at/x" style="color:#5b2da8">https://konta.at/x</a> Berg'
		);
		expect(mail.html).not.toContain('{{');
		expect(mail.html).toContain('<title>Hi Anna</title>');
		expect(mail.text).toBe('Hallo Anna, mehr unter https://konta.at/x Berg');
		// Ein Zeilenumbruch in den Klammern macht keinen Platzhalter.
		const broken = renderBroadcast(
			{ subject: 'x', mode: 'text', body: 'Hallo {{firstName\n}}' },
			{ firstName: 'Anna', lastName: '', companyName: '' }
		);
		expect(broken.text).toBe('Hallo {{firstName\n}}');
		expect(broken.html).toContain('Hallo {{firstName<br>');
		expect(fillPlaceholders('{{\nfirstName}}', SAMPLE_RECIPIENT)).toBe('{{\nfirstName}}');
		expect(canonicalPlaceholders('{{ firstName }} {{foo }} {{\tcompanyName}}')).toBe(
			'{{firstName}} {{foo }} {{companyName}}'
		);
	});

	it('Textmodus: Platzhalter in Adressen sind nicht erlaubt', () => {
		for (const body of [
			'Mehr: https://konta.at/{{ firstName }}/x',
			'Mehr: https://konta.at{{companyName}}',
			'Mehr: https://konta.at/?a={{firstName}}&b=1',
			'Mehr: https://konta.at/#{{lastName}}.'
		]) {
			expect(hasPlaceholderInUrl(body)).toBe(true);
			expect(validateContent({ subject: 'x', mode: 'text', body })).toEqual({
				ok: false,
				error:
					'Platzhalter gehen nicht in Adressen (https://…). Lass zwischen Adresse und Platzhalter ein Leerzeichen.'
			});
		}
		for (const body of [
			'Hallo {{firstName}}, mehr: https://konta.at/x',
			'https://konta.at/x {{firstName}}',
			'{{firstName}}: https://konta.at/x'
		]) {
			expect(hasPlaceholderInUrl(body)).toBe(false);
			expect(validateContent({ subject: 'x', mode: 'text', body }).ok).toBe(true);
		}
		// Im HTML-Modus regelt das die Prüfung der Tags (Links sind Attribute).
		expect(
			validateContent({ subject: 'x', mode: 'html', body: '<p>https://konta.at/{{firstName}}</p>' })
				.ok
		).toBe(true);
	});

	it('Kommentare enden wie im Browser', () => {
		expect(hasPlaceholderInTag('<!--> <a title="--> {{firstName}}">')).toBe(true);
		expect(hasPlaceholderInTag('<!---> <a title="--> {{firstName}}">')).toBe(true);
		expect(hasPlaceholderInTag('<!-- x --!> <a title="--> {{firstName}}">')).toBe(true);
		expect(hasPlaceholderInTag('<!-- x --!><p>{{firstName}}</p>')).toBe(false);
		expect(hasPlaceholderInTag('<!----><p>{{firstName}}</p>')).toBe(false);
		// Bedingte Kommentare für Outlook bleiben möglich, ohne Platzhalter darin.
		const outlook =
			'<!--[if mso]><table><tr><td><![endif]--><p>Hallo {{firstName}}</p><!--[if mso]></td></tr></table><![endif]-->' +
			'<!--[if !mso]><!--><p>{{lastName}}</p><!--<![endif]-->';
		expect(hasPlaceholderInTag(outlook)).toBe(false);
		expect(hasPlaceholderInTag('<!--[if mso]><p>{{firstName}}</p><![endif]-->')).toBe(true);
	});

	it('Elemente mit Rohtext, SVG, MathML und CDATA', () => {
		for (const tag of [
			'textarea',
			'title',
			'xmp',
			'iframe',
			'noembed',
			'noframes',
			'noscript',
			'plaintext'
		]) {
			expect(
				hasPlaceholderInTag(`<${tag}><a title='</${tag}><img alt="'>" title=x{{firstName}}>`)
			).toBe(true);
		}
		expect(
			hasPlaceholderInTag(`<svg><![CDATA[><a title="]]><img title='">' alt=x{{firstName}}>`)
		).toBe(true);
		expect(hasPlaceholderInTag('<title>x</title><p>{{firstName}}</p>')).toBe(false);
		expect(hasPlaceholderInTag('<p>{{firstName}}</p><svg></svg>')).toBe(false);
		// ab <svg> oder <math> gar keine Platzhalter mehr
		expect(hasPlaceholderInTag('<svg></svg><p>{{firstName}}</p>')).toBe(true);
		expect(hasPlaceholderInTag('<math></math><p>{{firstName}}</p>')).toBe(true);
	});

	it('Platzhalter in Konstrukten, die der Browser als Kommentar liest, sind nicht erlaubt', () => {
		expect(hasPlaceholderInTag('</{{firstName}}>')).toBe(true);
		expect(hasPlaceholderInTag('<?x {{firstName}}>')).toBe(true);
		expect(hasPlaceholderInTag('<!x {{firstName}}>')).toBe(true);
		expect(hasPlaceholderInTag('<style></style-x>{{firstName}}</style>')).toBe(true);
		// Skript mit `<!--`: das Ende kann sich verschieben, der Rest zählt mit.
		expect(hasPlaceholderInTag('<script><!--<script></script>{{firstName}}</script>')).toBe(true);
	});

	it('Platzhalter in Kommentaren, <style> und <script> sind nicht erlaubt', () => {
		expect(hasPlaceholderInTag('<!-- {{firstName}} -->')).toBe(true);
		expect(hasPlaceholderInTag('<!-- x --><p>{{firstName}}</p>')).toBe(false);
		expect(hasPlaceholderInTag('<style>.a{content:"{{firstName}}"}</style>')).toBe(true);
		expect(hasPlaceholderInTag('<STYLE type="text/css">{{firstName}}</STYLE>')).toBe(true);
		expect(hasPlaceholderInTag('<script>var a = "{{firstName}}";</script>')).toBe(true);
		expect(hasPlaceholderInTag('<style>p{}</style><p>{{firstName}}</p>')).toBe(false);
		expect(hasPlaceholderInTag('<script>/* <p> */</script>{{firstName}}')).toBe(false);
		// Nicht geschlossen: der Rest zählt als Inhalt.
		expect(hasPlaceholderInTag('<style>p{} {{firstName}}')).toBe(true);
	});

	it('Vorschau und Testmail nehmen dasselbe Beispiel', () => {
		expect(SAMPLE_RECIPIENT).toEqual({
			firstName: 'Max',
			lastName: 'Muster',
			companyName: 'Muster GmbH'
		});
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
