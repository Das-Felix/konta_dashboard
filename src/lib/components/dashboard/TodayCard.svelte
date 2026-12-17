<script>
	/**
	 * Was heute passiert ist, mit gestern als Vergleich, wo es einen gibt.
	 */
	import Card from '../ui/Card.svelte';
	import FloatInNumber from '../ui/FloatInNumber.svelte';
	import { formatNumber } from '#lib/format.js';

	/**
	 * @typedef {{ ok: true, today: number, yesterday: number } | { ok: false, error: string }} Website
	 */

	/**
	 * @type {{
	 *   kpis: import('#lib/server/queries/overview.js').OverviewKpis,
	 *   active: Promise<import('#lib/server/queries/active-users.js').ActiveUsers>,
	 *   website: Promise<Website> | null,
	 *   class?: string
	 * }}
	 */
	let { kpis, active, website, class: className = '' } = $props();
</script>

{#snippet row(
	/** @type {string} */ label,
	/** @type {number | null} */ value,
	/** @type {number | null} */ yesterday
)}
	<div class="flex items-baseline gap-3 border-t border-ink-100 py-2.5 first:border-t-0">
		<dt class="min-w-0 flex-1 truncate text-[14px] text-ink-700">{label}</dt>
		{#if yesterday !== null}
			<dd class="tnum m-0 text-[13px] text-ink-500">gestern {formatNumber(yesterday)}</dd>
		{/if}
		<dd class="tnum m-0 min-w-9 text-right text-[17px] leading-tight font-semibold text-ink">
			<FloatInNumber value={value === null ? '—' : formatNumber(value)} />
		</dd>
	</div>
{/snippet}

<Card class={className}>
	<h2 class="m-0 text-[17px] leading-tight font-semibold text-ink">Heute</h2>
	<dl class="m-0 mt-2">
		{#if website}
			{#await website}
				{@render row('Besucher', null, null)}
			{:then result}
				{@render row(
					'Besucher',
					result.ok ? result.today : null,
					result.ok ? result.yesterday : null
				)}
			{/await}
		{/if}
		{@render row('Registrierungen', kpis.signupsToday, kpis.signupsYesterday)}
		{#await active}
			{@render row('Aktive Nutzer', null, null)}
		{:then stats}
			{@render row('Aktive Nutzer', stats.dau, stats.dauYesterday)}
		{/await}
		{@render row('Belege erfasst', kpis.receiptsToday, null)}
		{@render row('Rechnungen ausgestellt', kpis.invoicesIssuedToday, null)}
	</dl>
</Card>
