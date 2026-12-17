import { getDatabaseActivity, withOpenPanel } from '#lib/server/queries/active-users.js';
import {
	getBackgroundHealth,
	getExtractionHealth,
	getFeatureAdoption,
	getTopAuditActions,
	getVolumeSeries
} from '#lib/server/queries/usage.js';
import { parseRange } from '#lib/server/queries/shared.js';

/** @type {import('./$types').PageServerLoad} */
export async function load({ url }) {
	const range = parseRange(url, 30);
	const [activity, volume, adoption, topActions, extraction, background] = await Promise.all([
		getDatabaseActivity(range),
		getVolumeSeries(range),
		getFeatureAdoption(),
		getTopAuditActions(range),
		getExtractionHealth(range),
		getBackgroundHealth(range)
	]);
	return {
		range,
		// Kommt als Stream nach, sobald OpenPanel geantwortet hat.
		active: withOpenPanel(activity),
		volume,
		adoption,
		topActions,
		extraction,
		background
	};
}
