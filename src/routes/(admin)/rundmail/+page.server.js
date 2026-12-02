import { randomUUID } from 'node:crypto';
import { error, fail } from '@sveltejs/kit';
import { validateContent, renderBroadcast } from '#lib/broadcast/render.js';
import {
	MAX_RECIPIENTS,
	buildMessage,
	getBroadcastAccess,
	getBroadcastConfig,
	getLettermintClient,
	isBroadcastId,
	parseUserIds,
	testMailLimiter
} from '#lib/server/broadcast.js';
import { verifyStepUp } from '#lib/server/manage/access.js';
import { sendBroadcast } from '#lib/server/manage/operations.js';
import { LettermintError } from '#lib/server/lettermint.js';
import { getRecipientsByIds, listAudience, listBroadcasts } from '#lib/server/queries/broadcast.js';

/** @type {import('./$types').PageServerLoad} */
export async function load({ locals }) {
	const access = await getBroadcastAccess(locals.admin);
	if (access.status === 'unconfigured') {
		return { access: { status: access.status, missing: access.missing }, rundmail: null };
	}
	if (access.status !== 'ready') return { access: { status: access.status }, rundmail: null };

	const [audience, history] = await Promise.all([listAudience(), listBroadcasts()]);
	const config = getBroadcastConfig();
	return {
		access: { status: access.status },
		rundmail: {
			// Neu bei jedem Laden: ein zweites Abschicken derselben Seite schickt
			// nichts doppelt (siehe sendBroadcast).
			broadcastId: randomUUID(),
			audience,
			history,
			from: config.from,
			replyTo: config.replyTo,
			me: {
				id: access.manager.id,
				email: access.manager.email,
				firstName: access.manager.firstName,
				lastName: access.manager.lastName
			},
			maxRecipients: MAX_RECIPIENTS
		}
	};
}

/** @type {Record<'invalid' | 'locked', string>} */
const STEP_UP_ERRORS = {
	invalid: 'Der Code stimmt nicht oder wurde schon verwendet. Nimm den nächsten aus deiner App.',
	locked: 'Zu viele falsche Codes. Probier es in 15 Minuten wieder.'
};

/**
 * @param {FormData} form
 * @param {string} key
 * @returns {string}
 */
function field(form, key) {
	const value = form.get(key);
	return typeof value === 'string' ? value : '';
}

/**
 * @param {FormData} form
 */
function readContent(form) {
	return validateContent({
		subject: field(form, 'subject'),
		mode: field(form, 'mode'),
		body: field(form, 'body')
	});
}

/** @type {import('./$types').Actions} */
export const actions = {
	test: async ({ locals, request }) => {
		const access = await getBroadcastAccess(locals.admin);
		if (access.status !== 'ready') error(403, 'Rundmail ist nicht verfügbar.');
		const manager = access.manager;

		const form = await request.formData();
		const content = readContent(form);
		if (!content.ok) return fail(400, { action: 'test', error: content.error });

		if (!testMailLimiter.take(manager.id)) {
			return fail(429, {
				action: 'test',
				error: 'Du hast gerade viele Testmails geschickt. Probier es in ein paar Minuten wieder.'
			});
		}

		// Platzhalter wie in der Vorschau: mit dem gewählten Beispiel-Empfänger,
		// sonst mit deinen eigenen Daten. Geschickt wird immer nur an dich.
		const sampleId = parseUserIds(field(form, 'sampleUserId'), 1)?.[0];
		const sample = sampleId ? (await getRecipientsByIds([sampleId]))[0] : undefined;
		const vars = sample ?? {
			firstName: manager.firstName,
			lastName: manager.lastName,
			companyName: null
		};

		const config = getBroadcastConfig();
		const mail = renderBroadcast(content.content, vars);
		try {
			await getLettermintClient(config).send(
				buildMessage({ ...mail, subject: `[Test] ${mail.subject}` }, manager.email, config, {
					metadata: { type: 'broadcast_test', adminUserId: manager.id }
				}),
				{ idempotencyKey: `broadcast-test:${randomUUID()}` }
			);
		} catch (err) {
			if (err instanceof LettermintError) {
				return fail(502, { action: 'test', error: `Testmail nicht verschickt. ${err.message}` });
			}
			console.error('[rundmail] test mail failed', { admin: manager.email }, err);
			return fail(500, { action: 'test', error: 'Testmail nicht verschickt.' });
		}
		console.info('[rundmail]', JSON.stringify({ action: 'test_mail', admin: manager.email }));
		return { action: 'test', success: `Testmail an ${manager.email} geschickt.` };
	},

	send: async ({ locals, request }) => {
		const access = await getBroadcastAccess(locals.admin);
		if (access.status !== 'ready') error(403, 'Rundmail ist nicht verfügbar.');
		const manager = access.manager;

		const form = await request.formData();
		const broadcastId = field(form, 'broadcastId');
		if (!isBroadcastId(broadcastId)) {
			return fail(400, { action: 'send', error: 'Die Seite ist veraltet. Lad sie bitte neu.' });
		}
		const content = readContent(form);
		if (!content.ok) return fail(400, { action: 'send', error: content.error });

		const ids = parseUserIds(field(form, 'ids'));
		if (!ids) {
			return fail(400, {
				action: 'send',
				error: `Die Empfängerliste ist ungültig oder hat mehr als ${MAX_RECIPIENTS} Einträge.`
			});
		}
		if (ids.length === 0) return fail(400, { action: 'send', error: 'Es ist niemand ausgewählt.' });
		const expectedCount = Number(field(form, 'expectedCount'));
		if (!Number.isInteger(expectedCount) || expectedCount !== ids.length) {
			return fail(409, {
				action: 'send',
				error: 'Die Empfängerzahl passt nicht zur Auswahl. Es wurde nichts verschickt.'
			});
		}
		const audience = field(form, 'audience')
			// eslint-disable-next-line no-control-regex
			.replace(/[\u0000-\u001f\u007f]/g, ' ')
			.trim()
			.slice(0, 500);

		const step = verifyStepUp(manager, field(form, 'code'));
		if (step !== 'ok') {
			return fail(step === 'locked' ? 429 : 400, { action: 'send', error: STEP_UP_ERRORS[step] });
		}

		try {
			const recipients = await getRecipientsByIds(ids);
			if (recipients.length !== expectedCount) {
				return fail(409, {
					action: 'send',
					error: `Von ${expectedCount} ausgewählten Konten gibt es nur noch ${recipients.length}. Die Seite zeigt jetzt den aktuellen Stand, bitte prüf die Auswahl. Es wurde nichts verschickt.`
				});
			}

			const config = getBroadcastConfig();
			const client = getLettermintClient(config);
			const result = await sendBroadcast({
				broadcastId,
				content: content.content,
				recipients,
				audience: audience || 'ohne Beschreibung',
				actor: { id: manager.id, email: manager.email },
				config,
				sendBatch: (messages) => client.sendBatch(messages)
			});
			return { action: 'send', result };
		} catch (err) {
			console.error('[verwaltung] broadcast failed', { broadcastId, admin: manager.email }, err);
			return fail(500, {
				action: 'send',
				error:
					'Das hat nicht geklappt. Unter „Bisherige Rundmails“ siehst du, ob schon etwas verschickt wurde.'
			});
		}
	}
};
