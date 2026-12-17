<script>
	/**
	 * Woher die Besucher der Landingpage kommen, als Rangliste.
	 */
	import { resolve } from '$app/paths';
	import Card from '../ui/Card.svelte';
	import { formatNumber } from '#lib/format.js';

	/**
	 * @typedef {{ ok: true, sources: { name: string | null, sessions: number }[] } | { ok: false, error: string }} Website
	 */

	/**
	 * @type {{ website: Promise<Website> | null, class?: string }}
	 */
	let { website, class: className = '' } = $props();
</script>

{#snippet note(/** @type {string} */ text)}
	<p class="m-0 flex flex-1 items-center py-6 text-sm text-ink-500">{text}</p>
{/snippet}

<Card class="flex flex-col {className}">
	<div class="flex items-center justify-between gap-3">
		<h2 class="m-0 text-[17px] leading-tight font-semibold text-ink">
			Besucherquellen
			<span class="ml-1.5 text-[13.5px] font-medium text-ink-500">Sessions</span>
		</h2>
		<a
			href={resolve('/(admin)/landingpage')}
			class="focus-ring rounded-sm text-[13.5px] font-semibold text-ink underline underline-offset-[3px] hover:text-ink-700"
		>
			Landingpage
		</a>
	</div>
	{#if !website}
		{@render note('Die Landingpage ist noch nicht mit OpenPanel verbunden.')}
	{:else}
		{#await website}
			{@render note('Lädt Daten aus OpenPanel …')}
		{:then result}
			{#if !result.ok}
				{@render note(`OpenPanel antwortet nicht (${result.error}).`)}
			{:else if result.sources.length === 0}
				{@render note('In diesem Zeitraum war noch niemand auf der Landingpage.')}
			{:else}
				<ol class="m-0 mt-2 list-none p-0">
					{#each result.sources.slice(0, 5) as source, index (source.name ?? '')}
						<li class="flex items-center gap-3 border-t border-ink-100 py-2 first:border-t-0">
							<span
								class="tnum flex size-7 shrink-0 items-center justify-center rounded-full text-[12.5px] font-semibold {index ===
								0
									? 'bg-green text-ink'
									: 'bg-ink-100 text-ink-700'}"
							>
								{index + 1}
							</span>
							<span class="min-w-0 flex-1 truncate text-[14px] font-semibold text-ink"
								>{source.name ?? 'Direkt'}</span
							>
							<span class="tnum shrink-0 text-[14px] font-semibold text-ink"
								>{formatNumber(source.sessions)}</span
							>
						</li>
					{/each}
				</ol>
			{/if}
		{/await}
	{/if}
</Card>
