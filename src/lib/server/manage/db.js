/**
 * Schreibzugriff für /verwaltung, getrennt vom Lese-Pool in `db.js`.
 *
 * - Eigene Zugangsdaten (`DATABASE_WRITE_URL`), gedacht für eine Rolle, die
 *   nur die Spalten ändern darf, die /verwaltung braucht (SQL im README). Der
 *   Lese-Pool bleibt read-only, auch wenn hier etwas schiefgeht.
 * - Kein Pool: jede Änderung öffnet eine eigene Verbindung, läuft in genau
 *   einer Transaktion und schließt die Verbindung danach. Zwischen zwei
 *   Änderungen steht keine Verbindung mit Schreibrechten offen.
 * - Kurze Zeitlimits, damit eine gesperrte Zeile nichts aufhält.
 */

import pg from 'pg';
import { DATABASE_WRITE_URL } from '$app/env/private';

/**
 * Führt `work` in einer eigenen Transaktion auf einer frischen Verbindung
 * aus. Wirft `work`, wird zurückgerollt; die Verbindung wird immer
 * geschlossen.
 *
 * @template T
 * @param {(client: pg.Client) => Promise<T>} work
 * @returns {Promise<T>}
 */
export async function withWriteTransaction(work) {
	if (!DATABASE_WRITE_URL) throw new Error('DATABASE_WRITE_URL fehlt.');
	const client = new pg.Client({
		connectionString: DATABASE_WRITE_URL,
		application_name: 'konta-admin-verwaltung',
		connectionTimeoutMillis: 5_000,
		statement_timeout: 5_000,
		lock_timeout: 3_000,
		idle_in_transaction_session_timeout: 10_000
	});
	client.on('error', (error) => console.error('[verwaltung] db client error', error));
	await client.connect();
	try {
		await client.query('BEGIN');
		const result = await work(client);
		await client.query('COMMIT');
		return result;
	} catch (error) {
		await client.query('ROLLBACK').catch(() => {});
		throw error;
	} finally {
		await client.end().catch(() => {});
	}
}
