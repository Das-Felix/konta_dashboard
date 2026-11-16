/**
 * Wer darf unter /verwaltung schreiben?
 *
 * Lesen darf jeder aus `ADMIN_EMAILS`. Schreiben braucht zusätzlich:
 * 1. die Adresse in `MANAGE_EMAILS`,
 * 2. 2FA am eigenen Konta-Konto, frisch aus der Datenbank geprüft (nicht aus
 *    dem Cookie), damit Abschalten von 2FA oder ein E-Mail-Wechsel sofort
 *    zählt,
 * 3. für jede einzelne Änderung einen frischen TOTP-Code. Jeder Code gilt nur
 *    einmal (siehe `verifyAdminTotp`), Fehlversuche werden pro Konto
 *    gedrosselt.
 *
 * Wer nicht in `MANAGE_EMAILS` steht, bekommt 404: die Seite existiert für
 * ihn nicht.
 */

import { error } from '@sveltejs/kit';
import { DATABASE_WRITE_URL, MANAGE_EMAILS } from '$app/env/private';
import {
	canVerifyTwoFactor,
	clearAttempts,
	findAdminById,
	isAdminEmail,
	registerAttempt,
	verifyAdminTotp
} from '#lib/server/auth.js';

/**
 * @typedef {import('#lib/server/auth.js').AdminCandidate} AdminCandidate
 * @typedef {{ status: 'ready', manager: AdminCandidate }
 *   | { status: 'needs-2fa' }
 *   | { status: 'unconfigured', missing: string[] }} ManageAccess
 */

/**
 * @param {string} email
 * @returns {boolean}
 */
export function isManagerEmail(email) {
	const normalized = email.trim().toLowerCase();
	return isAdminEmail(normalized) && MANAGE_EMAILS.includes(normalized);
}

/**
 * Nur für die Anzeige (Eintrag in der Seitenleiste). Die eigentliche Prüfung
 * macht `getManageAccess`.
 *
 * @param {import('#lib/server/auth.js').AdminSession | null} admin
 * @returns {boolean}
 */
export function canSeeManage(admin) {
	return Boolean(admin && isManagerEmail(admin.email));
}

/**
 * @param {import('#lib/server/auth.js').AdminSession | null} admin
 * @returns {Promise<ManageAccess>} wirft 404 für alle, die nicht verwalten dürfen.
 */
export async function getManageAccess(admin) {
	if (!admin || !isManagerEmail(admin.email)) error(404, 'Not Found');

	/** @type {string[]} */
	const missing = [];
	if (!DATABASE_WRITE_URL) missing.push('DATABASE_WRITE_URL');
	if (!canVerifyTwoFactor()) missing.push('TWO_FACTOR_SECRET_KEY');
	if (missing.length > 0) return { status: 'unconfigured', missing };

	const manager = await findAdminById(admin.userId);
	if (
		!manager ||
		manager.email.toLowerCase() !== admin.email.toLowerCase() ||
		!isManagerEmail(manager.email)
	) {
		error(404, 'Not Found');
	}
	if (!manager.twoFactorEnabled || !manager.twoFactorSecret) return { status: 'needs-2fa' };
	return { status: 'ready', manager };
}

/**
 * Prüft den Code für eine einzelne Änderung.
 *
 * @param {AdminCandidate} manager
 * @param {string} code
 * @returns {'ok' | 'invalid' | 'locked'}
 */
export function verifyStepUp(manager, code) {
	const key = `verwaltung:${manager.id}`;
	if (!registerAttempt(key)) return 'locked';
	if (!verifyAdminTotp(manager, code)) return 'invalid';
	clearAttempts(key);
	return 'ok';
}
