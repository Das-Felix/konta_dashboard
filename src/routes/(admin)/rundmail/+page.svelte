<script>
	import { enhance } from '$app/forms';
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
	import { formatDateTime, formatNumber } from '#lib/format.js';
	import {
		AUDIENCE_GROUPS,
		AUDIENCE_PRESETS,
		DEFAULT_FILTER,
		ONBOARDING_OPTIONS,
		describeFilter,
		groupLabel,
		isSelected,
		matchesFilter,
		matchesSearch,
		selectRecipients
	} from '#lib/broadcast/audience.js';
	import {
		MAX_BODY_LENGTH,
		MAX_SUBJECT_LENGTH,
		PLACEHOLDERS,
		renderBroadcast,
		validateContent
	} from '#lib/broadcast/render.js';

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
	const recipientIds = $derived(selection.recipients.map((user) => user.id));
	const audienceText = $derived(describeFilter(filter, selection));
	const tooMany = $derived(rundmail ? selection.recipients.length > rundmail.maxRecipients : false);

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
			: selection.recipients.slice(0, shown)
	);

	/** @param {import('#lib/broadcast/audience.js').AudienceUser} user */
	function toggle(user) {
		if (matchesFilter(user, filter)) {
			if (removed.has(user.id)) removed.delete(user.id);
			else removed.add(user.id);
		} else if (added.has(user.id)) {
			added.delete(user.id);
		} else {
			added.add(user.id);
		}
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
	const DUMMY = { id: '', firstName: 'Max', lastName: 'Muster', companyName: 'Muster GmbH' };
	const sample = $derived(
		(previewUserId && users.find((user) => user.id === previewUserId)) ||
			selection.recipients[0] ||
			null
	);
	const preview = $derived(renderBroadcast({ subject, mode, body }, sample ?? DUMMY));

	// Senden
	let code = $state('');
	/** @type {Record<string, boolean>} */
	let submitting = $state({});

	/** @type {import('./$types').SubmitFunction} */
	const onSubmit = ({ action, cancel }) => {
		const kind = action.search.includes('/send') ? 'send' : 'test';
		if (kind === 'send') {
			const count = formatNumber(recipientIds.length);
			if (!window.confirm(`Rundmail „${subject.trim()}“ jetzt an ${count} Empfänger senden?`)) {
				cancel();
				return;
			}
		}
		submitting[kind] = true;
		return async ({ update }) => {
			await update({ reset: false });
			submitting[kind] = false;
			if (kind === 'send') code = '';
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
	<form method="POST" action="?/send" use:enhance={onSubmit} class="flex flex-col gap-4">
		<input type="hidden" name="broadcastId" value={rundmail.broadcastId} />
		<input type="hidden" name="ids" value={recipientIds.join(',')} />
		<input type="hidden" name="expectedCount" value={recipientIds.length} />
		<input type="hidden" name="audience" value={audienceText} />
		<input type="hidden" name="sampleUserId" value={sample?.id ?? ''} />

		<div class="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
			<!-- Empfänger -->
			<div class="flex min-w-0 flex-col gap-4">
				<Card title="Empfänger">
					<div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
						<span class="tnum text-[30px] leading-none font-semibold tracking-[-0.02em] text-ink"
							>{formatNumber(selection.recipients.length)}</span
						>
						<span class="text-[14px] text-ink-500">
							Empfänger: {formatNumber(selection.matched)} aus dem Filter{#if selection.removed > 0},
								{formatNumber(selection.removed)} entfernt{/if}{#if selection.added > 0}, {formatNumber(
									selection.added
								)} einzeln hinzugefügt{/if}
						</span>
					</div>
					{#if selection.removed > 0 || selection.added > 0}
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
								{@const checked = isSelected(user, filter, removed, added)}
								{@const inFilter = matchesFilter(user, filter)}
								<li class="flex items-center gap-3 py-2.5">
									<input
										type="checkbox"
										{checked}
										onchange={() => toggle(user)}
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
											{#if !inFilter && checked}<Badge tone="soft">Hinzugefügt</Badge>{/if}
											{#if inFilter && !checked}<Badge tone="neutral">Entfernt</Badge>{/if}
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
						{#if !term && selection.recipients.length > shown}
							<Button variant="ghost" size="sm" class="mt-2" onclick={() => (shown += 100)}
								>Weitere anzeigen ({formatNumber(selection.recipients.length - shown)})</Button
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
									<input type="radio" name="mode" value="text" bind:group={mode} class="sr-only" />
									Text
								</label>
								<label class={segmentClass}>
									<input type="radio" name="mode" value="html" bind:group={mode} class="sr-only" />
									HTML
								</label>
							</div>
						</fieldset>

						<label class="flex flex-col gap-1.5">
							<span class="text-sm font-semibold text-ink">Inhalt</span>
							<textarea
								name="body"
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
									>{`{{${placeholder.key}}}`}</button
								>
							{/each}
						</div>
						<p class="m-0 text-[13px] text-ink-500">
							{#if mode === 'text'}
								Aus dem Text wird automatisch eine einfache HTML-Fassung mit Absätzen und Links.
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
					{#if form?.action === 'send' && 'error' in form}
						<Notice tone="error" class="mb-4">{form.error}</Notice>
					{:else if form?.action === 'send' && 'result' in form && form.result}
						<Notice
							tone={form.result.failed > 0 || form.result.unrecorded > 0 ? 'error' : 'info'}
							title={form.result.failed > 0 || form.result.unrecorded > 0
								? 'Rundmail mit Fehlern verschickt'
								: 'Rundmail verschickt'}
							class="mb-4"
						>
							{formatNumber(form.result.sent)} versendet, {formatNumber(form.result.failed)} fehlgeschlagen{#if form.result.skipped > 0},
								{formatNumber(form.result.skipped)} übersprungen (schon verschickt){/if}{#if form.result.unrecorded > 0},
								{formatNumber(form.result.unrecorded)} ohne gespeicherten Status{/if}.
							{#if form.result.error}<br />{form.result.error}{/if}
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
								recipientIds.length === 0 ||
								tooMany ||
								code.replace(/\s/g, '').length !== 6 ||
								submitting.send}
						>
							An {formatNumber(recipientIds.length)} Empfänger senden
						</Button>
					</div>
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
						</tr>
					</thead>
					<tbody>
						{#each rundmail.history as row (row.broadcastId)}
							<tr class="border-b border-ink-100 align-top last:border-b-0">
								<td class="tnum px-1 py-2 whitespace-nowrap text-ink-500"
									>{formatDateTime(row.createdAt)}</td
								>
								<td class="max-w-[320px] px-1 py-2">
									<span class="block truncate font-semibold text-ink">{row.subject ?? '—'}</span>
									{#if row.audience}
										<span class="block truncate text-[12px] text-ink-500" title={row.audience}
											>{row.audience}</span
										>
									{/if}
								</td>
								<td class="max-w-[200px] truncate px-1 py-2 text-ink-700"
									>{row.adminEmail ?? '—'}</td
								>
								<td class="tnum px-1 py-2 text-right text-ink">{formatNumber(row.total)}</td>
								<td class="tnum px-1 py-2 text-right text-ink">{formatNumber(row.sent)}</td>
								<td
									class="tnum px-1 py-2 text-right {row.failed
										? 'font-semibold text-error'
										: 'text-ink-300'}">{formatNumber(row.failed)}</td
								>
								<td
									class="tnum px-1 py-2 text-right {row.pending
										? 'font-semibold text-violet-700'
										: 'text-ink-300'}">{formatNumber(row.pending)}</td
								>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{/if}
	</Card>
{/if}
