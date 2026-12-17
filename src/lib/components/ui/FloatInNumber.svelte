<script>
	import { onMount, untrack } from 'svelte';
	import { prefersReducedMotion } from 'svelte/motion';
	import { queueRevealDelay, whenVisible } from '../reveal.js';

	/**
	 * Eine Kennzahl, deren Zeichen nacheinander von unten einschweben, sobald
	 * sie ins Bild kommt, und erneut bei einem neuen Wert (anderer Zeitraum).
	 * Server und "Bewegung reduzieren" zeigen sie ohne Animation.
	 *
	 * @type {{ value: string }}
	 */
	let { value } = $props();

	/** `still` vor der Hydration, `waiting` bis die Zahl ins Bild kommt. */
	let phase = $state(/** @type {'still' | 'waiting' | 'playing'} */ ('still'));
	let startMs = $state(0);

	onMount(() => {
		if (!prefersReducedMotion.current) phase = 'waiting';
	});

	const startWhenVisible = whenVisible((delay) => {
		if (phase !== 'waiting') return;
		startMs = delay;
		phase = 'playing';
	});

	/**
	 * Ein neuer Wert baut die Zeichen neu auf und spielt die Animation erneut,
	 * wieder in der Reihe der anderen Zahlen.
	 *
	 * @type {import('svelte/attachments').Attachment<HTMLElement>}
	 */
	function replay(node) {
		if (untrack(() => phase) === 'playing')
			node.style.setProperty('--start', `${queueRevealDelay()}ms`);
	}
</script>

<span {@attach startWhenVisible} class={phase} style="--start: {startMs}ms">
	<span class="sr-only">{value}</span>
	{#key value}
		<span aria-hidden="true" {@attach replay}>
			{#each value as char, index (index)}
				<span class="char" style="--i: {index}">{char}</span>
			{/each}
		</span>
	{/key}
</span>

<style>
	.char {
		display: inline-block;
		white-space: pre;
	}
	.waiting .char {
		opacity: 0;
	}
	.playing .char {
		animation: float-in 480ms cubic-bezier(0.22, 1, 0.36, 1) both;
		animation-delay: calc(var(--start) + var(--i) * 32ms);
	}

	@keyframes float-in {
		from {
			opacity: 0;
			transform: translateY(0.55em);
		}
		to {
			opacity: 1;
			transform: none;
		}
	}
</style>
