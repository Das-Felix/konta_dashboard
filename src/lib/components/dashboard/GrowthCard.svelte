<script>
	/**
	 * Die erste Karte der Übersicht: wie viele Leute sich im Zeitraum
	 * registriert haben, wie sie dazu gekommen sind und wie es sich über die
	 * Tage verteilt. Die Besucher kommen gestreamt aus OpenPanel nach, bis
	 * dahin steht dort ein Strich.
	 */
	import Card from '../ui/Card.svelte';
	import FloatInNumber from '../ui/FloatInNumber.svelte';
	import TrendChip from '../ui/TrendChip.svelte';
	import ColumnChart from '../charts/ColumnChart.svelte';
	import {
		changeRatio,
		formatDayLabel,
		formatDayLong,
		formatNumber,
		formatPercent
	} from '#lib/format.js';

	/**
	 * @typedef {{ ok: true, visitors: number, previousVisitors: number | null } | { ok: false, error: string }} Website
	 */

	/**
	 * @type {{
	 *   range: number,
	 *   signups: { day: string, value: number }[],
	 *   total: number,
	 *   previousTotal: number,
	 *   onboarded: number,
	 *   companies: number,
	 *   website: Promise<Website> | null,
	 *   class?: string
	 * }}
	 */
	let {
		range,
		signups,
		total,
		previousTotal,
		onboarded,
		companies,
		website,
		class: className = ''
	} = $props();
</script>

{#snippet figure(
	/** @type {string} */ label,
	/** @type {string} */ value,
	/** @type {string} */ meta
)}
	<div class="flex min-w-0 flex-col gap-1.5">
		<dt class="text-label leading-none text-ink-500">{label}</dt>
		<dd
			class="tnum m-0 text-[16px] leading-tight font-semibold tracking-[-0.01em] text-ink sm:text-[20px]"
		>
			<FloatInNumber {value} />
		</dd>
		<dd class="tnum m-0 min-h-[1lh] text-[12.5px] leading-snug text-ink-500 sm:text-[13px]">
			{meta}
		</dd>
	</div>
{/snippet}

{#snippet websiteFigures(
	/** @type {string} */ visitors,
	/** @type {string} */ visitorsMeta,
	/** @type {string} */ rate,
	/** @type {string} */ rateMeta
)}
	{@render figure('Besucher', visitors, visitorsMeta)}
	{@render figure('Registriert', rate, rateMeta)}
{/snippet}

<Card class="flex flex-col gap-6 {className}" padding="24px">
	<div class="flex flex-col gap-2.5">
		<h2 class="text-label m-0 leading-none text-ink-500">
			Registrierungen in den letzten {range} Tagen
		</h2>
		<div class="flex flex-wrap items-center gap-x-4 gap-y-2">
			<span
				class="tnum text-[40px] leading-none font-semibold tracking-[-0.03em] text-ink md:text-[52px]"
			>
				<FloatInNumber value={formatNumber(total)} />
			</span>
			<TrendChip
				change={changeRatio(total, previousTotal)}
				label="gegenüber {formatNumber(previousTotal)} in den {range} Tagen davor"
			/>
		</div>
	</div>

	<dl class="m-0 grid grid-cols-3 gap-x-4 border-t border-ink-100 pt-5 sm:gap-x-6">
		{#if !website}
			{@render websiteFigures('—', 'Nicht verbunden', '—', 'Braucht die Landingpage')}
		{:else}
			{#await website}
				{@render websiteFigures('—', 'Lädt …', '—', 'Lädt …')}
			{:then result}
				{#if result.ok}
					{@render websiteFigures(
						formatNumber(result.visitors),
						result.previousVisitors === null
							? 'auf der Landingpage'
							: `davor ${formatNumber(result.previousVisitors)}`,
						formatPercent(result.visitors ? total / result.visitors : null, 1),
						result.previousVisitors
							? `der Besucher, davor ${formatPercent(previousTotal / result.previousVisitors, 1)}`
							: 'der Besucher'
					)}
				{:else}
					{@render websiteFigures('—', 'OpenPanel antwortet nicht', '—', '')}
				{/if}
			{/await}
		{/if}
		{@render figure(
			'Onboarding',
			formatPercent(companies ? onboarded / companies : null),
			`${formatNumber(onboarded)} von ${formatNumber(companies)} fertig`
		)}
	</dl>

	<ColumnChart
		label="Registrierungen pro Tag"
		points={signups.map((point) => ({ key: point.day, value: point.value }))}
		color="green"
		formatKey={formatDayLabel}
		formatKeyLong={formatDayLong}
		height={260}
		fill
	/>
</Card>
