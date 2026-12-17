<script>
	/**
	 * Was gerade auf eine Handlung wartet, jeweils mit dem Weg dorthin. Nur
	 * Aufgaben mit mindestens einem Eintrag erscheinen; ist nichts offen, sagt
	 * die Karte das, statt eine Liste aus Nullen zu zeigen.
	 */
	import { resolve } from '$app/paths';
	import Check from '@lucide/svelte/icons/check';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import CreditCard from '@lucide/svelte/icons/credit-card';
	import Hourglass from '@lucide/svelte/icons/hourglass';
	import Inbox from '@lucide/svelte/icons/inbox';
	import MailX from '@lucide/svelte/icons/mail-x';
	import Repeat from '@lucide/svelte/icons/repeat';
	import ScanLine from '@lucide/svelte/icons/scan-line';
	import Card from '../ui/Card.svelte';
	import { formatNumber } from '#lib/format.js';

	/**
	 * @type {{ kpis: import('#lib/server/queries/overview.js').OverviewKpis, class?: string }}
	 */
	let { kpis, class: className = '' } = $props();

	/**
	 * @param {number} count
	 * @param {string} one
	 * @param {string} many
	 */
	const plural = (count, one, many) => `${formatNumber(count)} ${count === 1 ? one : many}`;

	const items = $derived(
		[
			{
				count: kpis.pastDue,
				icon: CreditCard,
				title: plural(kpis.pastDue, 'Zahlung offen', 'Zahlungen offen'),
				meta: 'Abbuchung fehlgeschlagen',
				href: resolve('/(admin)/nutzer?filter=zahlung_offen'),
				urgent: true
			},
			{
				count: kpis.emailsFailed7d,
				icon: MailX,
				title: plural(kpis.emailsFailed7d, 'Mail nicht verschickt', 'Mails nicht verschickt'),
				meta: 'In den letzten 7 Tagen',
				href: resolve('/(admin)/mails?status=fehlgeschlagen&range=7'),
				urgent: true
			},
			{
				count: kpis.recurringFailed7d,
				icon: Repeat,
				title: plural(
					kpis.recurringFailed7d,
					'Dauerrechnung fehlgeschlagen',
					'Dauerrechnungen fehlgeschlagen'
				),
				meta: 'In den letzten 7 Tagen',
				href: resolve('/(admin)/nutzung?range=7'),
				urgent: true
			},
			{
				count: kpis.trialsEndingSoon,
				icon: Hourglass,
				title: plural(kpis.trialsEndingSoon, 'Test endet bald', 'Tests enden bald'),
				meta: 'In den nächsten 7 Tagen',
				href: resolve('/(admin)/abos'),
				urgent: false
			},
			{
				count: kpis.extractionFailed7d,
				icon: ScanLine,
				title: plural(kpis.extractionFailed7d, 'Beleg nicht erkannt', 'Belege nicht erkannt'),
				meta: 'In den letzten 7 Tagen',
				href: resolve('/(admin)/nutzung?range=7'),
				urgent: false
			},
			{
				count: kpis.mailImportsFailing,
				icon: Inbox,
				title: plural(kpis.mailImportsFailing, 'Belegimport mit Fehler', 'Belegimporte mit Fehler'),
				meta: 'Postfach nicht erreichbar',
				href: resolve('/(admin)/nutzung'),
				urgent: false
			}
		].filter((item) => item.count > 0)
	);
</script>

<Card class={className}>
	<h2 class="m-0 text-[17px] leading-tight font-semibold text-ink">Zu erledigen</h2>
	{#if items.length === 0}
		<div class="mt-4 flex items-center gap-3">
			<span class="flex size-9 shrink-0 items-center justify-center rounded-md bg-green text-ink">
				<Check size={18} strokeWidth={1.75} />
			</span>
			<p class="m-0 text-sm text-ink-700">Alles erledigt. Gerade wartet nichts auf dich.</p>
		</div>
	{:else}
		<ul class="m-0 mt-2 list-none p-0">
			{#each items as item (item.href + item.title)}
				<li class="border-t border-ink-100 first:border-t-0">
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolve() oben -->
					<a
						href={item.href}
						class="focus-ring group -mx-2 flex items-center gap-3 rounded-md px-2 py-3"
					>
						<span
							class="flex size-9 shrink-0 items-center justify-center rounded-md {item.urgent
								? 'bg-error-bg text-error'
								: 'bg-ink-100 text-ink-700'}"
						>
							<item.icon size={17} strokeWidth={1.75} />
						</span>
						<span class="flex min-w-0 flex-1 flex-col gap-0.5">
							<span
								class="truncate text-[14px] leading-snug font-semibold text-ink group-hover:underline"
								>{item.title}</span
							>
							<span class="truncate text-[13px] leading-snug text-ink-500">{item.meta}</span>
						</span>
						<ChevronRight
							size={16}
							strokeWidth={1.75}
							class="shrink-0 text-ink-400 transition-transform duration-150 group-hover:translate-x-0.5"
						/>
					</a>
				</li>
			{/each}
		</ul>
	{/if}
</Card>
