import { randomUUID } from 'node:crypto';
import { error, fail } from '@sveltejs/kit';
import { SAMPLE_RECIPIENT, validateContent, renderBroadcast } from '#lib/broadcast/render.js';
import { conditionViolations, describeFilter, parseFilter } from '#lib/broadcast/audience.js';
import { parseSchedule } from '#lib/broadcast/schedule.js';
import {
	MAX_BROADCAST_ATTEMPTS,
	MAX_RECIPIENTS,
	broadcastContentHash,
	broadcastDedupeKey,
	buildMessage,
	describeDuplicate,
	getBroadcastAccess,
	getBroadcastConfig,
	getLettermintClient,
	isBroadcastId,
	parseUserIds,
	planBroadcast,
	testMailLimiter
} from '#lib/server/broadcast.js';
import { verifyStepUp } from '#lib/server/manage/access.js';
import { CONTENT_CHANGED, ManageError, sendBroadcast } from '#lib/server/manage/operations.js';
import { LettermintError } from '#lib/server/lettermint.js';
import {
	countUnclearBroadcastMails,
	findRecentSameContent,
	getBroadcastProgress,
	getRecipientsByIds,
	listAudience,
	listBroadcasts
} from '#lib/server/queries/broadcast.js';

/** @type {import('./$types').PageServerLoad} */
export async function load({ locals }) {
	const access = await getBroadcastAccess(locals.admin);
	if (access.status === 'unconfigured') {
		return { access: { status: access.status, missing: access.missing }, rundmail: null };
	}
	if (access.status !== 'ready') return { access: { status: access.status }, rundmail: null };

	const [audience, history, unclearTotal] = await Promise.all([
		listAudience(),
		listBroadcasts(),
		countUnclearBroadcastMails()
	]);
	const config = getBroadcastConfig();
	return {
		access: { status: access.status },
		rundmail: {
			// Vorschlag für eine neue Rundmail, falls der Browser keine eigene ID
			// erzeugen kann. Die Seite hält die ID eines Entwurfs fest, ein
			// Neuladen der Daten ändert sie nicht (siehe +page.svelte).
			broadcastId: randomUUID(),
			audience,
			history,
			unclearTotal,
			from: config.from,
			replyTo: config.replyTo,
			me: {
				id: access.manager.id,
				email: access.manager.email,
				firstName: access.manager.firstName,
				lastName: access.manager.lastName
			},
			maxRecipients: MAX_RECIPIENTS,
			maxAttempts: MAX_BROADCAST_ATTEMPTS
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
		// sonst mit demselben Beispiel wie die Vorschau. Geschickt wird immer nur
		// an dich.
		const sampleId = parseUserIds(field(form, 'sampleUserId'), 1)?.[0];
		const sample = sampleId ? (await getRecipientsByIds([sampleId]))[0] : undefined;
		const vars = sample ?? SAMPLE_RECIPIENT;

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

		// Reihenfolge: erst alles prüfen und frisch aus der Datenbank lesen, dann
		// den Code verbrauchen, dann schreiben. Was an einer Prüfung scheitert,
		// kostet keinen Code.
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
		const filter = parseFilter({
			groups: field(form, 'filterGroups'),
			marketingOnly: field(form, 'marketingOnly'),
			verifiedOnly: field(form, 'verifiedOnly'),
			onboarding: field(form, 'onboarding')
		});
		const addedIds = parseUserIds(field(form, 'addedIds'));
		const removedCount = Number(field(form, 'removedCount') || '0');
		if (
			!filter ||
			!addedIds ||
			!Number.isInteger(removedCount) ||
			removedCount < 0 ||
			removedCount > 1_000_000
		) {
			return fail(400, {
				action: 'send',
				error: 'Die Auswahl ist ungültig. Lad die Seite bitte neu.'
			});
		}
		const when = field(form, 'when') || 'now';
		if (when !== 'now' && when !== 'later') {
			return fail(400, { action: 'send', error: 'Die Seite ist veraltet. Lad sie bitte neu.' });
		}
		/**
		 * Geplanter Versand (ISO in UTC), vom Server aus der Wiener Ortszeit des
		 * Formulars berechnet. Gilt nur beim ersten Versand, ein erneuter Versuch
		 * nimmt den gespeicherten Zeitpunkt der Rundmail (`sendBroadcast`).
		 *
		 * @type {string | null}
		 */
		let scheduledAt = null;

		const idSet = new Set(ids);
		const added = new Set(addedIds.filter((id) => idSet.has(id)));

		/** @type {import('#lib/server/queries/broadcast.js').BroadcastRecipient[]} */
		let recipients;
		/**
		 * Empfänger, die Einwilligung oder bestätigte E-Mail inzwischen nicht
		 * mehr haben. Beim erneuten Versuch schließt `sendBroadcast` sie unter
		 * der Sperre aus (die Prüfung hier liest ohne Sperre).
		 *
		 * @type {string[]}
		 */
		let excluded;
		try {
			recipients = await getRecipientsByIds(ids);
			if (recipients.length !== expectedCount) {
				return fail(409, {
					action: 'send',
					error: `Von ${expectedCount} ausgewählten Konten gibt es nur noch ${recipients.length}. Die Seite zeigt jetzt den aktuellen Stand, bitte prüf die Auswahl. Es wurde nichts verschickt.`
				});
			}

			const keys = recipients.map((recipient) => broadcastDedupeKey(broadcastId, recipient.id));
			const progress = await getBroadcastProgress(broadcastId, keys);
			const hash = broadcastContentHash(content.content);
			if (progress.hashes.some((value) => value !== hash)) {
				return fail(409, { action: 'send', error: CONTENT_CHANGED });
			}
			const retry = progress.hashes.length > 0;

			if (!retry && when === 'later') {
				const schedule = parseSchedule(field(form, 'scheduledLocal'), Date.now());
				if (!schedule.ok) {
					return fail(400, { action: 'send', started: false, error: schedule.error });
				}
				scheduledAt = schedule.scheduledAt;
			}

			// Der Filter lief im Browser auf dem Stand beim Laden der Seite.
			// Einwilligung und Bestätigung zählen aber jetzt. Beim ersten Versand
			// geht dann nichts raus (die Seite zeigt den neuen Stand und wird
			// wieder bearbeitbar). Beim erneuten Versuch stehen die Empfänger
			// fest: wer nicht mehr passt, wird nicht erneut beschickt.
			const violations = conditionViolations(recipients, filter, added);
			if (!retry && violations.total > 0) {
				/** @type {string[]} */
				const reasons = [];
				if (violations.marketing > 0)
					reasons.push(`${violations.marketing} ohne Marketing-Einwilligung`);
				if (violations.verified > 0) reasons.push(`${violations.verified} ohne bestätigte E-Mail`);
				return fail(409, {
					action: 'send',
					// Noch keine Zeilen für diese Rundmail: die Seite darf wieder in
					// den Entwurf, auch wenn sie nach einer verlorenen Antwort gesperrt war.
					started: false,
					error: `${violations.total} ${violations.total === 1 ? 'Konto passt' : 'Konten passen'} nicht mehr zu den Bedingungen (${reasons.join(', ')}). Die Seite zeigt jetzt den aktuellen Stand, bitte prüf die Auswahl. Es wurde nichts verschickt.`
				});
			}

			if (!retry && field(form, 'confirmDuplicate') !== '1') {
				// Derselbe Inhalt kürzlich schon unter einer anderen ID (etwa: Antwort
				// verloren, Seite neu geladen, Mail noch einmal eingetippt).
				const duplicate = describeDuplicate(await findRecentSameContent(hash, broadcastId));
				if (duplicate) {
					return fail(409, { action: 'send', duplicate, error: duplicate.message });
				}
			}
			excluded = violations.ids;
			const fullPlan = planBroadcast(keys, progress.rows, { retry });
			// Schätzung für „nichts zu senden“: übersprungen wird nur, wer erneut
			// beschickt würde. Wer die Mail schon hat oder bei wem sie offen ist,
			// zählt weiter dort. Verbindlich ist der Plan unter der Sperre.
			const claimable = new Set(fullPlan.claim);
			const blockedKeys = new Set(
				violations.ids
					.map((id) => broadcastDedupeKey(broadcastId, id))
					.filter((key) => claimable.has(key))
			);
			const skipped = blockedKeys.size;
			const plan = {
				...fullPlan,
				claim: fullPlan.claim.filter((key) => !blockedKeys.has(key))
			};
			if (plan.insert.length === 0 && plan.claim.length === 0) {
				/** @type {string[]} */
				const parts = [];
				if (skipped > 0) {
					parts.push(
						`${skipped} haben inzwischen keine Einwilligung oder keine bestätigte E-Mail mehr`
					);
				}
				if (plan.alreadySent > 0) parts.push(`${plan.alreadySent} hatten die Mail schon`);
				if (plan.notIncluded > 0) {
					parts.push(`${plan.notIncluded} gehören nicht zu dieser Rundmail`);
				}
				if (plan.inProgress > 0) parts.push(`${plan.inProgress} sind noch offen oder unklar`);
				if (plan.exhausted > 0) {
					parts.push(
						`${plan.exhausted} sind nach ${MAX_BROADCAST_ATTEMPTS} Versuchen ausgeschöpft`
					);
				}
				return fail(409, {
					action: 'send',
					nothingToSend: true,
					inProgress: plan.inProgress,
					error: `Es gibt nichts zu senden: ${parts.join(', ')}. Es wurde nichts verschickt.`
				});
			}
		} catch (err) {
			console.error(
				'[verwaltung] broadcast check failed',
				{ broadcastId, admin: manager.email },
				err
			);
			return fail(500, {
				action: 'send',
				error: 'Die Prüfung vor dem Versand hat nicht geklappt. Es wurde nichts verschickt.'
			});
		}

		const step = verifyStepUp(manager, field(form, 'code'));
		if (step !== 'ok') {
			return fail(step === 'locked' ? 429 : 400, { action: 'send', error: STEP_UP_ERRORS[step] });
		}

		try {
			const config = getBroadcastConfig();
			const client = getLettermintClient(config);
			const result = await sendBroadcast({
				broadcastId,
				content: content.content,
				recipients,
				// Aus den geprüften Werten gebaut, nicht aus freiem Text der Seite.
				audience: describeFilter(filter, { removed: removedCount, added: added.size }),
				actor: { id: manager.id, email: manager.email },
				config,
				sendBatch: (messages) => client.sendBatch(messages),
				excludeFromClaim: excluded,
				scheduledAt
			});
			return { action: 'send', broadcastId, result };
		} catch (err) {
			if (err instanceof ManageError) return fail(409, { action: 'send', error: err.message });
			console.error('[verwaltung] broadcast failed', { broadcastId, admin: manager.email }, err);
			return fail(500, {
				action: 'send',
				maybeSent: true,
				error:
					'Das hat nicht geklappt. Unter „Bisherige Rundmails“ siehst du, ob schon etwas verschickt wurde.'
			});
		}
	}
};
