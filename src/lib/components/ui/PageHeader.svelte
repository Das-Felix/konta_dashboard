<script>
	/**
	 * Kopf einer Seite wie in der App: Titel, Untertitel, rechts Aktionen.
	 *
	 * @type {{
	 *   title: string,
	 *   eyebrow?: string,
	 *   description?: string,
	 *   actions?: import('svelte').Snippet
	 * }}
	 */
	let { title, eyebrow, description, actions } = $props();
</script>

<header class="mb-6 flex flex-wrap items-end justify-between gap-4">
	<div class="min-w-0">
		{#if eyebrow}<p class="text-label m-0 mb-2 text-ink-500">{eyebrow}</p>{/if}
		<h1
			class="m-0 text-[20px] leading-tight font-semibold tracking-[-0.01em] text-ink md:text-[28px]"
		>
			{title}
		</h1>
		{#if description}
			<p class="m-0 mt-1 max-w-[70ch] text-sm text-ink-500">{description}</p>
		{/if}
	</div>
	{#if actions}
		<div class="flex flex-wrap items-center gap-2">{@render actions()}</div>
	{/if}
</header>
