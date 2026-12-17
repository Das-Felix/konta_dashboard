<script>
	/**
	 * Säulen für eine Tages- oder Wochenreihe (eine Reihe). Säulen höchstens
	 * 24 px breit mit 4 px runder Oberkante, 2 px Luft dazwischen, ruhiges
	 * Raster. Hover zeigt den genauen Wert. Die Säulen wachsen nacheinander
	 * hoch, sobald das Diagramm ins Bild kommt.
	 */
	import { onMount } from 'svelte';
	import { prefersReducedMotion } from 'svelte/motion';
	import { formatNumber } from '#lib/format.js';
	import { whenVisible } from '../reveal.js';
	import { labelIndices, niceTicks, SERIES_COLORS } from './scale.js';

	/**
	 * `fill` füllt die Höhe einer Flex-Spalte, `height` ist dann das Minimum.
	 *
	 * @type {{
	 *   points: { key: string, value: number }[],
	 *   label: string,
	 *   color?: import('./scale.js').SeriesColor,
	 *   height?: number,
	 *   unit?: string,
	 *   formatKey: (key: string) => string,
	 *   formatKeyLong?: (key: string) => string,
	 *   formatValue?: (value: number) => string,
	 *   highlightLast?: boolean,
	 *   fill?: boolean
	 * }}
	 */
	let {
		points,
		label,
		color = 'ink',
		height: minHeight = 220,
		unit = '',
		formatKey,
		formatKeyLong,
		formatValue = formatNumber,
		highlightLast = false,
		fill = false
	} = $props();

	let width = $state(0);
	let boxHeight = $state(0);
	const height = $derived(fill ? Math.max(minHeight, boxHeight) : minHeight);
	/** @type {number | null} */
	let active = $state(null);

	/** `still` vor der Hydration und bei „Bewegung reduzieren“. */
	let phase = $state(/** @type {'still' | 'waiting' | 'playing'} */ ('still'));
	let startMs = $state(0);

	onMount(() => {
		if (!prefersReducedMotion.current) phase = 'waiting';
	});

	const growWhenVisible = whenVisible((delay) => {
		if (phase !== 'waiting') return;
		startMs = delay;
		phase = 'playing';
	});

	/** Versatz pro Säule, damit auch 90 Säulen in gut einer Sekunde stehen. */
	const stepMs = $derived(Math.min(60, 700 / Math.max(1, points.length)));

	const PAD = { top: 12, right: 4, bottom: 26, left: 36 };

	const layout = $derived.by(() => {
		const innerWidth = Math.max(0, width - PAD.left - PAD.right);
		const innerHeight = height - PAD.top - PAD.bottom;
		const { max, ticks } = niceTicks(Math.max(...points.map((point) => point.value), 0));
		const slot = points.length > 0 ? innerWidth / points.length : 0;
		const barWidth = Math.max(2, Math.min(24, slot - 2));
		const bars = points.map((point, index) => {
			const barHeight = (point.value / max) * innerHeight;
			return {
				...point,
				x: PAD.left + index * slot + (slot - barWidth) / 2,
				slotX: PAD.left + index * slot,
				y: PAD.top + innerHeight - barHeight,
				height: barHeight
			};
		});
		return {
			innerHeight,
			slot,
			barWidth,
			bars,
			ticks: ticks.map((tick) => ({
				value: tick,
				y: PAD.top + innerHeight - (tick / max) * innerHeight
			})),
			labels: labelIndices(points.length, Math.max(2, Math.floor(innerWidth / 64)))
		};
	});

	/**
	 * Pfad mit 4 px runder Oberkante und gerader Basis.
	 *
	 * @param {number} x
	 * @param {number} y
	 * @param {number} w
	 * @param {number} h
	 */
	function barPath(x, y, w, h) {
		if (h <= 0) return '';
		const r = Math.min(4, w / 2, h);
		return `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z`;
	}

	const activeBar = $derived(active === null ? null : layout.bars[active]);
	const total = $derived(points.reduce((sum, point) => sum + point.value, 0));
</script>

<div
	{@attach growWhenVisible}
	class="relative w-full {phase} {fill ? 'flex-1' : ''}"
	style="min-height: {minHeight}px; --start: {startMs}ms; --step: {stepMs}ms"
	bind:clientWidth={width}
	bind:clientHeight={boxHeight}
>
	{#if width > 0}
		<svg
			{width}
			{height}
			role="img"
			aria-label="{label}: insgesamt {formatValue(total)}{unit ? ` ${unit}` : ''}"
			class="block overflow-visible {fill ? 'absolute inset-0' : ''}"
		>
			{#each layout.ticks as tick (tick.value)}
				<line
					x1={PAD.left}
					x2={width - PAD.right}
					y1={tick.y}
					y2={tick.y}
					stroke={tick.value === 0 ? 'var(--ink-200)' : 'var(--ink-100)'}
					stroke-width="1"
				/>
				<text
					x={PAD.left - 8}
					y={tick.y}
					dy="0.32em"
					text-anchor="end"
					class="tnum fill-ink-400 text-[11px]">{formatValue(tick.value)}</text
				>
			{/each}

			{#each layout.bars as bar, index (bar.key)}
				<path
					d={barPath(bar.x, bar.y, layout.barWidth, bar.height)}
					fill={SERIES_COLORS[highlightLast && index === layout.bars.length - 1 ? 'violet' : color]}
					opacity={active === null || active === index ? 1 : 0.45}
					class="bar transition-opacity duration-150"
					style="--i: {index}"
				/>
				{#if layout.labels.has(index)}
					<text
						x={bar.slotX + layout.slot / 2}
						y={height - 8}
						text-anchor="middle"
						class="fill-ink-500 text-[11px]">{formatKey(bar.key)}</text
					>
				{/if}
				<!-- Trefferfläche über die ganze Höhe des Slots. -->
				<rect
					x={bar.slotX}
					y={PAD.top}
					width={layout.slot}
					height={layout.innerHeight}
					fill="transparent"
					role="presentation"
					onpointerenter={() => (active = index)}
					onpointerleave={() => (active = null)}
				/>
			{/each}
		</svg>

		{#if activeBar}
			<div
				class="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full rounded-lg border border-ink-200 bg-white px-3 py-2 text-xs whitespace-nowrap shadow-dropdown"
				style="left: {Math.min(
					Math.max(activeBar.x + layout.barWidth / 2, 90),
					width - 90
				)}px; top: {Math.max(activeBar.y - 8, 44)}px"
			>
				<p class="m-0 text-ink-500">{(formatKeyLong ?? formatKey)(activeBar.key)}</p>
				<p class="tnum m-0 mt-1 text-[14px] leading-none font-semibold text-ink">
					{formatValue(activeBar.value)}{unit ? ` ${unit}` : ''}
				</p>
			</div>
		{/if}
	{/if}
</div>

<style>
	.bar {
		transform-box: fill-box;
		transform-origin: bottom;
	}
	.waiting .bar {
		transform: scaleY(0);
	}
	.playing .bar {
		animation: grow 560ms cubic-bezier(0.22, 1, 0.36, 1) both;
		animation-delay: calc(var(--start) + var(--i) * var(--step));
	}

	@keyframes grow {
		from {
			transform: scaleY(0);
		}
		to {
			transform: none;
		}
	}
</style>
