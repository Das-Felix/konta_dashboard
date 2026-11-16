import { error, fail } from '@sveltejs/kit';
import { getManageAccess, verifyStepUp } from '#lib/server/manage/access.js';
import {
	ManageError,
	PLAN_TIERS,
	grantPlan,
	isComped,
	isPayingViaStripe,
	revokePlan,
	revokedStatus,
	setFeatureFlags,
	subscriptionVersion
} from '#lib/server/manage/operations.js';
import {
	getFeatureFlagValues,
	getManageCompany,
	listManagedCompanies,
	searchCompanies
} from '#lib/server/queries/manage.js';

/** @type {import('./$types').PageServerLoad} */
export async function load({ locals, url }) {
	const access = await getManageAccess(locals.admin);
	if (access.status !== 'ready') return { access, manage: null };

	const search = (url.searchParams.get('q') ?? '').trim().slice(0, 200);
	const companyId = url.searchParams.get('firma');

	const [flags, managed, results, company] = await Promise.all([
		getFeatureFlagValues(),
		listManagedCompanies(),
		search ? searchCompanies(search) : Promise.resolve(null),
		companyId ? getManageCompany(companyId) : Promise.resolve(null)
	]);

	const subscription =
		company?.rawStatus && company.plan
			? {
					status: company.rawStatus,
					plan: company.plan,
					lastSyncSource: company.lastSyncSource,
					stripeSubscriptionId: company.stripeSubscriptionId
				}
			: null;

	return {
		access: { status: access.status },
		manage: {
			flags,
			plans: PLAN_TIERS,
			managed,
			search,
			results,
			companyId,
			company: company && {
				...company,
				subscription: subscription && {
					version: subscriptionVersion(subscription),
					comped: isComped(subscription),
					payingViaStripe: isPayingViaStripe(subscription),
					revokesTo: revokedStatus(subscription)
				}
			}
		}
	};
}

/** @type {Record<'invalid' | 'locked', string>} */
const STEP_UP_ERRORS = {
	invalid: 'Der Code stimmt nicht oder wurde schon verwendet. Nimm den nächsten aus deiner App.',
	locked: 'Zu viele falsche Codes. Probier es in 15 Minuten wieder.'
};

/**
 * Gemeinsamer Ablauf jeder Änderung: Zugang frisch prüfen, Code prüfen und
 * verbrauchen, dann genau eine Operation.
 *
 * @template T
 * @param {{ locals: App.Locals, request: Request }} event
 * @param {'flags' | 'grant' | 'revoke'} action
 * @param {(form: FormData, actor: { id: string, email: string }) => Promise<T>} run
 * @param {(result: T) => string} success
 */
async function change({ locals, request }, action, run, success) {
	const access = await getManageAccess(locals.admin);
	if (access.status !== 'ready') error(403, 'Verwaltung ist nicht verfügbar.');

	const form = await request.formData();
	const step = verifyStepUp(access.manager, String(form.get('code') ?? ''));
	if (step !== 'ok')
		return fail(step === 'locked' ? 429 : 400, { action, error: STEP_UP_ERRORS[step] });

	try {
		const result = await run(form, { id: access.manager.id, email: access.manager.email });
		return { action, success: success(result) };
	} catch (err) {
		if (err instanceof ManageError) return fail(409, { action, error: err.message });
		console.error('[verwaltung] change failed', { action, admin: access.manager.email }, err);
		return fail(500, { action, error: 'Das hat nicht geklappt. Es wurde nichts geändert.' });
	}
}

/**
 * @param {FormData} form
 * @param {string} key
 * @returns {string}
 */
function field(form, key) {
	return String(form.get(key) ?? '');
}

/** @type {import('./$types').Actions} */
export const actions = {
	flags: (event) =>
		change(
			event,
			'flags',
			(form, actor) =>
				setFeatureFlags({
					companyId: field(form, 'companyId'),
					flags: form.getAll('flag').map(String),
					expected: field(form, 'expected').split(',').filter(Boolean),
					actor
				}),
			(result) => (result.changed ? 'Feature-Flags gespeichert.' : 'Nichts geändert.')
		),

	grant: (event) =>
		change(
			event,
			'grant',
			(form, actor) =>
				grantPlan({
					companyId: field(form, 'companyId'),
					plan: field(form, 'plan'),
					expected: field(form, 'expected'),
					actor
				}),
			(result) => (result.changed ? 'Tarif freigeschaltet.' : 'Nichts geändert.')
		),

	revoke: (event) =>
		change(
			event,
			'revoke',
			(form, actor) =>
				revokePlan({
					companyId: field(form, 'companyId'),
					expected: field(form, 'expected'),
					actor
				}),
			() => 'Freischaltung beendet.'
		)
};
