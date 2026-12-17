<script>
	/**
	 * Wiederkehrender Umsatz und wie sich die laufenden Abos und Tests
	 * darunter aufteilen.
	 */
	import { resolve } from '$app/paths';
	import Card from '../ui/Card.svelte';
	import FloatInNumber from '../ui/FloatInNumber.svelte';
	import { formatEuro, formatNumber } from '#lib/format.js';

	/**
	 * @type {{ kpis: import('#lib/server/queries/overview.js').OverviewKpis, class?: string }}
	 */
	let { kpis, class: className = '' } = $props();

	const parts = $derived([
		{
			label: 'Zahlend',
			// Offene Zahlungen zählen zum Umsatz, stehen hier aber für sich.
			value: kpis.paying - kpis.pastDue,
			swatch: 'bg-green',
			href: resolve('/(admin)/nutzer?filter=zahlend')
		},
		{
			label: 'Zahlung offen',
			value: kpis.pastDue,
			swatch: 'bg-error',
			href: resolve('/(admin)/nutzer?filter=zahlung_offen')
		},
		{
			label: 'Im Test',
			value: kpis.trialing,
			swatch: 'bg-violet-300',
			href: resolve('/(admin)/nutzer?filter=test')
		}
	]);
	const visible = $derived(parts.filter((part) => part.value > 0));
</script>

<Card class="flex flex-col {className}">
	<div class="flex items-center justify-between gap-3">
		<h2 class="m-0 text-[17px] leading-tight font-semibold text-ink">Umsatz pro Monat</h2>
		<a
			href={resolve('/(admin)/abos')}
			class="focus-ring rounded-sm text-[13.5px] font-semibold text-ink underline underline-offset-[3px] hover:text-ink-700"
		>
			Alle Abos
		</a>
	</div>
	<div class="mt-4 flex flex-wrap items-baseline gap-x-3 gap-y-1">
		<span class="tnum text-[30px] leading-none font-semibold tracking-[-0.02em] text-ink">
			<FloatInNumber value={formatEuro(kpis.mrr, { whole: true })} />
		</span>
		<span class="tnum text-[13.5px] text-ink-500">
			netto · aus {formatNumber(kpis.paying)}
			{kpis.paying === 1 ? 'Abo' : 'Abos'}
		</span>
	</div>
	{#if visible.length > 0}
		<div class="mt-5 flex h-2 gap-[3px]" aria-hidden="true">
			{#each visible as part (part.label)}
				<div class="h-full rounded-full {part.swatch}" style="flex: {part.value} 1 0"></div>
			{/each}
		</div>
	{/if}
	<ul class="m-0 mt-4 flex list-none flex-col p-0 text-[14px]">
		{#each parts as part (part.label)}
			<li>
				<!-- eslint-disable svelte/no-navigation-without-resolve -- resolve() oben -->
				<a
					href={part.href}
					class="focus-ring group flex items-center gap-2 rounded-sm py-1.5 text-ink-700"
				>
					<span class="size-2.5 shrink-0 rounded-[3px] {part.swatch}" aria-hidden="true"></span>
					<span class="group-hover:underline">{part.label}</span>
					<span class="tnum ml-auto font-semibold text-ink">{formatNumber(part.value)}</span>
				</a>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
			</li>
		{/each}
	</ul>
</Card>
