<script>
	/**
	 * Aktive Nutzer heute, in 7 und in 30 Tagen mit Verlauf. Die Zahlen kommen
	 * nach, sobald OpenPanel geantwortet hat, die Höhe bleibt dabei gleich.
	 */
	import Card from '../ui/Card.svelte';
	import FloatInNumber from '../ui/FloatInNumber.svelte';
	import TrendChip from '../ui/TrendChip.svelte';
	import LineChart from '../charts/LineChart.svelte';
	import {
		changeRatio,
		formatAverage,
		formatDayLabel,
		formatDayLong,
		formatNumber,
		formatPercent
	} from '#lib/format.js';

	/**
	 * @typedef {import('#lib/server/queries/active-users.js').ActiveUsers} ActiveUsers
	 */

	/**
	 * @typedef {{ label: string, value: string, hint: string, change?: number | null }} Figure
	 */

	/**
	 * @type {{
	 *   active: Promise<ActiveUsers>,
	 *   height?: number,
	 *   action?: import('svelte').Snippet,
	 *   class?: string
	 * }}
	 */
	let { active, height = 260, action, class: className = '' } = $props();
</script>

{#snippet figure(/** @type {Figure} */ { label, value, hint, change = null })}
	<div class="flex min-w-0 flex-col gap-2">
		<dt class="text-[13.5px] text-ink-700">{label}</dt>
		<dd class="m-0 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
			<span class="tnum text-[30px] leading-none font-semibold tracking-[-0.02em] text-ink">
				<FloatInNumber {value} />
			</span>
			<TrendChip {change} label={hint} />
		</dd>
		<dd class="tnum m-0 min-h-[17px] text-[13px] leading-snug text-ink-500">{hint}</dd>
	</div>
{/snippet}

{#snippet figures(/** @type {ActiveUsers | null} */ stats)}
	<dl class="m-0 mb-6 grid grid-cols-2 gap-x-4 gap-y-5 sm:grid-cols-4">
		{@render figure({
			label: 'Heute (DAU)',
			value: stats ? formatNumber(stats.dau) : '—',
			hint: stats ? `gestern ${formatNumber(stats.dauYesterday)}` : ''
		})}
		{@render figure({
			label: '7 Tage (WAU)',
			value: stats ? formatNumber(stats.wau) : '—',
			hint: stats ? `davor ${formatNumber(stats.wauPrevious)}` : '',
			change: stats && changeRatio(stats.wau, stats.wauPrevious)
		})}
		{@render figure({
			label: '30 Tage (MAU)',
			value: stats ? formatNumber(stats.mau) : '—',
			hint: stats ? `davor ${formatNumber(stats.mauPrevious)}` : '',
			change: stats && changeRatio(stats.mau, stats.mauPrevious)
		})}
		{@render figure({
			label: 'DAU / MAU',
			value: stats ? formatPercent(stats.stickiness) : '—',
			hint: stats ? `im Schnitt ${formatAverage(stats.dauAverage)} pro Tag` : ''
		})}
	</dl>
{/snippet}

{#snippet definition(/** @type {boolean} */ complete)}
	<p class="m-0 mt-4 text-[13px] leading-snug text-ink-500">
		Aktiv ist, wer Konta geöffnet, sich angemeldet oder etwas geändert hat.
		{#if !complete}
			OpenPanel fehlt gerade, deshalb zählen frühere Tage zu niedrig: Wer nur gelesen hat, ist nicht
			dabei.
		{/if}
	</p>
{/snippet}

<!-- `action` ausgeschrieben: mit dem Kurznamen erzeugt der Svelte-Compiler aus
     den JSDoc-Kommentaren der Snippets ungültigen Code. -->
<Card title="Aktive Nutzer" action={action ?? undefined} class={className}>
	{#await active}
		{@render figures(null)}
		<div class="flex items-center text-sm text-ink-500" style="height: {height + 32}px">
			Lädt Daten aus OpenPanel …
		</div>
		{@render definition(true)}
	{:then stats}
		{@render figures(stats)}
		<LineChart
			label="Aktive Nutzer pro Tag, in den 7 und in den 30 Tagen davor"
			keys={stats.points.map((point) => point.day)}
			series={[
				{
					key: 'dau',
					label: 'Pro Tag',
					color: 'ink',
					values: stats.points.map((point) => point.dau)
				},
				{
					key: 'wau',
					label: 'In 7 Tagen',
					color: 'violet',
					values: stats.points.map((point) => point.wau)
				},
				{
					key: 'mau',
					label: 'In 30 Tagen',
					color: 'green',
					values: stats.points.map((point) => point.mau)
				}
			]}
			formatKey={formatDayLabel}
			formatKeyLong={formatDayLong}
			{height}
		/>
		{@render definition(stats.complete)}
	{/await}
</Card>
