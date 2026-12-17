## Konta Admin

Internes Dashboard für Konta (siehe README). Liest die Datenbank der Konta-App
(`das-felix/konta_app`) ausschließlich lesend und OpenPanel über die Export-API.

- **SvelteKit 3**: Config in `vite.config.js` (`sveltekit({...})`), kein
  `svelte.config.js`. Imports aus `src/lib` über `#lib/...`. Env-Variablen in
  `src/env.js` (`defineEnvVars`), Zugriff über `$app/env/private`. `resolve()`
  nimmt Route-IDs mit Gruppen (`resolve('/(admin)/nutzer/[id]', { id })`).
  Link-Option `data-sveltekit-reset="false"` statt `noscroll`/`keepfocus`.
- **Typen**: JavaScript mit JSDoc, `checkJs`. `npm run check` muss ohne Fehler
  laufen. Casts per `/** @type {X} */ (expr)`.
- **Datenbank**: nur `SELECT`. Spaltennamen sind camelCase in Anführungszeichen
  (Prisma-Default), Tabellen per `@@map` (siehe `konta_app/prisma/schema.prisma`).
  Zeitstempel sind UTC ohne Zone; Tagesgrenzen über `viennaDate()` /
  `viennaDayStart()` aus `src/lib/server/db.js`.
- **Unternehmen und Logins**: `users` sind Logins, verbunden über
  `company_memberships` (genau ein `OWNER` pro Unternehmen, sonst `MEMBER` mit
  `permissions`). Ein Login kann auch nur fremden Unternehmen angehören.
  Onboarding und Feature-Flags stehen auf `companies`, Abo und Funnel zählen
  pro Unternehmen, Nutzer pro Login. Joins über `OWNER_OF_COMPANY` /
  `OWNED_COMPANY` aus `queries/shared.js`, nie mehrere Mitgliedschaften
  ungefiltert joinen (zählt doppelt).
- **Aktive Nutzer**: DAU, WAU und MAU nur über `getActiveUsers()` bzw.
  `getDatabaseActivity()` + `withOpenPanel()` aus `queries/active-users.js`
  (Datenbank und OpenPanel pro Person und Tag zusammen). Nie aus
  `ACTIVITY_SOURCE` allein, das zählt frühere Tage zu niedrig.
- **Testphase**: die App lässt abgelaufene Tests auf `TRIALING` stehen. Nie
  `status = 'TRIALING'` abfragen, sondern `trialingSql()`, `trialExpiredSql()`
  oder `statusSql()`.
- **Verwaltung** (`/verwaltung`): einzige Ausnahme vom Nur-Lesen. Geschrieben
  wird nur in `src/lib/server/manage/operations.js` über
  `withWriteTransaction()` (eigene Rolle, eigene Verbindung pro Änderung,
  Audit-Eintrag in derselben Transaktion), jede Änderung mit frischem
  TOTP-Code. Neue Schreib-Operationen brauchen neue Spalten-Grants im README.
  Nie über MCP anbieten. Freigeschaltete Abos (`status = 'ACTIVE'` und
  `lastSyncSource = 'admin'` oder kein `stripeSubscriptionId`, also auch
  direkt in der Datenbank aktivierte) zählen nie als zahlend: `payingSql()` /
  `statusSql()` aus `queries/shared.js` verwenden.
- **Rundmail** (`/rundmail`): gleicher Zugang wie `/verwaltung`, Versand über
  Lettermint (`src/lib/server/lettermint.js`). Schreiben nur `sendBroadcast()`
  in `operations.js` (Zeilen in `email_logs` vor dem Versand, Typ
  `broadcast`). Empfänger kommen als IDs, Adressen, Einwilligung und
  Bestätigung liest der Server selbst; alle Prüfungen vor dem TOTP-Code. Eine
  `broadcastId` gehört zu genau einem Inhalt (`metadata.contentHash`), ein
  zweiter Versand damit schickt nur `FAILED`-Zeilen erneut (nie `SENT` oder
  `PENDING`). Unklarer Ausgang bei Lettermint (Timeout, 5xx) bleibt `PENDING`,
  nie `FAILED`. Filter und Rendering sind reine Module in
  `src/lib/broadcast/`, geteilt von Vorschau und Versand, und laufen in
  linearer Zeit (keine Regex, die bei offenen Tags quadratisch wird).
  Fremdes HTML nur im `<iframe sandbox="">`, nie `{@html}`.
- **Design und Texte**: wie in der Konta-App, also Konta-Styleguide
  (`konta_app/docs/design/konta-styleguide.md`) und die Regeln aus
  `konta_app/AGENTS.md` (Abschnitte Design und Copywriting): nur
  `green`/`violet`/`ink`-Töne, Karten mit `border-ink/7` + `shadow-card`,
  `.text-label` für Eyebrows und Tabellenköpfe, Segmented Controls statt Pillen,
  Diagramm-Reihenfolge `ink` → `violet-700` → `green` → `ink-400` → `ink-200`;
  nur das Hauptdiagramm der Übersicht ist grün, wie in der App. Große Zahlen
  über `FloatInNumber`, Veränderungen über `TrendChip`, Karten der Übersicht in
  `src/lib/components/dashboard/` (Vorbild: gleicher Ordner in der App).
  Du-Form, österreichisches Deutsch, keine Gedankenstriche, nie „KI“.
- **MCP**: `/mcp` (`src/routes/mcp/+server.js`) gibt Claude per `MCP_API_KEY`
  dieselben Daten wie das Dashboard. Tools in `src/lib/server/mcp/server.js`
  sind dünne Hüllen um `src/lib/server/queries/*` und `openpanel.js`. Neue
  Auswertungen im Dashboard dort als Tool nachziehen (nur lesende). Freies SQL
  nur über `prepareSql()` + `queryUntrusted()`.
