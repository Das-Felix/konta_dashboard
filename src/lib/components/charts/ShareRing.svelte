<script>
	/**
	 * Kleiner Ring für einen einzelnen Anteil (aktive Nutzer).
	 *
	 * @type {{ share: number, color?: string, class?: string }}
	 */
	let { share, color = 'var(--violet-700)', class: className = '' } = $props();

	/** Im Koordinatensystem der viewBox. */
	const RADIUS = 20;
	const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

	const dash = $derived(Math.min(1, Math.max(0, share)) * CIRCUMFERENCE);
</script>

<svg viewBox="0 0 48 48" class="size-11 shrink-0 -rotate-90 {className}" aria-hidden="true">
	<circle cx="24" cy="24" r={RADIUS} fill="none" stroke="var(--ink-100)" stroke-width="6" />
	<circle
		cx="24"
		cy="24"
		r={RADIUS}
		fill="none"
		stroke={color}
		stroke-width="6"
		stroke-linecap={dash > 0 ? 'round' : 'butt'}
		stroke-dasharray="{dash} {CIRCUMFERENCE}"
	/>
</svg>
