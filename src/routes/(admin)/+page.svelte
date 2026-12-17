<script>
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import Card from '#lib/components/ui/Card.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import SegmentedLinks from '#lib/components/ui/SegmentedLinks.svelte';
	import UserCell from '#lib/components/ui/UserCell.svelte';
	import SubscriptionBadge from '#lib/components/ui/SubscriptionBadge.svelte';
	import Badge from '#lib/components/ui/Badge.svelte';
	import FloatInNumber from '#lib/components/ui/FloatInNumber.svelte';
	import TrendChip from '#lib/components/ui/TrendChip.svelte';
	import LineChart from '#lib/components/charts/LineChart.svelte';
	import Funnel from '#lib/components/charts/Funnel.svelte';
	import ActivityList from '#lib/components/ActivityList.svelte';
	import ActiveUsersCard from '#lib/components/dashboard/ActiveUsersCard.svelte';
	import GrowthCard from '#lib/components/dashboard/GrowthCard.svelte';
	import RevenueCard from '#lib/components/dashboard/RevenueCard.svelte';
	import SourcesCard from '#lib/components/dashboard/SourcesCard.svelte';
	import TasksCard from '#lib/components/dashboard/TasksCard.svelte';
	import TodayCard from '#lib/components/dashboard/TodayCard.svelte';
	import UsersCard from '#lib/components/dashboard/UsersCard.svelte';
	import {
		changeRatio,
		formatDayLabel,
		formatDayLong,
		formatMonth,
		formatNumber,
		formatRelative
	} from '#lib/format.js';
	import {
		LEAD_SOURCE_LABELS,
		ONBOARDING_STEP_LABELS,
		labelOf,
		membershipSummary
	} from '#lib/labels.js';

	/** @type {import('./$types').PageProps} */
	let { data } = $props();

	/** Die Karten blenden beim Öffnen der Seite gestaffelt ein. */
	let revealed = $state(false);
	onMount(() => {
		revealed = true;
	});

	const rangeOptions = $derived(
		[7, 30, 90].map((days) => ({
			value: String(days),
			label: `${days} Tage`,
			href: `${resolve('/(admin)')}?range=${days}`
		}))
	);

	/** @param {string} key */
	const funnelValue = (key) => data.funnel.find((step) => step.key === key)?.value ?? 0;

	const linkClass =
		'focus-ring rounded-sm text-[13.5px] font-semibold text-ink underline underline-offset-[3px] hover:text-ink-700';
</script>

<svelte:head>
	<title>Übersicht | Konta Admin</title>
</svelte:head>

{#snippet bigFigure(/** @type {string} */ value, /** @type {string} */ caption)}
	<span class="tnum text-[30px] leading-none font-semibold tracking-[-0.02em] text-ink">
		<FloatInNumber {value} />
	</span>
	<span class="text-[13.5px] text-ink-500">{caption}</span>
{/snippet}

{#snippet note(/** @type {string} */ text)}
	<p class="m-0 py-6 text-sm text-ink-500">{text}</p>
{/snippet}

<PageHeader title="{data.greeting}, {data.admin.name.split(' ')[0]}" description={data.dateLabel}>
	{#snippet actions()}
		<SegmentedLinks label="Zeitraum" options={rangeOptions} value={String(data.range)} />
	{/snippet}
</PageHeader>

<div class={['flex flex-col gap-4', { revealed }]}>
	<!-- Wachstum im Zeitraum links, was gerade ansteht rechts. -->
	<div style="--row: 0" class="reveal grid grid-cols-1 gap-4 lg:grid-cols-3">
		<GrowthCard
			class="lg:col-span-2"
			range={data.range}
			signups={data.signups}
			total={data.signupTotal}
			previousTotal={data.signupPreviousTotal}
			onboarded={funnelValue('onboarded')}
			companies={funnelValue('registered')}
			website={data.website}
		/>
		<div class="flex flex-col gap-4">
			<TasksCard kpis={data.kpis} />
			<TodayCard class="flex-1" kpis={data.kpis} active={data.active} website={data.website} />
		</div>
	</div>

	<!-- Stand heute, unabhängig vom Zeitraum. -->
	<div style="--row: 1" class="reveal grid grid-cols-1 gap-4 md:grid-cols-2">
		<RevenueCard kpis={data.kpis} />
		<UsersCard kpis={data.kpis} active={data.active} />
	</div>

	<!-- Verlauf im Zeitraum und wo die Leute auf dem Weg zum Abo bleiben. -->
	<div style="--row: 2" class="reveal grid grid-cols-1 gap-4 lg:grid-cols-3">
		<div class="flex min-w-0 flex-col gap-4 lg:col-span-2">
			<ActiveUsersCard active={data.active}>
				{#snippet action()}
					<a href={resolve('/(admin)/nutzung')} class={linkClass}>Nutzung</a>
				{/snippet}
			</ActiveUsersCard>
			<Card title="Besucher der Landingpage" class="flex-1">
				{#snippet action()}
					<a href={resolve('/(admin)/landingpage')} class={linkClass}>Landingpage</a>
				{/snippet}
				{#if !data.website}
					{@render note(
						'Noch nicht verbunden. Setz OPENPANEL_WEBSITE_CLIENT_ID und OPENPANEL_WEBSITE_CLIENT_SECRET, dann siehst du hier die Besucher.'
					)}
				{:else}
					{#await data.website}
						{@render note('Lädt Daten aus OpenPanel …')}
					{:then website}
						{#if website.ok}
							{@const days = website.points.map((point) => point.day)}
							{@const monthly = days.length > 1 && days.every((day) => day.endsWith('-01'))}
							<div class="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1">
								{@render bigFigure(formatNumber(website.visitors), 'eindeutige Besucher')}
								{#if website.previousVisitors !== null}
									<TrendChip
										change={changeRatio(website.visitors, website.previousVisitors)}
										label="gegenüber {formatNumber(
											website.previousVisitors
										)} in den {data.range} Tagen davor"
									/>
								{/if}
							</div>
							<LineChart
								label={monthly
									? 'Besucher der Landingpage pro Monat'
									: 'Besucher der Landingpage pro Tag'}
								keys={days}
								series={[
									{
										key: 'visitors',
										label: 'Besucher',
										color: 'violet',
										values: website.points.map((point) => point.visitors)
									}
								]}
								formatKey={monthly ? formatMonth : formatDayLabel}
								formatKeyLong={monthly ? formatMonth : formatDayLong}
								height={260}
							/>
						{:else}
							{@render note(`OpenPanel antwortet nicht (${website.error}).`)}
						{/if}
					{/await}
				{/if}
			</Card>
		</div>

		<div class="flex min-w-0 flex-col gap-4">
			<Card title="Von der Registrierung zum Abo">
				<Funnel steps={data.funnel} />
				<p class="m-0 mt-5 text-[13px] leading-snug text-ink-500">
					Unternehmen aus den letzten {data.range} Tagen mit ihrem Stand heute.
				</p>
			</Card>
			<SourcesCard class="flex-1" website={data.website} />
		</div>
	</div>

	<div style="--row: 3" class="reveal grid grid-cols-1 gap-4 lg:grid-cols-2">
		<Card title="Neueste Registrierungen">
			{#snippet action()}
				<a href={resolve('/(admin)/nutzer')} class={linkClass}>Alle anzeigen</a>
			{/snippet}
			<ul class="m-0 -mb-2 list-none divide-y divide-ink-100 p-0">
				{#each data.recentSignups as user (user.id)}
					<li class="flex items-center gap-3 py-3 first:pt-0">
						<div class="min-w-0 flex-1">
							<UserCell
								id={user.id}
								firstName={user.firstName}
								lastName={user.lastName}
								secondary={[
									user.companyId ? user.companyName : membershipSummary(user.otherCompanies),
									labelOf(LEAD_SOURCE_LABELS, user.leadSource, '')
								]
									.filter(Boolean)
									.join(' · ') || user.email}
							/>
						</div>
						<div class="hidden shrink-0 text-right sm:block">
							{#if !user.companyId}
								<Badge tone="neutral">
									{user.otherCompanies > 0 ? 'Eingeladen' : 'Kein Unternehmen'}
								</Badge>
							{:else if user.onboardingCompletedAt}
								<SubscriptionBadge status={user.status} />
							{:else}
								<Badge tone="neutral">
									{labelOf(ONBOARDING_STEP_LABELS, user.onboardingStep, 'Onboarding offen')}
								</Badge>
							{/if}
						</div>
						<span class="tnum w-[84px] shrink-0 text-right text-[12.5px] text-ink-500">
							{formatRelative(user.createdAt)}
						</span>
					</li>
				{:else}
					<li>{@render note('Noch keine Registrierungen.')}</li>
				{/each}
			</ul>
		</Card>

		<Card title="Letzte Aktivität">
			{#snippet action()}
				<a href={resolve('/(admin)/aktivitaet')} class={linkClass}>Alle anzeigen</a>
			{/snippet}
			<ActivityList rows={data.feed} />
		</Card>
	</div>
</div>

<style>
	/* Karten einer Reihe blenden nacheinander ein, die Reihen versetzt. */
	.reveal > :global(*) {
		opacity: 0;
	}
	.revealed .reveal > :global(*) {
		animation: card-in 420ms cubic-bezier(0.22, 1, 0.36, 1) both;
		animation-delay: calc(var(--row) * 70ms);
	}
	.revealed .reveal > :global(:nth-child(2)) {
		animation-delay: calc(var(--row) * 70ms + 50ms);
	}
	.revealed .reveal > :global(:nth-child(3)) {
		animation-delay: calc(var(--row) * 70ms + 100ms);
	}

	@keyframes card-in {
		from {
			opacity: 0;
			transform: translateY(12px);
		}
		to {
			opacity: 1;
			transform: none;
		}
	}

	@media (prefers-reduced-motion: reduce), (scripting: none) {
		.reveal > :global(*) {
			opacity: 1;
		}
		.revealed .reveal > :global(*) {
			animation: none;
		}
	}
</style>
