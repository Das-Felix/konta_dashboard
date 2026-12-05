<script>
	import { enhance } from '$app/forms';
	import { refreshAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { SvelteSet } from 'svelte/reactivity';
	import Search from '@lucide/svelte/icons/search';
	import Eye from '@lucide/svelte/icons/eye';
	import Send from '@lucide/svelte/icons/send';
	import FlaskConical from '@lucide/svelte/icons/flask-conical';
	import Card from '#lib/components/ui/Card.svelte';
	import Badge from '#lib/components/ui/Badge.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Notice from '#lib/components/ui/Notice.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import { formatDateTime, formatDateTimeLong, formatNumber } from '#lib/format.js';
	import {
		AUDIENCE_GROUPS,
		AUDIENCE_PRESETS,
		DEFAULT_FILTER,
		ONBOARDING_OPTIONS,
		groupLabel,
		isSelected,
		matchesFilter,
		matchesSearch,
		pruneIds,
		selectRecipients,
		toggleUser
	} from '#lib/broadcast/audience.js';
	import {
		MAX_BODY_LENGTH,
		MAX_SUBJECT_LENGTH,
		PLACEHOLDERS,
		SAMPLE_RECIPIENT,
		prepareBroadcast,
		renderPrepared,
		validateContent
	} from '#lib/broadcast/render.js';
	import { describeResult, isUncertainError, phaseAfter } from '#lib/broadcast/result.js';
	import {
		SCHEDULE_MAX_LEAD_DAYS,
		SCHEDULE_MAX_LEAD_MS,
		SCHEDULE_MIN_LEAD_MS,
		describeSchedule,
		isScheduledAhead,
		parseSchedule,
		scheduleButtonLabel,
		toLocalInputValue
	} from '#lib/broadcast/schedule.js';

	/** @type {import('./$types').PageProps} */
	let { data, form } = $props();

	const rundmail = $derived(data.rundmail);
	const users = $derived(rundmail?.audience ?? []);

	// Auswahl
	/** @type {import('#lib/broadcast/audience.js').AudienceGroup[]} */
	let groups = $state([...DEFAULT_FILTER.groups]);
	let marketingOnly = $state(DEFAULT_FILTER.marketingOnly);
	let verifiedOnly = $state(DEFAULT_FILTER.verifiedOnly);
	/** @type {import('#lib/broadcast/audience.js').OnboardingFilter} */
	let onboarding = $state(DEFAULT_FILTER.onboarding);
	const removed = new SvelteSet();
	const added = new SvelteSet();

	/** @type {import('#lib/broadcast/audience.js').AudienceFilter} */
	const filter = $derived({ groups, marketingOnly, verifiedOnly, onboarding });
	const selection = $derived(selectRecipients(users, filter, removed, added));
	/**
	 * `draft`: noch nicht abgeschickt. `retry`: abgeschickt, es ist noch etwas
	 * offen (fehlgeschlagen, läuft noch oder Ausgang unklar). `done`: nichts
	 * mehr zu tun. Ab `retry` sind Empfänger und Inhalt gesperrt.
	 *
	 * @type {import('#lib/broadcast/result.js').Phase}
	 */
	let phase = $state('draft');
	const locked = $derived(phase !== 'draft');
	/** Inhalt, mit dem diese Rundmail verschickt wurde. */
	let sentContent = $state(
		/** @type {import('#lib/broadcast/render.js').BroadcastContent | null} */ (null)
	);
	/** Empfänger, an die diese Rundmail ging. Ein erneuter Versuch bleibt bei ihnen. */
	let sentIds = $state(/** @type {Set<string> | null} */ (null));
	/** Davon beim ersten Versand einzeln hinzugefügt (ohne Prüfung der Bedingungen). */
	let sentAddedIds = $state(/** @type {Set<string> | null} */ (null));
	/**
	 * Zeitpunkt aus dem ersten Versand dieser Rundmail. Geht beim erneuten
	 * Versuch wieder mit: ging die Antwort verloren, bevor der Server Zeilen
	 * angelegt hat, ist der erneute Versuch in Wahrheit der erste Versand,
	 * und ohne den Zeitpunkt ginge die geplante Rundmail sofort raus. Gibt es
	 * schon Zeilen, zählt der gespeicherte Zeitpunkt.
	 */
	let sentSchedule = $state(/** @type {{ when: 'now' | 'later', local: string } | null} */ (null));
	// Ab dem Versand: genau die Empfänger dieser Rundmail, die es noch gibt,
	// unabhängig davon, ob sie noch zum Filter passen. Neu passende Konten
	// kommen nicht dazu.
	const fixedRecipients = $derived(
		phase !== 'draft' && sentIds ? users.filter((user) => sentIds?.has(user.id)) : null
	);
	const recipients = $derived(fixedRecipients ?? selection.recipients);
	/** Empfänger dieser Rundmail, die es nicht mehr gibt. */
	const goneCount = $derived(
		fixedRecipients && sentIds ? sentIds.size - fixedRecipients.length : 0
	);
	const tooMany = $derived(rundmail ? recipients.length > rundmail.maxRecipients : false);

	/** Treffer pro Gruppe mit den übrigen Filtern (Einwilligung, E-Mail, Onboarding). */
	const groupCounts = $derived.by(() => {
		/** @type {Record<string, number>} */
		const counts = {};
		const allGroups = { ...filter, groups: AUDIENCE_GROUPS.map((group) => group.value) };
		for (const user of users) {
			if (matchesFilter(user, allGroups)) counts[user.group] = (counts[user.group] ?? 0) + 1;
		}
		return counts;
	});

	const activePreset = $derived(
		AUDIENCE_PRESETS.find(
			(preset) =>
				preset.groups.length === groups.length &&
				preset.groups.every((group) => /** @type {string[]} */ (groups).includes(group))
		)?.value ?? null
	);

	/** @param {(typeof AUDIENCE_PRESETS)[number]} preset */
	function applyPreset(preset) {
		groups = [...preset.groups];
	}

	// Liste
	let search = $state('');
	let shown = $state(50);
	const term = $derived(search.trim().toLowerCase());
	const listed = $derived(
		term
			? users.filter((user) => matchesSearch(user, term)).slice(0, 50)
			: recipients.slice(0, shown)
	);

	/** @param {import('#lib/broadcast/audience.js').AudienceUser} user */
	function toggle(user) {
		toggleUser(user, filter, removed, added);
	}

	function resetChanges() {
		removed.clear();
		added.clear();
	}

	// Inhalt
	let subject = $state('');
	/** @type {import('#lib/broadcast/render.js').BroadcastMode} */
	let mode = $state('text');
	let body = $state('');
	/** @type {HTMLTextAreaElement | undefined} */
	let bodyField = $state();

	const validation = $derived(validateContent({ subject, mode, body }));

	/** @param {string} key */
	function insertPlaceholder(key) {
		const token = `{{${key}}}`;
		const field = bodyField;
		if (!field) {
			body += token;
			return;
		}
		const start = field.selectionStart ?? body.length;
		const end = field.selectionEnd ?? body.length;
		body = body.slice(0, start) + token + body.slice(end);
		requestAnimationFrame(() => {
			field.focus();
			field.setSelectionRange(start + token.length, start + token.length);
		});
	}

	// Vorschau
	/** @type {string | null} */
	let previewUserId = $state(null);
	/** @type {'html' | 'text'} */
	let previewPart = $state('html');
	const sample = $derived(
		(previewUserId && users.find((user) => user.id === previewUserId)) || recipients[0] || null
	);
	// Empfängerunabhängiges (Text-Fassung im HTML-Modus) nur einmal pro Änderung.
	const prepared = $derived(prepareBroadcast({ subject, mode, body }));
	const preview = $derived(renderPrepared(prepared, sample ?? SAMPLE_RECIPIENT));

	// Senden
	//
	// Die broadcastId gehört zum Entwurf, nicht zu den Daten der Seite: nach
	// dem Versand lädt SvelteKit die Daten neu (mit neuer ID), der Entwurf
	// behält aber seine. Ein zweiter Klick ist damit ein erneuter Versuch für
	// genau diese Rundmail (der Server schickt nur Fehlgeschlagene noch einmal),
	// nie eine zweite Rundmail. Eine neue ID gibt es nur über „Neue Rundmail“.
	/** @returns {string} */
	function freshBroadcastId() {
		if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
			return crypto.randomUUID();
		}
		return data.rundmail?.broadcastId ?? '';
	}
	// Erster Entwurf: die ID aus `load` (auf Server und Client dieselbe, also
	// ohne Unterschied beim Hydrieren). Spätere Neuladen der Daten ändern sie
	// nicht.
	const initialBroadcastId = () => data.rundmail?.broadcastId ?? '';
	let broadcastId = $state(initialBroadcastId());
	const postedRecipients = $derived(recipients);
	const postedIds = $derived(postedRecipients.map((user) => user.id));
	// Einzeln hinzugefügt = in der Auswahl, aber nicht im Filter. Für diese
	// prüft der Server Einwilligung und Bestätigung nicht nach. Ab dem Versand
	// zählt, was beim ersten Versand einzeln hinzugefügt war (ein Konto, das
	// inzwischen die Gruppe gewechselt hat, gilt nicht als hinzugefügt).
	const postedAddedIds = $derived(
		fixedRecipients
			? fixedRecipients.filter((user) => sentAddedIds?.has(user.id)).map((user) => user.id)
			: selection.recipients.filter((user) => !matchesFilter(user, filter)).map((user) => user.id)
	);
	const withoutConsent = $derived(postedRecipients.filter((user) => !user.marketing).length);
	const historyRow = $derived(
		rundmail?.history.find((row) => row.broadcastId === broadcastId) ?? null
	);
	/**
	 * Warnung „gleicher Inhalt kürzlich schon verschickt“ für genau diesen
	 * Inhalt. Ändert sich der Inhalt, gilt die Bestätigung nicht mehr.
	 *
	 */
	let duplicate = $state(/** @type {{ message: string, key: string } | null} */ (null));
	let confirmDuplicate = $state(false);
	const contentKey = $derived(
		validation.ok
			? JSON.stringify([
					validation.content.mode,
					validation.content.subject,
					validation.content.body
				])
			: ''
	);
	const duplicateActive = $derived(duplicate !== null && duplicate.key === contentKey);
	/** @type {{ tone: 'info' | 'error', title: string | null, summary: string, detail: string | null } | null} */
	let sendNotice = $state(null);
	const contentChanged = $derived(
		sentContent !== null &&
			(!validation.ok ||
				validation.content.subject !== sentContent.subject ||
				validation.content.mode !== sentContent.mode ||
				validation.content.body !== sentContent.body)
	);

	let code = $state('');
	/** @type {Record<string, boolean>} */
	let submitting = $state({});

	// Zeitpunkt
	//
	// „Später senden“ schickt die Wiener Ortszeit aus dem Feld. Der Server
	// rechnet sie selbst um und prüft sie vor dem Code; die Prüfung hier ist
	// nur für Knopf und Hinweis. Gilt nur für den ersten Versand, ein
	// erneuter Versuch bleibt beim gespeicherten Zeitpunkt der Rundmail.
	let sendWhen = $state(/** @type {'now' | 'later'} */ ('now'));
	let scheduledLocal = $state('');
	let now = $state(Date.now());
	$effect(() => {
		const timer = setInterval(() => (now = Date.now()), 30_000);
		return () => clearInterval(timer);
	});
	const planning = $derived(phase === 'draft' && sendWhen === 'later');
	const schedule = $derived(planning ? parseSchedule(scheduledLocal, now) : null);
	const plannedAt = $derived(schedule?.ok ? schedule.scheduledAt : null);
	/** Zeitpunkt dieser Rundmail laut Datenbank (ab dem ersten Versand). */
	const storedSchedule = $derived(historyRow?.scheduledAt ?? null);

	function restoreContent() {
		if (!sentContent) return;
		subject = sentContent.subject;
		mode = sentContent.mode;
		body = sentContent.body;
	}

	function startNew() {
		if (
			phase === 'retry' &&
			!window.confirm(
				'Diese Rundmail ist noch nicht abgeschlossen. Wenn du eine neue startest, kannst du ihre fehlgeschlagenen Mails hier nicht mehr erneut senden. Trotzdem neu anfangen?'
			)
		) {
			return;
		}
		broadcastId = freshBroadcastId();
		phase = 'draft';
		sentContent = null;
		sentIds = null;
		sentAddedIds = null;
		sentSchedule = null;
		duplicate = null;
		confirmDuplicate = false;
		sendNotice = null;
		subject = '';
		body = '';
		mode = 'text';
		code = '';
		sendWhen = 'now';
		scheduledLocal = '';
		resetChanges();
	}

	/**
	 * Enter in einem Eingabefeld (Suche, Betreff, Code) schickt das Formular
	 * nie ab, weder Testmail noch Versand. Abgeschickt wird nur per Klick.
	 *
	 * @param {KeyboardEvent} event
	 */
	function blockImplicitSubmit(event) {
		if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
			event.preventDefault();
		}
	}

	const UNCERTAIN =
		'Die Antwort auf den Versand ist nicht angekommen, etwa wegen eines Zeitlimits. Der Versand kann im Hintergrund noch laufen. Den Stand siehst du unten unter „Bisherige Rundmails“. Erneut senden ist sicher: wer die Mail schon hat, bekommt sie nicht noch einmal.';

	/** @type {import('./$types').SubmitFunction} */
	const onSubmit = ({ action, cancel }) => {
		const kind = action.search.includes('/send') ? 'send' : 'test';
		const submitted = validation.ok ? validation.content : null;
		const submittedId = broadcastId;
		const submittedIds = new Set(postedIds);
		const submittedAddedIds = new Set(postedAddedIds);
		const submittedKey = contentKey;
		const submittedSchedule =
			phase === 'draft'
				? { when: sendWhen, local: sendWhen === 'later' ? scheduledLocal : '' }
				: sentSchedule;
		if (kind === 'send') {
			const count = formatNumber(postedIds.length);
			const consent =
				withoutConsent > 0
					? ` Davon ${formatNumber(withoutConsent)} ohne Marketing-Einwilligung.`
					: '';
			const failed = historyRow?.failed ?? 0;
			const question =
				phase !== 'draft'
					? `${failed > 0 ? `Bis zu ${formatNumber(failed)}` : 'Die'} fehlgeschlagenen Mails der Rundmail „${subject.trim()}“ erneut senden? Neue Empfänger kommen nicht dazu, und wer die Mail schon hat, bekommt sie nicht noch einmal.`
					: plannedAt
						? `Rundmail „${subject.trim()}“ für ${formatDateTimeLong(plannedAt)} an ${count} Empfänger planen?${consent} Die Mails gehen jetzt an Lettermint und lassen sich hier nicht mehr absagen.`
						: `Rundmail „${subject.trim()}“ jetzt an ${count} Empfänger senden?${consent}`;
			if (!window.confirm(question)) {
				cancel();
				return;
			}
			sendNotice = null;
		}
		submitting[kind] = true;
		return async ({ result, update }) => {
			try {
				if (kind === 'test') {
					await update({ reset: false });
					return;
				}
				if (result.type === 'error') {
					// Nie auf die Fehlerseite: Formular und Entwurf bleiben.
					const status = result.status ?? /** @type {any} */ (result.error)?.status;
					if (!isUncertainError(status)) {
						// 4xx (2FA weg, CSRF, Anfrage zu groß): der Versand lief nicht.
						sendNotice = {
							tone: 'error',
							title: null,
							summary: `Nicht verschickt: ${/** @type {any} */ (result.error)?.message ?? `Fehler ${status}`}. Lad die Seite neu, wenn das so bleibt.`,
							detail: null
						};
						return;
					}
					// 5xx oder keine Antwort (etwa Proxy-Zeitlimit): der Versand kann
					// noch laufen.
					sendNotice = { tone: 'error', title: 'Ausgang offen', summary: UNCERTAIN, detail: null };
					if (submittedId === broadcastId) {
						phase = 'retry';
						sentContent ??= submitted;
						sentIds ??= submittedIds;
						sentAddedIds ??= submittedAddedIds;
						sentSchedule ??= submittedSchedule;
					}
					await refreshAll().catch(() => {});
					return;
				}
				if (result.type === 'success') {
					const outcome = /** @type {any} */ (result.data);
					if (outcome?.result && outcome.broadcastId === broadcastId) {
						const described = describeResult(outcome.result, rundmail?.maxAttempts ?? 3);
						sendNotice = {
							tone: described.tone,
							title: described.title,
							summary: described.summary,
							detail: outcome.result.error ?? null
						};
						sentContent = submitted;
						sentIds ??= submittedIds;
						sentAddedIds ??= submittedAddedIds;
						sentSchedule ??= submittedSchedule;
						phase = phaseAfter(outcome.result);
						duplicate = null;
						confirmDuplicate = false;
					}
					await update({ reset: false });
					return;
				}
				if (result.type === 'failure') {
					const failure = /** @type {any} */ (result.data);
					sendNotice = {
						tone: 'error',
						title: null,
						summary: failure?.error ?? 'Das hat nicht geklappt.',
						detail: null
					};
					// Nichts zu senden: abgeschlossen nur, wenn auch nichts mehr läuft.
					if (failure?.nothingToSend && phase !== 'draft' && submittedId === broadcastId) {
						phase = phaseAfter({ inProgress: Number(failure.inProgress ?? 0) });
					}
					// Gesperrt nach einer verlorenen Antwort, aber laut Server gibt es
					// noch keine Zeilen und die Auswahl passt nicht mehr: zurück in den
					// Entwurf (Inhalt und ID bleiben), damit die Auswahl anpassbar ist.
					if (failure?.started === false && phase !== 'draft' && submittedId === broadcastId) {
						phase = 'draft';
						sentContent = null;
						sentIds = null;
						sentAddedIds = null;
						sentSchedule = null;
					}
					if (failure?.duplicate) {
						// Der Hinweis mit Bestätigung steht beim Senden.
						sendNotice = null;
						duplicate = { message: failure.duplicate.message, key: submittedKey };
						confirmDuplicate = false;
					}
					if (failure?.maybeSent && submittedId === broadcastId) {
						phase = 'retry';
						sentContent ??= submitted;
						sentIds ??= submittedIds;
						sentAddedIds ??= submittedAddedIds;
						sentSchedule ??= submittedSchedule;
					}
					// Bei Konflikten (Auswahl, Konten, Stand der Rundmail) die Daten
					// neu laden, damit die Seite den aktuellen Stand zeigt. Die
					// broadcastId des Entwurfs bleibt.
					await update({
						reset: false,
						refreshAll: result.status === 409 || Boolean(failure?.maybeSent)
					});
					return;
				}
				await update({ reset: false });
			} finally {
				pruneIds(removed, users);
				pruneIds(added, users);
				if (previewUserId && !users.some((user) => user.id === previewUserId)) {
					previewUserId = null;
				}
				submitting[kind] = false;
				if (kind === 'send') code = '';
			}
		};
	};

	const inputClass =
		'h-control rounded-md border border-ink-200 bg-white px-3.5 text-[15px] text-ink outline-none placeholder:text-ink-400 focus:border-ink-400 focus:shadow-[var(--focus-ring)]';
	const segmentClass =
		'cursor-pointer rounded-[7px] px-3 py-1.5 text-sm font-medium text-ink-500 transition-[background,color,box-shadow] duration-150 has-[:checked]:bg-white has-[:checked]:font-semibold has-[:checked]:text-ink has-[:checked]:shadow-segment has-[:focus-visible]:shadow-[var(--focus-ring)]';
	const headClass = 'text-label px-1 pb-2 text-left font-semibold text-ink-500';
</script>

<svelte:head>
	<title>Rundmail | Konta Admin</title>
</svelte:head>

<PageHeader
	title="Rundmail."
	description="Eine Mail an viele Konten, zum Beispiel eine Aktion zu Weihnachten. Du wählst die Empfänger über Gruppen und einzeln, schreibst den Inhalt und schickst dir zuerst eine Testmail. Der Versand braucht einen frischen Code aus deiner Authenticator-App."
/>

{#if data.access.status === 'unconfigured' && 'missing' in data.access}
	<Notice tone="error" title="Rundmail ist nicht eingerichtet">
		Es fehlt {data.access.missing.join(', ')}. Was du dafür brauchst, steht im README.
	</Notice>
{:else if data.access.status === 'needs-2fa'}
	<Notice tone="error" title="2FA fehlt">
		Rundmails gehen nur mit 2FA an deinem Konta-Konto. Aktiviere sie in Konta unter Einstellungen
		und melde dich danach hier neu an.
	</Notice>
{:else if rundmail}
	<!-- multipart: bis zu 5000 IDs und 100.000 Zeichen HTML wären urlencoded
	     ein Vielfaches größer (siehe BODY_SIZE_LIMIT im README). -->
	{#if rundmail.unclearTotal > 0}
		<Notice tone="error" title="Ausgang unklar" class="mb-4">
			{rundmail.unclearTotal === 1
				? '1 Mail aus Rundmails hat einen unklaren Ausgang.'
				: `${formatNumber(rundmail.unclearTotal)} Mails aus Rundmails haben einen unklaren Ausgang.`}
			Bitte in Lettermint prüfen, ob sie raus sind. Sie werden nie automatisch erneut gesendet.
			<a
				href={resolve('/(admin)/mails?typ=broadcast')}
				class="focus-ring rounded-sm font-medium text-violet-700 hover:underline"
				>Im Mail-Protokoll ansehen</a
			>
		</Notice>
	{/if}

	<!-- Nur Enter abfangen, die Felder bleiben normal bedienbar. -->
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
	<form
		method="POST"
		action="?/send"
		enctype="multipart/form-data"
		use:enhance={onSubmit}
		onkeydown={blockImplicitSubmit}
		class="flex flex-col gap-4"
	>
		<input type="hidden" name="broadcastId" value={broadcastId} />
		<input type="hidden" name="ids" value={postedIds.join(',')} />
		<input type="hidden" name="expectedCount" value={postedIds.length} />
		<input type="hidden" name="filterGroups" value={groups.join(',')} />
		<input type="hidden" name="marketingOnly" value={marketingOnly ? '1' : '0'} />
		<input type="hidden" name="verifiedOnly" value={verifiedOnly ? '1' : '0'} />
		<input type="hidden" name="onboarding" value={onboarding} />
		<input type="hidden" name="addedIds" value={postedAddedIds.join(',')} />
		{#if phase !== 'draft' && sentSchedule}
			<input type="hidden" name="when" value={sentSchedule.when} />
			<input type="hidden" name="scheduledLocal" value={sentSchedule.local} />
		{/if}
		<input
			type="hidden"
			name="confirmDuplicate"
			value={duplicateActive && confirmDuplicate ? '1' : ''}
		/>
		{#if locked}
			<!-- Gesperrte Radios werden nicht mitgeschickt. -->
			<input type="hidden" name="mode" value={mode} />
		{/if}
		<input type="hidden" name="removedCount" value={selection.removed} />
		<input type="hidden" name="sampleUserId" value={sample?.id ?? ''} />

		<div class="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
			<!-- Empfänger -->
			<div class="flex min-w-0 flex-col gap-4">
				<Card title="Empfänger">
					<div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
						<span class="tnum text-[30px] leading-none font-semibold tracking-[-0.02em] text-ink"
							>{formatNumber(postedIds.length)}</span
						>
						<span class="text-[14px] text-ink-500">
							{#if fixedRecipients}
								Empfänger dieser Rundmail{#if goneCount > 0}, {formatNumber(goneCount)}
									{goneCount === 1 ? 'Konto gibt' : 'Konten gibt'} es nicht mehr{/if}
							{:else}
								Empfänger: {formatNumber(selection.matched)} aus dem Filter{#if selection.removed > 0},
									{formatNumber(selection.removed)} entfernt{/if}{#if selection.added > 0}, {formatNumber(
										selection.added
									)} einzeln hinzugefügt{/if}
							{/if}
						</span>
					</div>
					{#if locked}
						<Notice class="mt-4">
							Die Empfänger dieser Rundmail stehen fest. Ein erneuter Versuch geht nur an sie, neue
							Empfänger brauchen eine neue Rundmail.
						</Notice>
					{/if}
					{#if !locked && (selection.removed > 0 || selection.added > 0)}
						<button
							type="button"
							class="focus-ring mt-2 cursor-pointer rounded-sm border-0 bg-transparent p-0 text-[13px] font-medium text-violet-700 hover:underline"
							onclick={resetChanges}>Einzelne Änderungen zurücksetzen</button
						>
					{/if}
					{#if tooMany}
						<Notice tone="error" class="mt-4">
							Höchstens {formatNumber(rundmail.maxRecipients)} Empfänger pro Rundmail.
						</Notice>
					{/if}

					<!-- Ab dem Versand gesperrt: ein disabled fieldset sperrt alle Felder darin. -->
					<fieldset disabled={locked} class="m-0 min-w-0 border-0 p-0 disabled:opacity-60">
						<div class="mt-5 border-t border-ink-100 pt-5">
							<p class="text-label m-0 mb-2 text-ink-500">Vorlagen</p>
							<div class="inline-flex max-w-full flex-wrap gap-0.5 rounded-md bg-ink-100/70 p-1">
								{#each AUDIENCE_PRESETS as preset (preset.value)}
									<button
										type="button"
										aria-pressed={activePreset === preset.value}
										onclick={() => applyPreset(preset)}
										class="focus-ring cursor-pointer rounded-[7px] border-0 px-3 py-1.5 text-sm whitespace-nowrap transition-[background,color,box-shadow] duration-150 {activePreset ===
										preset.value
											? 'bg-white font-semibold text-ink shadow-segment'
											: 'bg-transparent font-medium text-ink-500 hover:text-ink'}"
										>{preset.label}</button
									>
								{/each}
							</div>
						</div>

						<fieldset class="m-0 mt-5 border-0 p-0">
							<legend class="text-label mb-2 p-0 text-ink-500">Abo</legend>
							<div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
								{#each AUDIENCE_GROUPS as group (group.value)}
									<label
										class="flex cursor-pointer items-center gap-3 rounded-md border border-ink/7 px-3.5 py-2.5 hover:bg-violet-50"
									>
										<input
											type="checkbox"
											value={group.value}
											bind:group={groups}
											class="size-4 accent-ink"
										/>
										<span class="min-w-0 flex-1 text-[14px] font-semibold text-ink"
											>{group.label}</span
										>
										<span class="tnum text-[13px] text-ink-500"
											>{formatNumber(groupCounts[group.value] ?? 0)}</span
										>
									</label>
								{/each}
							</div>
						</fieldset>

						<div class="mt-5 flex flex-col gap-2">
							<p class="text-label m-0 text-ink-500">Bedingungen</p>
							<label class="flex cursor-pointer items-center gap-3 text-[14px] text-ink">
								<input type="checkbox" bind:checked={marketingOnly} class="size-4 accent-ink" />
								Nur mit Marketing-Einwilligung
							</label>
							<label class="flex cursor-pointer items-center gap-3 text-[14px] text-ink">
								<input type="checkbox" bind:checked={verifiedOnly} class="size-4 accent-ink" />
								Nur bestätigte E-Mail
							</label>
							{#if !marketingOnly}
								<Notice class="mt-1">
									Ohne Einwilligung dürfen nur Mails raus, die keine Werbung sind, etwa wichtige
									Änderungen am Produkt.
								</Notice>
							{/if}
						</div>

						<fieldset class="m-0 mt-5 border-0 p-0">
							<legend class="text-label mb-2 p-0 text-ink-500">Onboarding</legend>
							<div class="inline-flex gap-0.5 rounded-md bg-ink-100/70 p-1">
								{#each ONBOARDING_OPTIONS as option (option.value)}
									<label class={segmentClass}>
										<input
											type="radio"
											value={option.value}
											bind:group={onboarding}
											class="sr-only"
										/>
										{option.label}
									</label>
								{/each}
							</div>
						</fieldset>
					</fieldset>
				</Card>

				<Card title="Empfängerliste">
					<div class="relative">
						<Search
							size={18}
							strokeWidth={1.75}
							class="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-ink-400"
						/>
						<input
							type="search"
							bind:value={search}
							placeholder="Konto suchen, um es hinzuzufügen oder zu entfernen"
							aria-label="Konto suchen"
							class="{inputClass} w-full pl-10"
						/>
					</div>
					<p class="m-0 mt-2 text-[13px] text-ink-500">
						{#if term}
							Suche in allen Konten. Mit dem Häkchen nimmst du ein Konto in die Auswahl auf oder
							heraus.
						{:else}
							Alle ausgewählten Empfänger. Entfernst du jemanden, bleibt er auch bei einem anderen
							Filter draußen.
						{/if}
					</p>

					{#if listed.length === 0}
						<p class="m-0 mt-4 text-[14px] text-ink-500">
							{term ? 'Kein Konto gefunden.' : 'Niemand ausgewählt.'}
						</p>
					{:else}
						<ul class="m-0 mt-3 list-none divide-y divide-ink-100 p-0">
							{#each listed as user (user.id)}
								{@const checked = fixedRecipients
									? (sentIds?.has(user.id) ?? false)
									: isSelected(user, filter, removed, added)}
								{@const inFilter = matchesFilter(user, filter)}
								<li class="flex items-center gap-3 py-2.5">
									<input
										type="checkbox"
										{checked}
										onchange={() => toggle(user)}
										disabled={locked}
										aria-label="{user.firstName} {user.lastName} {checked
											? 'entfernen'
											: 'hinzufügen'}"
										class="size-4 shrink-0 accent-ink"
									/>
									<span class="min-w-0 flex-1">
										<span class="flex min-w-0 items-center gap-2">
											<a
												href={resolve('/(admin)/nutzer/[id]', { id: user.id })}
												class="focus-ring truncate rounded-sm text-[14px] font-semibold text-ink hover:text-violet-700"
												>{`${user.firstName} ${user.lastName}`.trim() || 'Ohne Namen'}</a
											>
											{#if !fixedRecipients && !inFilter && checked}<Badge tone="soft"
													>Hinzugefügt</Badge
												>{/if}
											{#if !fixedRecipients && inFilter && !checked}<Badge tone="neutral"
													>Entfernt</Badge
												>{/if}
										</span>
										<span class="block truncate text-[12.5px] text-ink-500"
											>{user.email}{user.companyName ? ` · ${user.companyName}` : ''}</span
										>
										<span class="mt-0.5 flex flex-wrap gap-x-2 text-[12px] text-ink-500">
											<span>{groupLabel(user.group)}</span>
											{#if !user.marketing}<span class="text-violet-700">Keine Einwilligung</span
												>{/if}
											{#if !user.verified}<span class="text-violet-700">E-Mail nicht bestätigt</span
												>{/if}
										</span>
									</span>
									<button
										type="button"
										class="focus-ring inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent {sample?.id ===
										user.id
											? 'text-violet-700'
											: 'text-ink-400 hover:bg-violet-50 hover:text-ink'}"
										title="Als Vorschau verwenden"
										aria-label="Vorschau für {user.firstName} {user.lastName}"
										aria-pressed={sample?.id === user.id}
										onclick={() => (previewUserId = user.id)}
									>
										<Eye size={17} strokeWidth={1.75} />
									</button>
								</li>
							{/each}
						</ul>
						{#if !term && recipients.length > shown}
							<Button variant="ghost" size="sm" class="mt-2" onclick={() => (shown += 100)}
								>Weitere anzeigen ({formatNumber(recipients.length - shown)})</Button
							>
						{/if}
					{/if}
				</Card>
			</div>

			<!-- Inhalt und Vorschau -->
			<div class="flex min-w-0 flex-col gap-4">
				<Card title="Inhalt">
					<div class="flex flex-col gap-4">
						<label class="flex flex-col gap-1.5">
							<span class="text-sm font-semibold text-ink">Betreff</span>
							<input
								name="subject"
								readonly={locked}
								bind:value={subject}
								maxlength={MAX_SUBJECT_LENGTH}
								required
								autocomplete="off"
								class="{inputClass} w-full"
							/>
						</label>

						<fieldset class="m-0 border-0 p-0">
							<legend class="mb-1.5 p-0 text-sm font-semibold text-ink">Format</legend>
							<div class="inline-flex gap-0.5 rounded-md bg-ink-100/70 p-1">
								<label class={segmentClass}>
									<input
										type="radio"
										name="mode"
										value="text"
										bind:group={mode}
										disabled={locked}
										class="sr-only"
									/>
									Text
								</label>
								<label class={segmentClass}>
									<input
										type="radio"
										name="mode"
										value="html"
										bind:group={mode}
										disabled={locked}
										class="sr-only"
									/>
									HTML
								</label>
							</div>
						</fieldset>

						<label class="flex flex-col gap-1.5">
							<span class="text-sm font-semibold text-ink">Inhalt</span>
							<textarea
								name="body"
								readonly={locked}
								bind:value={body}
								bind:this={bodyField}
								rows="14"
								maxlength={MAX_BODY_LENGTH}
								required
								placeholder={mode === 'text'
									? 'Hallo {{firstName}},\n\n…'
									: '<p>Hallo {{firstName}},</p>\n<p>…</p>'}
								class="min-h-[240px] w-full rounded-md border border-ink-200 bg-white px-3.5 py-3 font-mono text-[13.5px] leading-relaxed text-ink outline-none placeholder:text-ink-400 focus:border-ink-400 focus:shadow-[var(--focus-ring)]"
							></textarea>
						</label>

						<div class="flex flex-wrap items-center gap-2">
							<span class="text-[13px] text-ink-500">Platzhalter:</span>
							{#each PLACEHOLDERS as placeholder (placeholder.key)}
								<button
									type="button"
									class="focus-ring cursor-pointer rounded-md border border-ink-200 bg-white px-2 py-1 font-mono text-[12.5px] text-ink hover:bg-violet-50"
									title={placeholder.label}
									onclick={() => insertPlaceholder(placeholder.key)}
									disabled={locked}>{`{{${placeholder.key}}}`}</button
								>
							{/each}
						</div>
						<p class="m-0 text-[13px] text-ink-500">
							{#if mode === 'text'}
								Aus dem Text wird automatisch eine einfache HTML-Fassung mit Absätzen und Links.
								Platzhalter gehen nicht in Adressen, lass dazwischen ein Leerzeichen.
							{:else}
								Die Text-Fassung für Mailprogramme ohne HTML entsteht automatisch. Platzhalter
								werden in HTML sicher eingesetzt.
							{/if}
						</p>
					</div>
				</Card>

				<Card title="Vorschau">
					{#snippet action()}
						<div class="inline-flex gap-0.5 rounded-md bg-ink-100/70 p-1">
							{#each [{ value: 'html', label: 'HTML' }, { value: 'text', label: 'Text' }] as part (part.value)}
								<button
									type="button"
									aria-pressed={previewPart === part.value}
									onclick={() => (previewPart = /** @type {'html' | 'text'} */ (part.value))}
									class="focus-ring cursor-pointer rounded-[7px] border-0 px-3 py-1.5 text-sm transition-[background,color,box-shadow] duration-150 {previewPart ===
									part.value
										? 'bg-white font-semibold text-ink shadow-segment'
										: 'bg-transparent font-medium text-ink-500 hover:text-ink'}"
									>{part.label}</button
								>
							{/each}
						</div>
					{/snippet}
					<dl class="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-[14px]">
						<dt class="text-ink-500">Von</dt>
						<dd class="m-0 truncate text-ink">{rundmail.from}</dd>
						{#if rundmail.replyTo}
							<dt class="text-ink-500">Antwort an</dt>
							<dd class="m-0 truncate text-ink">{rundmail.replyTo}</dd>
						{/if}
						<dt class="text-ink-500">An</dt>
						<dd class="m-0 truncate text-ink">
							{#if sample}
								{sample.firstName}
								{sample.lastName} &lt;{sample.email}&gt;
							{:else}
								Max Muster (Beispiel)
							{/if}
						</dd>
						<dt class="text-ink-500">Betreff</dt>
						<dd class="m-0 truncate font-semibold text-ink">{preview.subject || '—'}</dd>
					</dl>
					<div class="mt-4 overflow-hidden rounded-md border border-ink-100">
						{#if previewPart === 'html'}
							<!-- Fremdes HTML nur im vollständig abgeschotteten iframe: keine Skripte, kein Same-Origin. -->
							<iframe
								title="Vorschau der Mail"
								sandbox=""
								referrerpolicy="no-referrer"
								srcdoc={preview.html}
								class="block h-[480px] w-full bg-white"
							></iframe>
						{:else}
							<pre
								class="m-0 h-[480px] overflow-auto bg-white p-4 font-mono text-[13px] leading-relaxed whitespace-pre-wrap text-ink">{preview.text}</pre>
						{/if}
					</div>
					<p class="m-0 mt-3 text-[13px] text-ink-500">
						Lettermint hängt beim Versand über die Broadcast-Route einen Abmeldelink an. Abgemeldete
						Adressen überspringt Lettermint von selbst.
					</p>
				</Card>

				<Card title="Senden">
					{#if form?.action === 'test' && 'error' in form}
						<Notice tone="error" class="mb-4">{form.error}</Notice>
					{:else if form?.action === 'test' && 'success' in form}
						<Notice class="mb-4">{form.success}</Notice>
					{/if}
					{#if sendNotice}
						<Notice tone={sendNotice.tone} title={sendNotice.title ?? undefined} class="mb-4">
							{sendNotice.summary}
							{#if sendNotice.detail}<br />{sendNotice.detail}{/if}
						</Notice>
					{/if}

					{#if !validation.ok && (subject || body)}
						<p class="m-0 mb-4 text-[13.5px] text-error">{validation.error}</p>
					{/if}

					<div class="flex flex-col gap-2">
						<p class="m-0 text-[14px] text-ink-500">
							Die Testmail geht nur an dich ({rundmail.me.email}), mit „[Test]“ im Betreff und den
							Platzhaltern wie in der Vorschau.
						</p>
						<div>
							<Button
								type="submit"
								variant="secondary"
								icon={FlaskConical}
								formaction="?/test"
								formnovalidate
								disabled={!validation.ok || submitting.test}>Testmail an mich</Button
							>
						</div>
					</div>

					{#if duplicateActive && duplicate}
						<Notice tone="error" title="Dieser Inhalt ging schon raus" class="mt-5">
							{duplicate.message}
							<label class="mt-3 flex items-center gap-2 font-medium text-ink">
								<input type="checkbox" bind:checked={confirmDuplicate} class="accent-violet-700" />
								Trotzdem noch einmal senden
							</label>
						</Notice>
					{/if}

					{#if phase === 'done'}
						<div class="mt-5 flex flex-col gap-3 border-t border-ink-100 pt-5">
							<p class="m-0 text-[14px] text-ink-500">
								Diese Rundmail ist abgeschlossen. Für die nächste startest du einen neuen Entwurf.
							</p>
							<div>
								<Button type="button" variant="inverse" onclick={startNew}>Neue Rundmail</Button>
							</div>
						</div>
					{:else}
						{#if phase === 'retry'}
							<p class="m-0 mt-5 text-[14px] text-ink-500">
								Erneut senden schickt nur die fehlgeschlagenen Mails dieser Rundmail noch einmal, an
								dieselben Empfänger. Wer sie schon hat, bekommt sie nicht doppelt. Es braucht einen
								frischen Code. Für neue Empfänger oder einen anderen Inhalt startest du eine neue
								Rundmail.
							</p>
							<div class="mt-3">
								<Button type="button" variant="secondary" onclick={startNew}>Neue Rundmail</Button>
							</div>
							{#if storedSchedule}
								<Notice class="mt-3">
									{#if isScheduledAhead(storedSchedule, now)}
										{describeSchedule(storedSchedule)}. Erneut gesendete Mails gehen zum selben
										Zeitpunkt raus.
									{:else}
										Der geplante Zeitpunkt ({formatDateTimeLong(storedSchedule)}) ist vorbei. Erneut
										gesendete Mails gehen sofort raus.
									{/if}
								</Notice>
							{/if}
							{#if contentChanged}
								<Notice tone="error" class="mt-3">
									Du hast Betreff, Format oder Inhalt geändert. Fehlgeschlagene gehen nur mit dem
									ursprünglichen Inhalt erneut raus.
									<button
										type="button"
										class="focus-ring cursor-pointer rounded-sm border-0 bg-transparent p-0 font-medium text-violet-700 hover:underline"
										onclick={restoreContent}>Ursprünglichen Inhalt wiederherstellen</button
									>
								</Notice>
							{/if}
						{/if}
						{#if phase === 'draft'}
							<div class="mt-5 flex flex-col gap-3 border-t border-ink-100 pt-5">
								<fieldset class="m-0 border-0 p-0">
									<legend class="mb-1.5 p-0 text-sm font-semibold text-ink">Zeitpunkt</legend>
									<div class="inline-flex gap-0.5 rounded-md bg-ink-100/70 p-1">
										<label class={segmentClass}>
											<input
												type="radio"
												name="when"
												value="now"
												bind:group={sendWhen}
												class="sr-only"
											/>
											Jetzt senden
										</label>
										<label class={segmentClass}>
											<input
												type="radio"
												name="when"
												value="later"
												bind:group={sendWhen}
												class="sr-only"
											/>
											Später senden
										</label>
									</div>
								</fieldset>
								{#if sendWhen === 'later'}
									<label class="flex flex-col gap-1.5">
										<span class="text-sm font-semibold text-ink"
											>Datum und Uhrzeit (Wiener Zeit)</span
										>
										<input
											type="datetime-local"
											name="scheduledLocal"
											bind:value={scheduledLocal}
											min={toLocalInputValue(now + SCHEDULE_MIN_LEAD_MS)}
											max={toLocalInputValue(now + SCHEDULE_MAX_LEAD_MS)}
											class="{inputClass} tnum w-full sm:w-[240px]"
										/>
									</label>
									{#if schedule && !schedule.ok && scheduledLocal}
										<p class="m-0 text-[13.5px] text-error">{schedule.error}</p>
									{/if}
									<Notice>
										Frühestens in {SCHEDULE_MIN_LEAD_MS / 60_000} Minuten, höchstens {SCHEDULE_MAX_LEAD_DAYS}
										Tage im Voraus. Die Mails gehen gleich an Lettermint und werden dort zum Zeitpunkt
										verschickt. Empfänger, Adressen und Einwilligungen gelten so, wie sie jetzt sind.
										Absagen oder ändern geht hier danach nicht mehr, nur in Lettermint pro Mail. Planen
										braucht dort den Tarif Growth oder Pro.
									</Notice>
								{/if}
							</div>
						{/if}
						<div
							class="mt-5 flex flex-col gap-3 border-t border-ink-100 pt-5 sm:flex-row sm:items-end"
						>
							<label class="flex flex-col gap-1.5">
								<span class="text-sm font-semibold text-ink">Bestätigungscode</span>
								<input
									name="code"
									bind:value={code}
									inputmode="numeric"
									autocomplete="one-time-code"
									pattern="[0-9 ]*"
									maxlength="7"
									class="{inputClass} tnum w-full tracking-[0.2em] sm:w-[160px]"
								/>
							</label>
							<Button
								type="submit"
								variant="inverse"
								icon={Send}
								disabled={!validation.ok ||
									postedIds.length === 0 ||
									tooMany ||
									(duplicateActive && !confirmDuplicate) ||
									contentChanged ||
									(planning && !plannedAt) ||
									code.replace(/\s/g, '').length !== 6 ||
									submitting.send}
							>
								{#if phase === 'retry'}
									Fehlgeschlagene erneut senden
								{:else if planning && plannedAt}
									{scheduleButtonLabel(plannedAt)}
								{:else if planning}
									Zeitpunkt wählen
								{:else}
									An {formatNumber(postedIds.length)} Empfänger senden
								{/if}
							</Button>
						</div>
					{/if}
				</Card>
			</div>
		</div>
	</form>

	<Card title="Bisherige Rundmails" class="mt-4">
		{#snippet action()}
			<a
				href={resolve('/(admin)/mails?typ=broadcast')}
				class="focus-ring rounded-sm text-[13.5px] font-medium text-violet-700 hover:underline"
				>Alle im Mail-Protokoll</a
			>
		{/snippet}
		{#if rundmail.history.length === 0}
			<p class="m-0 text-[14px] text-ink-500">Noch keine Rundmail verschickt.</p>
		{:else}
			<div class="-mx-1 overflow-x-auto">
				<table class="w-full border-collapse text-[13.5px]">
					<thead>
						<tr class="border-b border-ink-100">
							<th class={headClass}>Datum</th>
							<th class={headClass}>Betreff</th>
							<th class={headClass}>Von</th>
							<th class="{headClass} text-right">Empfänger</th>
							<th class="{headClass} text-right">Versendet</th>
							<th class="{headClass} text-right">Fehler</th>
							<th class="{headClass} text-right">Offen</th>
							<th class="{headClass} text-right">Unklar</th>
						</tr>
					</thead>
					<tbody>
						{#each rundmail.history as row (row.broadcastId)}
							<tr class="border-b border-ink-100 align-top last:border-b-0">
								<td class="tnum px-1 py-2 whitespace-nowrap text-ink-500">
									{formatDateTime(row.createdAt)}
									{#if row.scheduledAt && isScheduledAhead(row.scheduledAt, now)}
										<span class="block text-[12px] font-semibold text-violet-700"
											>{describeSchedule(row.scheduledAt)}</span
										>
									{:else if row.scheduledAt}
										<span class="block text-[12px]"
											>Versand am {formatDateTimeLong(row.scheduledAt)}</span
										>
									{/if}
								</td>
								<td class="max-w-[320px] px-1 py-2">
									<span class="block truncate font-semibold text-ink">{row.subject ?? '—'}</span>
									{#if row.audience}
										<span class="block truncate text-[12px] text-ink-500" title={row.audience}
											>{row.audience}</span
										>
									{/if}
									{#if row.withoutMarketing > 0}
										<span class="block text-[12px] text-ink-500"
											>davon {formatNumber(row.withoutMarketing)} ohne Einwilligung</span
										>
									{/if}
								</td>
								<td class="max-w-[200px] truncate px-1 py-2 text-ink-700"
									>{row.adminEmail ?? '—'}</td
								>
								<td class="tnum px-1 py-2 text-right text-ink">{formatNumber(row.total)}</td>
								<td class="tnum px-1 py-2 text-right text-ink">
									{formatNumber(row.sent)}
									{#if row.sent > 0 && row.scheduledAt && isScheduledAhead(row.scheduledAt, now)}
										<span
											class="block text-[12px] text-violet-700"
											title="An Lettermint übergeben, verschickt wird zum geplanten Zeitpunkt."
											>übergeben</span
										>
									{/if}
								</td>
								<td
									class="tnum px-1 py-2 text-right {row.failed
										? 'font-semibold text-error'
										: 'text-ink-300'}">{formatNumber(row.failed)}</td
								>
								<td
									class="tnum px-1 py-2 text-right {row.pending - row.unclear
										? 'font-semibold text-violet-700'
										: 'text-ink-300'}">{formatNumber(row.pending - row.unclear)}</td
								>
								<td
									class="tnum px-1 py-2 text-right {row.unclear
										? 'font-semibold text-error'
										: 'text-ink-300'}"
									title="Unklar, ob Lettermint sie angenommen hat. Bitte dort prüfen."
									>{formatNumber(row.unclear)}</td
								>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{/if}
	</Card>
{/if}
