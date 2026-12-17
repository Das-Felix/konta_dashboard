<script>
	/**
	 * Veränderung zur Vorperiode neben einer großen Kennzahl. Ein Anstieg ist
	 * eine gute Nachricht, aber kein Status: daher violet-200 statt des
	 * Bezahlt-Grüns. Ohne Vergleichsbasis erscheint nichts.
	 */
	import TrendingUp from '@lucide/svelte/icons/trending-up';
	import TrendingDown from '@lucide/svelte/icons/trending-down';
	import { formatChange } from '#lib/format.js';

	/**
	 * @type {{ change: number | null | undefined, label?: string }}
	 */
	let { change, label = '' } = $props();

	const percent = $derived(
		change === null || change === undefined || !Number.isFinite(change)
			? null
			: Math.round(change * 100)
	);
</script>

{#if percent !== null}
	<span
		class="tnum inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[12.5px] leading-none font-semibold whitespace-nowrap {percent >
		0
			? 'bg-violet-200 text-ink'
			: 'bg-ink-100 text-ink-700'}"
		title={label || undefined}
	>
		{#if percent > 0}
			<TrendingUp size={14} strokeWidth={1.75} class="shrink-0" />
		{:else if percent < 0}
			<TrendingDown size={14} strokeWidth={1.75} class="shrink-0" />
		{/if}
		{formatChange(/** @type {number} */ (change))}
		{#if label}<span class="sr-only">, {label}</span>{/if}
	</span>
{/if}
