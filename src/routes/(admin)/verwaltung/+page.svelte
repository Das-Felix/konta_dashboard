<script>
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import Search from '@lucide/svelte/icons/search';
	import ShieldCheck from '@lucide/svelte/icons/shield-check';
	import Card from '#lib/components/ui/Card.svelte';
	import Badge from '#lib/components/ui/Badge.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Notice from '#lib/components/ui/Notice.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import SubscriptionBadge from '#lib/components/ui/SubscriptionBadge.svelte';
	import UserCell from '#lib/components/ui/UserCell.svelte';
	import { CARD_CLASS } from '#lib/components/ui/card.js';
	import { formatDate } from '#lib/format.js';
	import { FEATURE_FLAG_LABELS, PLAN_LABELS, labelOf } from '#lib/labels.js';

	/** @type {import('./$types').PageProps} */
	let { data, form } = $props();

	const manage = $derived(data.manage);
	const company = $derived(manage?.company ?? null);

	/** @type {Record<string, boolean>} */
	let submitting = $state({});

	/**
	 * Link auf diese Seite mit gewähltem Konto, die Suche bleibt stehen.
	 *
	 * @param {string} companyId
	 */
	function companyHref(companyId) {
		const params = [`firma=${encodeURIComponent(companyId)}`];
		if (manage?.search) params.push(`q=${encodeURIComponent(manage.search)}`);
		return resolve(`/(admin)/verwaltung?${params.join('&')}`);
	}

	/**
	 * Form-Action mit dem gewählten Konto in der URL. `?/flags` allein würde
	 * die Query ersetzen und das Konto nach dem Absenden abwählen.
	 *
	 * @param {'flags' | 'grant' | 'revoke'} action
	 */
	function actionHref(action) {
		return `${companyHref(company?.id ?? '')}&/${action}`;
	}

	/**
	 * @param {'flags' | 'grant' | 'revoke'} action
	 * @returns {import('$app/forms').SubmitFunction}
	 */
	function onSubmit(action) {
		return () => {
			submitting[action] = true;
			return async ({ update }) => {
				await update({ reset: false });
				submitting[action] = false;
			};
		};
	}

	const inputClass =
		'h-control rounded-md border border-ink-200 bg-white px-3.5 text-[15px] text-ink outline-none placeholder:text-ink-400 focus:border-ink-400 focus:shadow-[var(--focus-ring)]';
</script>

<svelte:head>
	<title>Verwaltung | Konta Admin</title>
</svelte:head>

<PageHeader
	title="Verwaltung."
	description="Feature-Flags setzen und Tarife ohne Stripe freischalten. Jede Änderung braucht einen frischen Code aus deiner Authenticator-App und landet im Änderungsprotokoll des Kontos."
/>

{#snippet feedback(/** @type {'flags' | 'grant' | 'revoke'} */ action)}
	{#if form?.action === action && 'error' in form}
		<Notice tone="error" class="mb-4">{form.error}</Notice>
	{:else if form?.action === action && 'success' in form}
		<Notice class="mb-4">{form.success}</Notice>
	{/if}
{/snippet}

{#snippet confirm(
	/** @type {'flags' | 'grant' | 'revoke'} */ action,
	/** @type {string} */ label,
	/** @type {'inverse' | 'secondary'} */ variant
)}
	<div class="mt-5 flex flex-col gap-3 border-t border-ink-100 pt-5 sm:flex-row sm:items-end">
		<label class="flex flex-col gap-1.5">
			<span class="text-sm font-semibold text-ink">Bestätigungscode</span>
			<input
				name="code"
				inputmode="numeric"
				autocomplete="one-time-code"
				pattern="[0-9 ]*"
				maxlength="7"
				required
				class="{inputClass} tnum w-full tracking-[0.2em] sm:w-[160px]"
			/>
		</label>
		<Button type="submit" {variant} disabled={submitting[action]}>{label}</Button>
	</div>
{/snippet}

{#if data.access.status === 'unconfigured' && 'missing' in data.access}
	<Notice tone="error" title="Verwaltung ist nicht eingerichtet">
		Es fehlt {data.access.missing.join(' und ')}. Wie du die Schreibrolle anlegst, steht im README.
	</Notice>
{:else if data.access.status === 'needs-2fa'}
	<Notice tone="error" title="2FA fehlt">
		Änderungen gehen nur mit 2FA an deinem Konta-Konto. Aktiviere sie in Konta unter Einstellungen
		und melde dich danach hier neu an.
	</Notice>
{:else if manage}
	<div class="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
		<div class="flex min-w-0 flex-col gap-4">
			<Card title="Konto suchen">
				<form method="GET" action={resolve('/(admin)/verwaltung')} class="relative" role="search">
					<Search
						size={18}
						strokeWidth={1.75}
						class="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-ink-400"
					/>
					<input
						type="search"
						name="q"
						value={manage.search}
						placeholder="Name, E-Mail, Unternehmen oder ID"
						aria-label="Konto suchen"
						class="{inputClass} w-full pl-10"
					/>
					{#if manage.companyId}<input type="hidden" name="firma" value={manage.companyId} />{/if}
				</form>

				{#if manage.results}
					{#if manage.results.length === 0}
						<p class="m-0 mt-4 text-[14px] text-ink-500">Kein Konto gefunden.</p>
					{:else}
						<ul class="m-0 mt-4 list-none divide-y divide-ink-100 p-0">
							{#each manage.results as row (row.id)}
								<li>
									<a
										href={companyHref(row.id)}
										data-sveltekit-reset="false"
										class="focus-ring -mx-2 flex items-center justify-between gap-3 rounded-md px-2 py-2.5 hover:bg-violet-50 {row.id ===
										manage.companyId
											? 'bg-violet-50'
											: ''}"
									>
										<span class="min-w-0">
											<span class="block truncate text-[14px] font-semibold text-ink"
												>{row.companyName ?? `${row.firstName} ${row.lastName}`}</span
											>
											<span class="block truncate text-[12.5px] text-ink-500">{row.email}</span>
										</span>
										<SubscriptionBadge status={row.status} />
									</a>
								</li>
							{/each}
						</ul>
					{/if}
				{/if}
			</Card>

			<Card title="Konten mit Sonderrechten">
				{#if manage.managed.length === 0}
					<p class="m-0 text-[14px] text-ink-500">
						Noch kein Konto hat Feature-Flags oder ist freigeschaltet.
					</p>
				{:else}
					<ul class="m-0 list-none divide-y divide-ink-100 p-0">
						{#each manage.managed as row (row.id)}
							<li>
								<a
									href={companyHref(row.id)}
									data-sveltekit-reset="false"
									class="focus-ring -mx-2 flex flex-col gap-1.5 rounded-md px-2 py-2.5 hover:bg-violet-50 {row.id ===
									manage.companyId
										? 'bg-violet-50'
										: ''}"
								>
									<span class="flex items-center justify-between gap-3">
										<span class="min-w-0 truncate text-[14px] font-semibold text-ink"
											>{row.companyName ?? `${row.firstName} ${row.lastName}`}</span
										>
										{#if row.status === 'COMPED'}
											<SubscriptionBadge status={row.status} plan={row.plan} showPlan />
										{/if}
									</span>
									{#if row.featureFlags.length > 0}
										<span class="flex flex-wrap gap-1.5">
											{#each row.featureFlags as flag (flag)}
												<Badge tone="neutral">{labelOf(FEATURE_FLAG_LABELS, flag)}</Badge>
											{/each}
										</span>
									{/if}
								</a>
							</li>
						{/each}
					</ul>
				{/if}
			</Card>
		</div>

		<div class="flex min-w-0 flex-col gap-4">
			{#if manage.companyId && !company}
				<Notice tone="error">Dieses Unternehmen gibt es nicht.</Notice>
			{:else if !company}
				<div class="{CARD_CLASS} flex flex-col items-center gap-2 px-6 py-12 text-center">
					<ShieldCheck size={22} strokeWidth={1.75} class="text-violet-700" />
					<p class="m-0 text-[15px] text-ink-500">
						Such links nach einem Konto oder wähl eines mit Sonderrechten aus.
					</p>
				</div>
			{:else}
				<Card>
					<div class="flex flex-wrap items-center justify-between gap-3">
						<div class="min-w-0">
							<p class="text-label m-0 mb-1 text-ink-500">Unternehmen</p>
							<h2 class="m-0 truncate text-[20px]">
								{company.companyName ?? `${company.firstName} ${company.lastName}`}
							</h2>
						</div>
						<SubscriptionBadge status={company.status} plan={company.plan} showPlan />
					</div>
					<div class="mt-4 border-t border-ink-100 pt-4">
						<UserCell
							id={company.userId}
							firstName={company.firstName}
							lastName={company.lastName}
							secondary={company.email}
						/>
					</div>
				</Card>

				<Card title="Feature-Flags">
					<p class="m-0 mb-4 text-[14px] text-ink-500">
						Schaltet Funktionen frei, die noch nicht für alle da sind. Wirkt beim nächsten
						Seitenaufruf in Konta.
					</p>
					{@render feedback('flags')}
					{#key company.featureFlags.join(',')}
						<form method="POST" action={actionHref('flags')} use:enhance={onSubmit('flags')}>
							<input type="hidden" name="companyId" value={company.id} />
							<input type="hidden" name="expected" value={company.featureFlags.join(',')} />
							<div class="flex flex-col gap-2">
								{#each manage.flags as flag (flag)}
									<label
										class="flex cursor-pointer items-center gap-3 rounded-md border border-ink/7 px-3.5 py-3 hover:bg-violet-50"
									>
										<input
											type="checkbox"
											name="flag"
											value={flag}
											checked={company.featureFlags.includes(flag)}
											class="size-4 accent-ink"
										/>
										<span class="min-w-0 flex-1">
											<span class="block text-[14px] font-semibold text-ink"
												>{labelOf(FEATURE_FLAG_LABELS, flag)}</span
											>
											<span class="block font-mono text-[12px] text-ink-500">{flag}</span>
										</span>
									</label>
								{/each}
							</div>
							{@render confirm('flags', 'Flags speichern', 'inverse')}
						</form>
					{/key}
				</Card>

				<Card title="Tarif freischalten">
					<p class="m-0 mb-4 text-[14px] text-ink-500">
						Für Freunde und interne Teams: das Konto bekommt den Tarif ohne Stripe und ohne
						Enddatum, bis du die Freischaltung beendest. Zählt nicht zum MRR.
					</p>
					{@render feedback('grant')}
					{@render feedback('revoke')}

					{#if !company.subscription}
						<Notice tone="error">Für dieses Unternehmen gibt es keinen Abo-Datensatz.</Notice>
					{:else if company.subscription.payingViaStripe}
						<Notice>
							Dieses Konto zahlt über Stripe. Freischalten geht erst, wenn das Abo dort beendet ist.
						</Notice>
					{:else}
						{#key company.subscription.version}
							<form method="POST" action={actionHref('grant')} use:enhance={onSubmit('grant')}>
								<input type="hidden" name="companyId" value={company.id} />
								<input type="hidden" name="expected" value={company.subscription.version} />
								<fieldset class="m-0 border-0 p-0">
									<legend class="mb-2 text-sm font-semibold text-ink">Tarif</legend>
									<div class="inline-flex gap-0.5 rounded-md bg-ink-100/70 p-1">
										{#each manage.plans as plan (plan)}
											<label
												class="cursor-pointer rounded-[7px] px-3 py-1.5 text-sm font-medium text-ink-500 transition-[background,color,box-shadow] duration-150 has-[:checked]:bg-white has-[:checked]:font-semibold has-[:checked]:text-ink has-[:checked]:shadow-segment has-[:focus-visible]:shadow-[var(--focus-ring)]"
											>
												<input
													type="radio"
													name="plan"
													value={plan}
													checked={plan === (company.plan ?? 'KOMPLETT')}
													class="sr-only"
												/>
												{labelOf(PLAN_LABELS, plan)}
											</label>
										{/each}
									</div>
								</fieldset>
								{@render confirm(
									'grant',
									company.subscription.comped ? 'Tarif ändern' : 'Freischalten',
									'inverse'
								)}
							</form>

							{#if company.subscription.comped}
								<form
									method="POST"
									action={actionHref('revoke')}
									use:enhance={onSubmit('revoke')}
									class="mt-6 border-t border-ink-100 pt-5"
								>
									<input type="hidden" name="companyId" value={company.id} />
									<input type="hidden" name="expected" value={company.subscription.version} />
									<p class="m-0 text-[15px] font-semibold text-ink">Freischaltung beenden</p>
									<p class="m-0 mt-1 text-[14px] text-ink-500">
										{#if company.subscription.revokesTo === 'CANCELED'}
											Das Konto gilt danach als gekündigt und kann nur noch lesen, bis es selbst ein
											Abo abschließt.
										{:else if company.trialEndsAt && company.trialEndsAt > new Date()}
											Das Konto ist danach wieder im Test bis {formatDate(company.trialEndsAt)}.
										{:else}
											Das Konto fällt auf den abgelaufenen Test zurück und kann nur noch lesen, bis
											es selbst ein Abo abschließt.
										{/if}
									</p>
									{@render confirm('revoke', 'Freischaltung beenden', 'secondary')}
								</form>
							{/if}
						{/key}
					{/if}
				</Card>
			{/if}
		</div>
	</div>
{/if}
