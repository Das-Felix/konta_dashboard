/**
 * Anzeigetexte für Werte aus der Konta-Datenbank und aus OpenPanel.
 *
 * Quelle der Wahrheit für die Werte selbst ist die Konta-App:
 * - Audit: `src/lib/audit/labels.js`
 * - Umfrage: `src/lib/onboarding/labels.js`
 * - Onboarding-Schritte: `src/lib/onboarding/steps.js`
 * - Leitfaden: `src/lib/guide/steps.js`
 * - Analytics-Ereignisse: `src/lib/server/analytics/events.js` und die
 *   `trackServerEvent`-Aufrufe in den Routen.
 *
 * Unbekannte Werte fallen auf den Rohwert zurück, damit neue Werte in der App
 * hier nichts kaputt machen.
 */

/**
 * @typedef {'green' | 'soft' | 'neutral' | 'ink' | 'error'} Tone
 */

/** @type {Record<string, string>} */
export const ENTITY_TYPE_LABELS = {
	invoice: 'Beleg / Rechnung',
	issued_invoice: 'Ausgangsrechnung',
	offer: 'Angebot',
	dunning: 'Mahnung',
	recurring_invoice: 'Dauerrechnung',
	contact: 'Kontakt',
	contact_person: 'Ansprechperson',
	product: 'Produkt',
	unit: 'Einheit',
	textTemplate: 'Textvorlage',
	asset: 'Anlage',
	mileage_trip: 'Fahrt',
	vehicle: 'Fahrzeug',
	company: 'Unternehmen',
	subscription: 'Abo',
	bank_account: 'Bankkonto',
	bank_import: 'Kontoauszug',
	bank_transaction: 'Bankumsatz',
	dunning_stage: 'Mahnstufe',
	number_series: 'Nummernkreis',
	document_defaults: 'Standardwerte',
	notification_settings: 'Benachrichtigungen',
	custom_category: 'Kategorie',
	custom_category_group: 'Kategoriegruppe',
	position: 'Position',
	position_area: 'Positionsbereich',
	membership: 'Team',
	invitation: 'Einladung',
	// Vorlagen und Medien protokolliert die App mit Modellnamen und Aktionen
	// in Großbuchstaben.
	DocumentTemplate: 'Vorlage',
	MediaImage: 'Bild',
	MediaFontFamily: 'Schrift'
};

/** @type {Record<string, string>} */
export const ACTION_LABELS = {
	create: 'Erstellt',
	update: 'Geändert',
	confirm: 'Bestätigt',
	issue: 'Ausgestellt',
	storno: 'Storniert',
	delete: 'Gelöscht',
	payment: 'Zahlung aktualisiert',
	archive: 'Archiviert',
	restore: 'Wiederhergestellt',
	unlink_contact: 'Kontakt getrennt',
	ear_sync: 'Kilometergeld synchronisiert',
	subscription_sync: 'Abo aktualisiert',
	// Nur aus /verwaltung des Dashboards.
	feature_flags: 'Feature-Flags geändert',
	plan_grant: 'Tarif freigeschaltet',
	plan_revoke: 'Freischaltung beendet',
	pause: 'Pausiert',
	resume: 'Fortgesetzt',
	end: 'Beendet',
	run: 'Lauf ausgeführt',
	run_failed: 'Lauf fehlgeschlagen',
	run_retry: 'Lauf wiederholt',
	auto_pause: 'Automatisch pausiert',
	import: 'Importiert',
	match: 'Zugeordnet',
	unmatch: 'Zuordnung gelöst',
	ignore: 'Ohne Beleg markiert',
	unignore: 'Markierung aufgehoben',
	export: 'Exportiert',
	reset: 'Zurückgesetzt',
	setDefault: 'Als Standard gesetzt',
	remove: 'Entfernt',
	leave: 'Verlassen',
	// Ältere Einträge, aus der Zeit der Rollen Mitglied und Steuerberatung.
	role_change: 'Rolle geändert',
	permissions_change: 'Berechtigungen geändert',
	invite: 'Eingeladen',
	resend: 'Erneut gesendet',
	revoke: 'Zurückgezogen',
	draft: 'Auf Entwurf gesetzt',
	send: 'Versendet',
	accept: 'Angenommen',
	reject: 'Abgelehnt',
	expire: 'Abgelaufen',
	settle: 'Erledigt',
	cancel: 'Storniert',
	CREATE: 'Erstellt',
	UPDATE: 'Geändert',
	ACTIVATE: 'Aktiviert',
	DELETE: 'Gelöscht'
};

/**
 * Auslöser eines Eintrags im Änderungsprotokoll (`AuditActorType`).
 *
 * @type {Record<string, string>}
 */
export const ACTOR_TYPE_LABELS = {
	USER: 'Nutzer',
	AGENT: 'Konta MCP',
	SYSTEM: 'System',
	UNKNOWN: 'Unbekannt'
};

/**
 * Wer einen Eintrag ausgelöst hat, wie `auditActor()` in der App: zuerst der
 * Name beim Schreiben, damit ein gelöschter Login genannt bleibt, sonst der
 * Name des Logins heute. Änderungen über Konta MCP tragen zusätzlich `via`.
 *
 * @param {{ actorType: string, actorName?: string | null, name?: string | null }} entry
 * @returns {{ name: string, via: string | null }}
 */
export function auditActor({ actorType, actorName, name }) {
	return {
		name: actorName || name?.trim() || (actorType === 'SYSTEM' ? 'System' : 'Unbekannt'),
		via: actorType === 'AGENT' ? 'über Konta MCP' : null
	};
}

/**
 * @param {string} value
 * @returns {string}
 */
export function entityTypeLabel(value) {
	return ENTITY_TYPE_LABELS[value] ?? value;
}

/**
 * @param {string} value
 * @returns {string}
 */
export function actionLabel(value) {
	return ACTION_LABELS[value] ?? value;
}

/** @type {Record<string, { label: string, tone: Tone }>} */
export const SUBSCRIPTION_STATUS = {
	TRIALING: { label: 'Test', tone: 'soft' },
	TRIAL_EXPIRED: { label: 'Test abgelaufen', tone: 'neutral' },
	ACTIVE: { label: 'Zahlend', tone: 'green' },
	// Kein Wert der App: ACTIVE ohne Stripe, unter /verwaltung freigeschaltet.
	COMPED: { label: 'Freigeschaltet', tone: 'ink' },
	PAST_DUE: { label: 'Zahlung offen', tone: 'error' },
	CANCELED: { label: 'Gekündigt', tone: 'neutral' }
};

/**
 * @param {string | null | undefined} status
 * @returns {{ label: string, tone: Tone }}
 */
export function subscriptionStatus(status) {
	if (!status) return { label: 'Kein Abo', tone: 'neutral' };
	return SUBSCRIPTION_STATUS[status] ?? { label: status, tone: 'neutral' };
}

/** @type {Record<string, string>} */
export const PLAN_LABELS = {
	START: 'Konta Start',
	KOMPLETT: 'Konta Komplett'
};

/** @type {Record<string, string>} */
export const INTERVAL_LABELS = {
	MONTHLY: 'Monatlich',
	YEARLY: 'Jährlich'
};

/** @type {Record<string, string>} */
export const VAT_MODE_LABELS = {
	KLEINUNTERNEHMER: 'Kleinunternehmer',
	REGELBESTEUERT: 'Regelbesteuert'
};

/** Feature-Flags der App (`FeatureFlag`-Enum in `konta_app/prisma/schema.prisma`). */
/** @type {Record<string, string>} */
export const FEATURE_FLAG_LABELS = {
	BANKING: 'Banking',
	EXTRACTION_SETTINGS: 'Belegerkennung-Einstellungen',
	ACCOUNT_ARCHIVE: 'Kontosicherung',
	MCP: 'Konta MCP',
	CHART_OF_ACCOUNTS: 'Positionen und Kontenplan'
};

/** @type {Record<string, string>} */
export const UVA_PERIOD_LABELS = {
	MONTHLY: 'UVA monatlich',
	QUARTERLY: 'UVA vierteljährlich'
};

/** @type {Record<string, string>} */
export const LEAD_SOURCE_LABELS = {
	GOOGLE: 'Google-Suche',
	AI_CHAT: 'Chat-Assistent',
	SOCIAL_MEDIA: 'Social Media',
	EMPFEHLUNG: 'Empfehlung',
	STEUERBERATER: 'Steuerberatung',
	WIRTSCHAFTSKAMMER: 'Wirtschaftskammer',
	PODCAST_BLOG: 'Podcast oder Blog',
	SONSTIGES: 'Woanders'
};

/** @type {Record<string, string>} */
export const CURRENT_TOOL_LABELS = {
	FREEFINANCE: 'FreeFinance',
	SEVDESK: 'sevdesk',
	EVERBILL: 'everbill',
	LEXOFFICE: 'Lexware Office',
	KALKUEL: 'Kalkül',
	EXCEL: 'Tabellenkalkulation',
	PAPER_WORD_NOTES: 'Papier, Word oder Notizen',
	KEINS: 'Startet gerade',
	OTHER_SOFTWARE: 'Andere Software',
	WORD_NOTIZEN: 'Word oder Notizen',
	PAPIER: 'Auf Papier',
	STEUERBERATER_MACHT_ES: 'Macht die Steuerberatung',
	WISO: 'WISO',
	FINANZONLINE: 'Direkt in FinanzOnline',
	SONSTIGES: 'Etwas anderes'
};

/**
 * Berechtigungen eines Mitglieds (`company_memberships.permissions`, gleiche
 * Werte auch auf `company_invitations`). Ohne Eintrag darf es nur ansehen.
 *
 * @type {Record<string, string>}
 */
export const PERMISSION_LABELS = {
	'bookkeeping.write': 'Buchhaltung',
	'documents.write': 'Rechnungen und Angebote',
	'settings.business': 'Dokument-Einstellungen',
	'notifications.receive': 'Benachrichtigungen'
};

/**
 * @param {string[] | null | undefined} permissions
 * @returns {string} z. B. „Buchhaltung, Benachrichtigungen“
 */
export function permissionSummary(permissions) {
	if (!permissions || permissions.length === 0) return 'Nur ansehen';
	return permissions.map((permission) => labelOf(PERMISSION_LABELS, permission)).join(', ');
}

/**
 * Kurzfassung der Mitgliedschaften in fremden Unternehmen, z. B. „Mitglied in
 * 2 Unternehmen“. Leer ohne.
 *
 * @param {number} count
 * @returns {string}
 */
export function membershipSummary(count) {
	return count > 0 ? `Mitglied in ${count} Unternehmen` : '';
}

/** Reihenfolge des Onboarding-Wizards (Passwort ist Schritt 0). */
export const ONBOARDING_STEPS = [
	'steuerstatus',
	'uid',
	'unternehmen',
	'uva',
	'fragen',
	'bestaetigung',
	'plan'
];

/** @type {Record<string, string>} */
export const ONBOARDING_STEP_LABELS = {
	steuerstatus: 'Steuerstatus',
	uid: 'UID-Nummer',
	unternehmen: 'Unternehmen',
	uva: 'UVA-Einstellungen',
	fragen: 'Umfrage',
	bestaetigung: 'E-Mail bestätigen',
	plan: 'Tarif wählen'
};

/** @type {Record<string, string>} */
export const GUIDE_STEP_LABELS = {
	unternehmen: 'Unternehmen vervollständigen',
	briefpapier: 'Briefpapier gestalten',
	vorlagen: 'Vorlagen ansehen',
	kontakt: 'Ersten Kontakt anlegen',
	rechnung: 'Erste Rechnung schreiben',
	beleg: 'Ersten Beleg hochladen'
};

/** @type {Record<string, { label: string, tone: Tone }>} */
export const LOGIN_RESULT = {
	SUCCESS: { label: 'Erfolgreich', tone: 'green' },
	INVALID_CREDENTIALS: { label: 'Falsches Passwort', tone: 'error' },
	RATE_LIMITED: { label: 'Gesperrt (zu viele Versuche)', tone: 'error' },
	INVALID_CODE: { label: 'Falscher 2FA-Code', tone: 'error' },
	INVALID_BACKUP_CODE: { label: 'Falscher Backup-Code', tone: 'error' },
	EXPIRED_OR_MISSING_PENDING: { label: '2FA abgelaufen', tone: 'neutral' }
};

/** @type {Record<string, string>} */
export const NOTIFICATION_CATEGORY_LABELS = {
	RECURRING_INVOICE: 'Dauerrechnung',
	ERROR: 'Fehler',
	TAX_DEADLINE: 'Steuerfrist',
	PAYMENT_DUE: 'Zahlung fällig',
	OFFER: 'Angebot',
	MAIL_IMPORT: 'Belegimport'
};

/**
 * Typen der Plattform-Mails (`email_logs.type`), Quelle:
 * `konta_app/src/lib/server/email/lifecycle/catalog.js`. Unbekannte Typen
 * zeigt `emailTypeLabel` roh an, ein neuer Typ in der App bricht hier nichts.
 *
 * @type {Record<string, { label: string, group: string }>}
 */
export const EMAIL_TYPES = {
	welcome: { label: 'Willkommen', group: 'Onboarding' },
	onboarding_reminder: { label: 'Onboarding-Erinnerung', group: 'Onboarding' },
	activation_nudge: { label: 'Erste Schritte', group: 'Onboarding' },
	trial_reminder_14d: { label: 'Test endet in 14 Tagen', group: 'Testzeitraum' },
	trial_reminder_7d: { label: 'Test endet in 7 Tagen', group: 'Testzeitraum' },
	trial_reminder_1d: { label: 'Test endet morgen', group: 'Testzeitraum' },
	trial_expired: { label: 'Test abgelaufen', group: 'Testzeitraum' },
	trial_winback: { label: 'Rückholung nach Test', group: 'Testzeitraum' },
	security_password_changed: { label: 'Passwort geändert', group: 'Sicherheit' },
	security_password_reset: { label: 'Passwort zurückgesetzt', group: 'Sicherheit' },
	security_2fa_enabled: { label: '2FA aktiviert', group: 'Sicherheit' },
	security_2fa_disabled: { label: '2FA deaktiviert', group: 'Sicherheit' },
	security_backup_code_used: { label: 'Backup-Code verwendet', group: 'Sicherheit' },
	security_email_changed: { label: 'E-Mail geändert', group: 'Sicherheit' },
	security_mcp_connected: { label: 'Konta MCP verbunden', group: 'Sicherheit' },
	security_mcp_disconnected: { label: 'Konta MCP getrennt', group: 'Sicherheit' },
	security_account_deleted: { label: 'Konto gelöscht', group: 'Sicherheit' },
	email_verification: { label: 'Bestätigungscode', group: 'Konto' },
	password_reset: { label: 'Passwort vergessen', group: 'Konto' },
	account_reset: { label: 'Konto zurücksetzen', group: 'Konto' },
	invitation: { label: 'Einladung ins Unternehmen', group: 'Team' },
	company_deleted: { label: 'Unternehmen gelöscht', group: 'Team' },
	support_request: { label: 'Supportanfrage (an uns)', group: 'Support' },
	support_request_confirmation: { label: 'Supportanfrage bestätigt', group: 'Support' },
	notification: { label: 'Benachrichtigung', group: 'Benachrichtigung' },
	// Nur aus /rundmail des Dashboards.
	broadcast: { label: 'Rundmail', group: 'Rundmail' }
};

/**
 * @param {string} type
 * @returns {string}
 */
export function emailTypeLabel(type) {
	return EMAIL_TYPES[type]?.label ?? type;
}

/** @type {Record<string, { label: string, tone: Tone }>} */
export const EMAIL_STATUS = {
	SENT: { label: 'Versendet', tone: 'green' },
	FAILED: { label: 'Fehlgeschlagen', tone: 'error' },
	SKIPPED: { label: 'Übersprungen', tone: 'neutral' },
	PENDING: { label: 'Läuft', tone: 'soft' }
};

/**
 * Analytics-Ereignisse der Konta-App. Gruppen dienen den Filtern und der
 * Farbe in der Zeitleiste.
 *
 * @type {Record<string, { label: string, group: string }>}
 */
export const EVENT_CATALOG = {
	screen_view: { label: 'Seite aufgerufen', group: 'Navigation' },
	signup: { label: 'Registriert', group: 'Konto' },
	signin: { label: 'Angemeldet', group: 'Konto' },
	signout: { label: 'Abgemeldet', group: 'Konto' },
	email_verified: { label: 'E-Mail bestätigt', group: 'Konto' },
	verification_resent: { label: 'Bestätigungscode erneut gesendet', group: 'Konto' },
	two_factor_enabled: { label: '2FA aktiviert', group: 'Konto' },
	two_factor_disabled: { label: '2FA deaktiviert', group: 'Konto' },
	account_deleted: { label: 'Konto gelöscht', group: 'Konto' },
	account_reset: { label: 'Konto zurückgesetzt', group: 'Konto' },
	company_deleted: { label: 'Unternehmen gelöscht', group: 'Konto' },
	onboarding_step_completed: { label: 'Onboarding-Schritt erledigt', group: 'Onboarding' },
	onboarding_uid_lookup: { label: 'UID abgefragt', group: 'Onboarding' },
	onboarding_completed: { label: 'Onboarding abgeschlossen', group: 'Onboarding' },
	receipt_uploaded: { label: 'Beleg hochgeladen', group: 'Belege' },
	receipt_manual_created: { label: 'Beleg manuell erfasst', group: 'Belege' },
	receipt_confirmed: { label: 'Beleg bestätigt', group: 'Belege' },
	receipt_updated: { label: 'Beleg geändert', group: 'Belege' },
	receipt_deleted: { label: 'Beleg gelöscht', group: 'Belege' },
	receipt_skipped: { label: 'Beleg übersprungen', group: 'Belege' },
	receipt_rescanned: { label: 'Beleg neu erkannt', group: 'Belege' },
	receipt_contact_unlinked: { label: 'Kontakt vom Beleg getrennt', group: 'Belege' },
	mail_import_connect: { label: 'Belegimport verbunden', group: 'Belege' },
	extraction_completed: { label: 'Belegerkennung fertig', group: 'Belege' },
	extraction_failed: { label: 'Belegerkennung fehlgeschlagen', group: 'Belege' },
	contact_suggestion_resolved: { label: 'Kontaktvorschlag entschieden', group: 'Belege' },
	invoice_created: { label: 'Rechnung angelegt', group: 'Rechnungen' },
	invoice_updated: { label: 'Rechnung geändert', group: 'Rechnungen' },
	invoice_draft_deleted: { label: 'Rechnungsentwurf gelöscht', group: 'Rechnungen' },
	invoice_issued: { label: 'Rechnung ausgestellt', group: 'Rechnungen' },
	invoice_stornoed: { label: 'Rechnung storniert', group: 'Rechnungen' },
	invoice_payment_updated: { label: 'Zahlung erfasst', group: 'Rechnungen' },
	invoice_email_sent: { label: 'Rechnung per Mail versendet', group: 'Rechnungen' },
	invoice_pdf_downloaded: { label: 'Rechnungs-PDF geladen', group: 'Rechnungen' },
	invoice_einvoice_exported: { label: 'E-Rechnung exportiert', group: 'Rechnungen' },
	einvoice_viewer_used: { label: 'E-Rechnung angesehen', group: 'Rechnungen' },
	offer_created: { label: 'Angebot angelegt', group: 'Angebote' },
	offer_status_changed: { label: 'Angebotsstatus geändert', group: 'Angebote' },
	offer_email_sent: { label: 'Angebot per Mail versendet', group: 'Angebote' },
	offer_converted_to_invoice: { label: 'Angebot abgerechnet', group: 'Angebote' },
	dunning_created: { label: 'Mahnung angelegt', group: 'Mahnungen' },
	dunning_status_changed: { label: 'Mahnungsstatus geändert', group: 'Mahnungen' },
	dunning_email_sent: { label: 'Mahnung per Mail versendet', group: 'Mahnungen' },
	dunning_pdf_downloaded: { label: 'Mahnungs-PDF geladen', group: 'Mahnungen' },
	recurring_created: { label: 'Dauerrechnung angelegt', group: 'Dauerrechnungen' },
	recurring_updated: { label: 'Dauerrechnung geändert', group: 'Dauerrechnungen' },
	recurring_paused: { label: 'Dauerrechnung pausiert', group: 'Dauerrechnungen' },
	recurring_resumed: { label: 'Dauerrechnung fortgesetzt', group: 'Dauerrechnungen' },
	recurring_ended: { label: 'Dauerrechnung beendet', group: 'Dauerrechnungen' },
	recurring_deleted: { label: 'Dauerrechnung gelöscht', group: 'Dauerrechnungen' },
	recurring_run: { label: 'Dauerrechnung gelaufen', group: 'Dauerrechnungen' },
	recurring_run_failed: { label: 'Dauerrechnung fehlgeschlagen', group: 'Dauerrechnungen' },
	recurring_run_retried: { label: 'Dauerrechnung wiederholt', group: 'Dauerrechnungen' },
	asset_created: { label: 'Anlage angelegt', group: 'Anlagen' },
	asset_confirmed: { label: 'Anlage bestätigt', group: 'Anlagen' },
	asset_updated: { label: 'Anlage geändert', group: 'Anlagen' },
	asset_deleted: { label: 'Anlage gelöscht', group: 'Anlagen' },
	asset_classification_completed: { label: 'Anlage eingestuft', group: 'Anlagen' },
	vehicle_created: { label: 'Fahrzeug angelegt', group: 'Fahrtenbuch' },
	vehicle_archived: { label: 'Fahrzeug archiviert', group: 'Fahrtenbuch' },
	vehicle_restored: { label: 'Fahrzeug wiederhergestellt', group: 'Fahrtenbuch' },
	vehicle_deleted: { label: 'Fahrzeug gelöscht', group: 'Fahrtenbuch' },
	trip_created: { label: 'Fahrt erfasst', group: 'Fahrtenbuch' },
	trip_updated: { label: 'Fahrt geändert', group: 'Fahrtenbuch' },
	trip_deleted: { label: 'Fahrt gelöscht', group: 'Fahrtenbuch' },
	contact_created: { label: 'Kontakt angelegt', group: 'Stammdaten' },
	product_created: { label: 'Produkt angelegt', group: 'Stammdaten' },
	company_settings_updated: { label: 'Unternehmensdaten geändert', group: 'Einstellungen' },
	number_series_updated: { label: 'Nummernkreis geändert', group: 'Einstellungen' },
	smtp_test: { label: 'SMTP getestet', group: 'Einstellungen' },
	tax_export_downloaded: { label: 'Steuerexport geladen', group: 'Einstellungen' },
	support_opened: { label: 'Support geöffnet', group: 'Support' },
	support_submitted: { label: 'Supportanfrage gesendet', group: 'Support' }
};

/**
 * Die Ereignisse, die für Produktnutzung zählen (ohne Seitenaufrufe und
 * reine Kontoereignisse). Reihenfolge = Reihenfolge in der Auswertung.
 */
export const KEY_EVENTS = [
	'signup',
	'onboarding_completed',
	'receipt_uploaded',
	'receipt_confirmed',
	'invoice_issued',
	'invoice_email_sent',
	'offer_created',
	'contact_created',
	'recurring_created',
	'dunning_created',
	'asset_created',
	'trip_created',
	'tax_export_downloaded',
	'support_submitted'
];

/**
 * @param {string} name
 * @returns {string}
 */
export function eventLabel(name) {
	return EVENT_CATALOG[name]?.label ?? name.replaceAll('_', ' ');
}

/**
 * @param {string} name
 * @returns {string}
 */
export function eventGroup(name) {
	return EVENT_CATALOG[name]?.group ?? 'Sonstiges';
}

/**
 * @param {Record<string, string>} map
 * @param {string | null | undefined} value
 * @param {string} [fallback]
 * @returns {string}
 */
export function labelOf(map, value, fallback = '—') {
	if (value === null || value === undefined || value === '') return fallback;
	return map[value] ?? value;
}
