<script>
	/**
	 * Wie viele Nutzer es gibt, wie viele davon Konta gerade verwenden und wie
	 * viele Unternehmen fertig eingerichtet sind.
	 */
	import { resolve } from '$app/paths';
	import Card from '../ui/Card.svelte';
	import FloatInNumber from '../ui/FloatInNumber.svelte';
	import ShareRing from '../charts/ShareRing.svelte';
	import { formatNumber, formatPercent } from '#lib/format.js';

	/**
	 * @type {{
	 *   kpis: import('#lib/server/queries/overview.js').OverviewKpis,
	 *   active: Promise<import('#lib/server/queries/active-users.js').ActiveUsers>,
	 *   class?: string
	 * }}
	 */
	let { kpis, active, class: className = '' } = $props();
</script>

{#snippet share(/** @type {number | null} */ mau)}
	{@const ratio = mau !== null && kpis.totalUsers ? mau / kpis.totalUsers : 0}
	<div class="mt-auto flex items-center gap-3 pt-4">
		<ShareRing share={ratio} color="var(--ink)" />
		<span class="tnum flex min-w-0 flex-col gap-0.5 text-[13.5px] leading-snug">
			<span class="font-semibold text-ink">
				{mau === null ? '—' : formatPercent(ratio)} sind aktiv
			</span>
			<span class="text-ink-500">
				{mau === null ? '—' : formatNumber(mau)} Nutzer in den letzten 30 Tagen
			</span>
		</span>
	</div>
{/snippet}

<Card class="flex flex-col {className}">
	<div class="flex items-center justify-between gap-3">
		<h2 class="m-0 text-[17px] leading-tight font-semibold text-ink">Nutzer</h2>
		<a
			href={resolve('/(admin)/nutzer')}
			class="focus-ring rounded-sm text-[13.5px] font-semibold text-ink underline underline-offset-[3px] hover:text-ink-700"
		>
			Alle Nutzer
		</a>
	</div>
	<div class="mt-4 flex flex-wrap items-baseline gap-x-3 gap-y-1">
		<span class="tnum text-[30px] leading-none font-semibold tracking-[-0.02em] text-ink">
			<FloatInNumber value={formatNumber(kpis.totalUsers)} />
		</span>
		<span class="tnum text-[13.5px] text-ink-500">
			{formatNumber(kpis.verifiedUsers)} mit bestätigter E-Mail
		</span>
	</div>
	<dl class="m-0 mt-5 grid grid-cols-2 gap-3">
		{#each [{ label: 'Neu (7 Tage)', value: kpis.signups7d }, { label: 'Fertig eingerichtet', value: kpis.onboardedCompanies }] as stat (stat.label)}
			<div class="flex min-w-0 flex-col gap-1.5 rounded-lg bg-ink-100/50 px-3 py-2.5">
				<dt class="truncate text-[13px] text-ink-500">{stat.label}</dt>
				<dd class="tnum m-0 text-[20px] leading-none font-semibold text-ink">
					<FloatInNumber value={formatNumber(stat.value)} />
				</dd>
			</div>
		{/each}
	</dl>
	{#await active}
		{@render share(null)}
	{:then stats}
		{@render share(stats.mau)}
	{/await}
</Card>
