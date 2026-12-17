# Konta Admin

Internes Admin- und Analytics-Dashboard für Konta. Liest die Datenbank der
Konta-App (nur lesend) und die Produktereignisse aus OpenPanel und führt beides
pro Konto zusammen: für Nutzerverhalten, Wachstum und Support.

Gebaut mit SvelteKit 3, Svelte 5, Tailwind 4 und JavaScript mit JSDoc-Typen.
Gestaltung nach dem Konta-Styleguide (Tokens 1:1 aus `konta_app/src/routes/layout.css`).

## Ansichten

| Route          | Inhalt                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/` Übersicht  | Registrierungen im Zeitraum mit Vergleich, Besuchern und Onboarding-Quote, was zu erledigen ist (offene Zahlungen, Tests die bald enden, Fehler), was heute passiert ist, MRR und Abo-Status, Nutzer gesamt und aktiv, aktive Nutzer pro Tag, in 7 und in 30 Tagen (DAU, WAU, MAU) mit Verlauf, Verlauf der Besucher, Funnel, Besucherquellen, neueste Registrierungen, letzte Aktivität                                                                                                                                                                                                                                          |
| `/nutzer`      | Alle Logins mit Suche (Name, E-Mail, Unternehmen, Telefon, ID), Filter nach Abo-Status, Onboarding und ohne eigenes Unternehmen, Sortierung. Unternehmen, Abo und Onboarding sind die des eigenen Unternehmens, weitere Mitgliedschaften stehen kurz darunter                                                                                                                                                                                                                                                                                                                                                                     |
| `/nutzer/[id]` | **Alles zu einem Konto an einem Ort**: Stammdaten, Abo, eigenes Unternehmen mit weiteren Personen, ihren Berechtigungen und offenen Einladungen, Mitgliedschaften in fremden Unternehmen, Belegimport und Konta MCP, Onboarding und Umfrage, Leitfaden, Geräte und Sessions, Logins, genutzte Funktionen, Probleme (fehlgeschlagene Belegerkennung, Dauerrechnungen, Mailzustellung), die letzten Mails von Konta, Aktivitätskalender und eine **Zeitleiste**, die Änderungsprotokoll, Logins, Benachrichtigungen, Plattform-Mails, Kontomeilensteine und OpenPanel-Ereignisse zusammenführt. Direktlinks zu OpenPanel und Stripe |
| `/wachstum`    | Registrierungen pro Woche und Tag, Funnel, Akquise-Kanäle, bisher genutzte Tools, Steuerstatus, Steuerberatung, wo das Onboarding hängt, Bindung nach Registrierungswoche                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `/abos`        | MRR, zahlende Abos nach Tarif, Status aller Unternehmen, Test-zu-Abo-Quote, Tests die bald enden, Zahlungsprobleme und Kündigungen                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `/nutzung`     | Aktive Nutzer (DAU, WAU, MAU) mit Verlauf, Belege und Rechnungen pro Tag, Funktionen im Einsatz, häufigste Aktionen, Belegerkennung (Fehler- und Korrekturquote), Hintergrundjobs und Mailzustellung                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `/mails`       | Plattform-Mails aus `email_logs`: versendet, fehlgeschlagen, übersprungen, hängende Versände, Verlauf pro Tag, Aufschlüsselung nach Typ und ein durchsuchbares Protokoll mit Filter nach Status und Typ                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `/aktivitaet`  | Änderungsprotokoll über alle Unternehmen mit Vorher und Nachher, fehlgeschlagene Logins der letzten 24 Stunden                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `/analytics`   | OpenPanel: Besucher, Sessions, Seitenaufrufe, meistbesuchte Seiten, wichtige Ereignisse, Live-Strom mit aufgelösten Kontonamen                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `/rundmail`    | Nur für `MANAGE_EMAILS`: Rundmails über Lettermint an ausgewählte Konten, mit Vorschau und Testmail (siehe [Rundmail](#rundmail))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `/verwaltung`  | Nur für `MANAGE_EMAILS`: Feature-Flags setzen und Tarife ohne Stripe freischalten (siehe [Verwaltung](#verwaltung))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `/landingpage` | Zweites OpenPanel-Projekt (Website): Besucher, Sessions, Absprungrate, Sessiondauer, meistbesuchte Seiten, Quellen, UTM-Quellen und Kampagnen, Länder, Geräte, Browser, Betriebssysteme                                                                                                                                                                                                                                                                                                                                                                                                                                           |

## Wie die Daten zusammenkommen

- **Datenbank**: direkte SQL-Abfragen (`pg`) gegen das Prisma-Schema der App
  (`src/lib/server/queries/*`). Jede Verbindung läuft mit
  `default_transaction_read_only = on`, das Dashboard kann also nichts ändern.
  Einzige Ausnahme ist `/verwaltung` mit eigener Rolle (siehe unten).
  Tage zählen nach Wiener Zeit.
- **OpenPanel**: die App identifiziert eingeloggte Nutzer mit ihrer User-ID
  (`profileId`), serverseitige Ereignisse tragen dieselbe ID. Das Dashboard
  holt über die Export-API (`/export/events`, `/export/charts`) die Ereignisse
  eines Profils und legt sie in der Zeitleiste neben die Datenbankeinträge
  (`src/lib/timeline.js`). Im Live-Strom werden profileIds zu Namen aufgelöst.
  OpenPanel wird gestreamt: Seiten laden sofort mit den DB-Daten, ein Ausfall
  der API blendet nur die betroffenen Karten aus.
- **Aktiv** heißt: Seitenaufruf in der App, Session-Aktivität, erfolgreicher
  Login oder ein Eintrag im Änderungsprotokoll im Zeitraum. DAU, WAU und MAU
  legen dafür Datenbank und OpenPanel pro Person und Wiener Tag zusammen
  (`src/lib/server/queries/active-users.js`): Eine Session kennt nur ihren
  letzten Zeitpunkt, wer nur gelesen hat, stünde sonst an früheren Tagen nicht
  drin. WAU und MAU sind rollierende Fenster von 7 und 30 Tagen bis
  einschließlich heute. Fehlt OpenPanel, zählt die Datenbank allein und die
  Karte sagt es dazu.

## Anmeldung

Kein eigenes Benutzerkonto: Admins melden sich mit ihrem **Konta-Konto** an,
wenn die E-Mail in `ADMIN_EMAILS` steht. Passwort (Argon2id) und 2FA (TOTP)
werden gegen die Konta-Datenbank geprüft. Ist 2FA aktiv, braucht das Dashboard
denselben `TWO_FACTOR_SECRET_KEY` wie die App. Die Session ist ein signiertes
Cookie (14 Tage, HttpOnly, Secure, SameSite=Lax). Wer aus `ADMIN_EMAILS`
entfernt wird, verliert den Zugang sofort.

## Verwaltung

Unter `/verwaltung` (unten in der Seitenleiste) gibt es zwei Änderungen:

- **Feature-Flags** eines Unternehmens setzen (`companies."featureFlags"`). Die
  Liste der Flags kommt aus dem Enum `FeatureFlag` der Datenbank, neue Flags
  der App tauchen also von selbst auf.
- **Tarif freischalten** für Freunde und interne Teams: Status `ACTIVE` mit
  dem gewählten Tarif, ohne Stripe und ohne Enddatum, markiert mit
  `lastSyncSource = 'admin'`. Das Dashboard zeigt solche Abos als
  „Freigeschaltet“ und zählt sie nie als zahlend oder zum MRR. Dasselbe gilt
  für Abos, die direkt in der Datenbank auf `ACTIVE` gesetzt wurden: ohne
  `stripeSubscriptionId` zahlt niemand. Sie lassen sich unter `/verwaltung`
  wie jede Freischaltung ändern oder beenden; „Tarif ändern“ übernimmt sie
  dabei mit Markierung und Audit-Eintrag. Beenden setzt
  das Konto auf Test zurück (mit dem ursprünglichen Testende, meist also
  schreibgesperrt) oder auf gekündigt, wenn es früher über Stripe gezahlt hat.
  Konten, die gerade über Stripe zahlen, lassen sich nicht freischalten.
  Schließt ein freigeschaltetes Konto selbst ein Abo ab, übernimmt Stripe.

### Sicherheitskonzept

1. **Wer:** nur Adressen in `MANAGE_EMAILS` (zusätzlich zu `ADMIN_EMAILS`).
   Für alle anderen gibt es die Seite nicht (404), auch nicht per direktem
   POST.
2. **2FA ist Pflicht** und wird bei jedem Aufruf frisch aus der Datenbank
   geprüft, nicht aus dem Session-Cookie. Wer 2FA abschaltet oder die E-Mail
   ändert, kann sofort nichts mehr ändern.
3. **Code pro Änderung:** jede einzelne Änderung braucht einen frischen
   TOTP-Code. Jeder Code gilt nur einmal (auch der vom Login), ein mitgelesener
   Code ist damit wertlos. Nach 10 falschen Codes in 15 Minuten ist die
   Verwaltung für das Konto gesperrt. Der Code schützt nebenbei gegen CSRF,
   zusätzlich zur Origin-Prüfung von SvelteKit.
4. **Eigene Datenbankrolle** (`DATABASE_WRITE_URL`), die nur genau die Spalten
   ändern darf, die die Verwaltung braucht. Keine Passwort-Hashes, keine
   Stripe-IDs, kein Löschen, das Änderungsprotokoll nur anhängen. Der Lese-Pool
   des restlichen Dashboards bleibt read-only.
5. **Eine Verbindung pro Änderung:** kein Pool. Jede Änderung öffnet eine
   eigene Verbindung, läuft in genau einer Transaktion mit kurzen Zeitlimits
   und schließt die Verbindung danach (`src/lib/server/manage/db.js`).
6. **Kein Überschreiben fremder Änderungen:** die Zeile wird gesperrt
   (`FOR UPDATE`) und mit dem Stand beim Laden der Seite verglichen. Hat die
   App, ein Stripe-Webhook oder ein zweiter Admin inzwischen etwas geändert,
   wird nichts geschrieben.
7. **Eingaben nur aus festen Werten:** Flags gegen das Enum, Tarife gegen
   `START`/`KOMPLETT`.
8. **Protokoll:** jede Änderung schreibt in derselben Transaktion einen
   Eintrag in `company_audit_logs` (`actorType = SYSTEM`, Admin in `metadata`,
   sichtbar unter `/aktivitaet` und in der Zeitleiste) und eine Logzeile
   `[verwaltung]`. Ohne Protokoll keine Änderung.
9. **Nicht über MCP:** der MCP-Endpunkt bleibt rein lesend.

Grenze: Drosselung und „Code nur einmal“ liegen im Speicher des Prozesses. Das
passt für eine Instanz. Laufen mehrere, braucht es dafür einen gemeinsamen
Speicher.

### Schreibrolle in Postgres

```sql
CREATE ROLE konta_dashboard_manage LOGIN PASSWORD '…';
GRANT CONNECT ON DATABASE buchhaltungssoftware TO konta_dashboard_manage;
GRANT USAGE ON SCHEMA public TO konta_dashboard_manage;
GRANT SELECT (id, "featureFlags"), UPDATE ("featureFlags", "updatedAt")
	ON companies TO konta_dashboard_manage;
GRANT SELECT (id, "companyId", plan, status, "lastSyncSource", "stripeSubscriptionId", "trialEndsAt"),
	UPDATE (plan, status, "billingInterval", "currentPeriodEnd", "cancelAtPeriodEnd",
		"stripeSyncedAt", "lastSyncSource", "updatedAt")
	ON company_subscriptions TO konta_dashboard_manage;
GRANT INSERT ON company_audit_logs TO konta_dashboard_manage;
-- Rundmail (/rundmail): Zeilen anlegen, fehlgeschlagene erneut beanspruchen,
-- Versandstatus setzen, Inhalt einer Rundmail-ID prüfen (metadata.contentHash).
GRANT SELECT (id, "dedupeKey", type, status, attempts, metadata),
	INSERT (id, "userId", "companyId", "toEmail", type, "dedupeKey", status, attempts,
		metadata, "createdAt", "updatedAt"),
	UPDATE (status, attempts, "messageId", error, "sentAt", "toEmail", "updatedAt")
	ON email_logs TO konta_dashboard_manage;
```

Spaltenrechte begrenzen nur Spalten, keine Zeilen: technisch könnte die Rolle
Status und Fehlertext auch von Mails der App in `email_logs` ändern. Der Code
filtert jede Änderung auf die eigenen Zeilen (`dedupeKey` der Rundmail,
`type = 'broadcast'`, eigene IDs). Wer das hart absichern will, nimmt Row
Level Security, etwa `ALTER TABLE email_logs ENABLE ROW LEVEL SECURITY` mit
`CREATE POLICY rundmail ON email_logs TO konta_dashboard_manage USING (type =
'broadcast') WITH CHECK (type = 'broadcast')` und einer Lese-Policy für
`konta_dashboard`. Vorher prüfen, mit welcher Rolle die App schreibt: nur der
Eigentümer der Tabelle und Rollen mit `BYPASSRLS` sind davon ausgenommen.

Dann `DATABASE_WRITE_URL` mit dieser Rolle und `MANAGE_EMAILS` setzen.
`TWO_FACTOR_SECRET_KEY` muss gesetzt sein, und das eigene Konta-Konto braucht
2FA.

## Rundmail

Unter `/rundmail` (unten in der Seitenleiste, wie die Verwaltung) gehen Mails
an viele Konten auf einmal, zum Beispiel eine Aktion zu Weihnachten an alle,
die nicht mehr im Test sind.

- **Empfänger:** Gruppen nach Abo (Zahlend, Zahlung offen, Freigeschaltet,
  Test läuft, Test abgelaufen, Gekündigt, Kein Abo) mit Vorlagen wie „Nicht
  mehr im Test“, dazu „Nur mit Marketing-Einwilligung“ und „Nur bestätigte
  E-Mail“ (beide standardmäßig an) und Onboarding. Ein Test mit Testende in
  der Vergangenheit zählt als abgelaufen, Freigeschaltete nie als zahlend.
  Einzelne Konten lassen sich aus dem Ergebnis entfernen oder über die Suche
  dazunehmen. Die Filterlogik liegt in `src/lib/broadcast/audience.js`.
- **Inhalt:** Betreff und Text oder HTML, Platzhalter `{{firstName}}`,
  `{{lastName}}` und `{{companyName}}`. Im Textmodus entsteht eine einfache
  HTML-Fassung, im HTML-Modus eine Text-Fassung (`src/lib/broadcast/render.js`,
  dieselben Funktionen für Vorschau und Versand). Namen werden in HTML immer
  escapt. Im HTML-Modus sind Platzhalter nur im Text erlaubt, nicht in Tags,
  Attributen, Kommentaren, `<style>`, `<script>`, `<title>` und ähnlichen
  Elementen und nicht nach `<svg>`, `<math>` oder `<![CDATA[`. Diese Prüfung
  (`hasPlaceholderInTag`) folgt dem HTML-Tokenizer des Browsers, soweit es
  dafür nötig ist, und lehnt im Zweifel ab; eine Garantie ist sie nicht.
  Deshalb gibt es eine zweite Schicht: eingesetzte Werte werden in HTML
  vollständig kodiert (`encodePlaceholderValue`: alles außer Buchstaben und
  Ziffern, also auch Leerraum, `=`, Anführungszeichen, Backtick und
  Satzzeichen, als numerische Zeichenreferenz; Umlaute bleiben lesbar). Ein
  Name kann damit auch in einem Attribut ohne Anführungszeichen kein
  weiteres Attribut und kein Markup bilden. Im Textmodus entsteht das HTML
  aus der Vorlage, die Werte kommen kodiert dazu und werden nie zu Links.
  Platzhalter dürfen dort nicht Teil einer Adresse sein
  (`https://konta.at/{{firstName}}`, `hasPlaceholderInUrl`), sonst könnte
  ein Name Host oder Pfad des Links ändern; zwischen Adresse und Platzhalter
  gehört ein Leerzeichen. Leerzeichen und Tabs in den Klammern
  (`{{ firstName }}`) sind erlaubt, Zeilenumbrüche nicht (das bleibt Text).
  Bedingte Kommentare für Outlook (`<!--[if mso]>…<![endif]-->`) gehen,
  solange kein Platzhalter darin steht.
- **Vorschau** für einen gewählten Empfänger, HTML in einem vollständig
  abgeschotteten `<iframe sandbox="">` (keine Skripte, kein Same-Origin).
- **Testmail an mich:** geht nur an die eigene Adresse, mit `[Test]` im
  Betreff, ohne Code und ohne Eintrag in `email_logs`. Höchstens 10 in 15
  Minuten.
- **Versand** über die Broadcast-Route von Lettermint (`/v1/send/batch`, 100
  Mails pro Anfrage, eine Mail pro Empfänger). Lettermint hängt dort selbst
  einen Abmeldelink an und überspringt abgemeldete oder gesperrte Adressen.
  Höchstens 5000 Empfänger pro Rundmail.
- **Erneut senden:** ein Entwurf behält seine `broadcastId`, bis du nach dem
  Versand „Neue Rundmail“ wählst (das leert Betreff, Inhalt und einzelne
  Änderungen, mit Rückfrage, solange noch etwas offen ist). Ab dem ersten
  Versand sind Empfänger und Inhalt gesperrt. Ist noch etwas offen
  (fehlgeschlagen, unklar oder noch in Arbeit), wird aus dem Knopf
  „Fehlgeschlagene erneut senden“ (mit frischem Code): es gehen nur Mails
  dieser Rundmail raus, die `FAILED` sind (höchstens 3 Versuche pro
  Empfänger). Die Liste zeigt dann genau die Empfänger dieser Rundmail
  (gelöschte Konten fallen weg), auch wenn sie inzwischen nicht mehr zum
  Filter passen. Neue Empfänger kommen nie dazu, auch nicht, wenn inzwischen
  mehr Konten zum Filter passen; dafür braucht es eine neue Rundmail. Hat
  ein Empfänger inzwischen die Einwilligung zurückgezogen oder keine
  bestätigte E-Mail mehr (bei gesetzter Bedingung, außer er war einzeln
  hinzugefügt), überspringt ihn der Server beim erneuten Versuch, sofern er
  die Mail erneut bekäme, und meldet die Zahl. Verbindlich entscheidet das
  `sendBroadcast` unter der Sperre (`excludeFromClaim`): auch eine Zeile,
  die bei der Prüfung noch offen war und inzwischen `FAILED` ist, wird für
  so ein Konto nicht beansprucht. Wer die Mail schon hat oder bei wem sie noch offen ist, bekommt
  sie nicht noch einmal. Erst wenn nichts mehr offen ist, gibt es keinen
  Senden-Knopf mehr, nur „Neue Rundmail“. Enter in einem Eingabefeld schickt
  nie etwas ab, weder Testmail noch Versand.
- **Gleicher Inhalt, neue Rundmail:** ging in den letzten 24 Stunden eine
  Rundmail mit genau diesem Inhalt (gleicher `contentHash`) unter einer
  anderen `broadcastId` raus (gezählt werden nur Mails `SENT` oder `PENDING`,
  nicht fehlgeschlagene), lehnt der Server den Versand vor dem Code ab.
  Die Seite sagt wann und an wie viele, gesendet wird erst nach „Trotzdem
  noch einmal senden“ (`confirmDuplicate=1`). Das fängt etwa eine verlorene
  Antwort ab, nach der die Mail neu eingetippt wurde. Gilt auch für einen
  erneuten Versuch, bei dem noch keine Zeilen angelegt waren (erste Anfrage
  ohne Antwort).
- **Unklarer Ausgang:** gibt es Rundmail-Mails mit unklarem Ausgang (siehe
  unten), zeigt `/rundmail` oben ihre Gesamtzahl, unabhängig von den 50
  Einträgen unter „Bisherige Rundmails“ (auch im MCP-Tool `broadcasts` als
  `unclearTotal`).

### Sicherheitskonzept

Wie bei der [Verwaltung](#sicherheitskonzept): nur `MANAGE_EMAILS` (sonst
404), 2FA Pflicht, ein frischer TOTP-Code für jeden Versand, eigene
Schreibrolle, eine Verbindung pro Transaktion, nicht über MCP. Dazu:

1. **Empfänger nur als IDs:** das Formular schickt die Liste der User-IDs, die
   erwartete Anzahl, die Filterwerte und welche Konten einzeln hinzugefügt
   wurden. Der Server liest Adressen, Namen, Marketing-Einwilligung und
   Bestätigung selbst aus der Datenbank. Passt die Anzahl nicht (Konto
   gelöscht, unbekannte ID) oder erfüllt ein nicht einzeln hinzugefügtes
   Konto „Nur mit Marketing-Einwilligung“ oder „Nur bestätigte E-Mail“
   inzwischen nicht mehr, geht beim ersten Versand nichts raus und die Seite
   lädt den aktuellen Stand (eine nach verlorener Antwort gesperrte Seite
   wird wieder bearbeitbar, solange es noch keine Zeilen gibt). Beim
   erneuten Versuch wird so ein Konto stattdessen übersprungen, wenn es die
   Mail erneut bekommen würde (siehe „Erneut senden“); wer sie schon hat
   oder bei wem sie offen ist, zählt weiter dort. Die Beschreibung der Auswahl im Protokoll (`metadata.audience`)
   baut der Server aus den Filterwerten des Formulars (auf gültige Werte
   geprüft) und der Zahl der entfernten und hinzugefügten Konten; ob der
   Filter im Browser richtig angewendet wurde, prüft er nur für Einwilligung
   und Bestätigung. Belastbar sind daher die Zahlen, die er selbst aus der
   Datenbank zählt: `withoutMarketing` (ohne Marketing-Einwilligung) und
   `withoutVerified` (ohne bestätigte E-Mail) in `metadata`. „Bisherige
   Rundmails“ und die Rückfrage vor dem Versand zeigen „davon N ohne
   Einwilligung“. Alle Prüfungen laufen vor dem Code: was daran scheitert,
   verbraucht keinen.
2. **Erst protokollieren, dann senden:** pro Empfänger entsteht vorab in einer
   Transaktion eine Zeile in `email_logs` (`type = 'broadcast'`, Status
   `PENDING`, `dedupeKey = broadcast:<broadcastId>:<userId>`, Admin, Betreff,
   Auswahl und `contentHash` in `metadata`). Der `dedupeKey` ist auch der
   Idempotency-Key bei Lettermint. Die App fasst diese Zeilen nie an (sie
   versucht nur Zeilen erneut, die sie mit demselben `dedupeKey` selbst
   verschickt).
3. **Eine ID, ein Inhalt:** `contentHash` ist SHA-256 über Format, Betreff und
   Inhalt. Kommt dieselbe `broadcastId` mit anderem Inhalt, wird abgelehnt.
   Mit gleichem Inhalt ist es ein erneuter Versuch: es entstehen keine neuen
   Zeilen (Empfänger ohne Zeile werden nicht beschickt und als „gehören
   nicht zu dieser Rundmail“ gemeldet), Zeilen `FAILED` mit weniger als 3
   Versuchen werden in
   derselben Transaktion auf `PENDING` gesetzt (beansprucht) und mit
   demselben Idempotency-Key noch einmal geschickt, alles andere wird
   übersprungen. Eine Advisory-Sperre pro `broadcastId` hält zwei
   gleichzeitige Versände auseinander.
4. **Status pro Batch:** nach jeder Anfrage an Lettermint `SENT` mit
   Message-ID oder `FAILED` mit kurzer Meldung. Lettermint nimmt Mails im
   Batch der Reihe nach an: angenommene zählen als versendet, eine
   abgelehnte Mail (etwa ungültige Adresse) wird `FAILED` und der Rest des
   Batches geht gleich noch einmal raus (höchstens 10 Ablehnungen pro Batch).
   Lässt sich nicht sagen, welche Mail abgelehnt wurde (422 ohne Index,
   413), ist der Rest „Batch abgelehnt“ und das zählt als Versuch, damit es
   sich nicht endlos wiederholt. Nach Fehlern, bei denen weitere Anfragen
   sinnlos sind (Token, Rechte, Drosselung, eigene Fehler), wird der Batch
   `FAILED` und der Rest der Rundmail „Nicht versucht“, beides ohne einen
   Versuch zu zählen (ein falscher Token schöpft also keine Empfänger aus).
   Ausnahme: Mails, die schon in einer Anfrage mit offenem Ausgang dabei
   waren, bleiben unklar statt `FAILED` (siehe Punkt 5). Lässt sich der Status nicht speichern,
   stoppt der Versand und eine Logzeile `BROADCAST STATUS NOT RECORDED` nennt
   `broadcastId` und Message-IDs.
5. **Unklarer Ausgang:** bei Zeitüberschreitung, Netzwerkfehler, Serverfehler
   (5xx) oder einer unlesbaren Antwort kann Lettermint die Mails trotzdem
   angenommen haben. Dann geht derselbe Batch mit denselben Keys bis zu
   zweimal erneut raus (Lettermint liefert für schon angenommene Mails das
   ursprüngliche Ergebnis). Meldet Lettermint dabei 409 für einzelne Keys
   (nach einem 5xx bleibt ein Key 24 Stunden gesperrt), sind genau diese
   unklar und der Rest dieses Batches geht raus; weitere Batches gehen dann
   nicht mehr raus („Nicht versucht“), ebenso wenn Lettermint selbst einen
   offenen Ausgang meldet. Bleibt der Ausgang offen, bleiben die
   Zeilen `PENDING` mit „Unklar, ob angenommen: …“ in `error`, zählen als
   „unklar“ (nicht als fehlgeschlagen) und der Rest der Rundmail ist „Nicht
   versucht“. Das gilt auch, wenn nach einem offenen Ausgang eine spätere
   Anfrage desselben Batches abgelehnt wird (etwa 429 oder 422 ohne Index):
   Mails, die in der Anfrage mit offenem Ausgang dabei waren, bleiben unklar
   und werden nie `FAILED`, die Rundmail bricht ab. Unklare Zeilen werden bewusst nie automatisch erneut gesendet:
   bitte in Lettermint prüfen, ob die Mail raus ist. Unter `/mails` gelten
   sie nicht als „Hängt“ (sie warten auf diese Prüfung, nicht auf den
   Versand), Mails der App unverändert.
6. **Protokoll:** `company_audit_logs` gilt pro Unternehmen und passt nicht
   zu einer Rundmail. Das Protokoll sind die `email_logs`-Zeilen (auch unter
   `/mails` mit Typ „Rundmail“ und in der Zeitleiste der Konten) und eine
   Logzeile `[verwaltung]` mit Admin, `broadcastId`, Betreff und Zahlen.
   `metadata` (Admin, Auswahl, Zählungen) hält immer den Stand des ersten
   Versands: die Schreibrolle darf `metadata` bewusst nicht ändern. Schickt
   ein anderer Admin Fehlgeschlagene erneut, steht das nur in der Logzeile
   `[verwaltung]` dieses Versuchs, nicht in den Zeilen.

Grenzen: der Inhalt der Mail wird nicht gespeichert, nur Betreff, Format,
Auswahl und sein Fingerabdruck. Die Drosselung der Testmails liegt wie die
der Codes im Speicher des Prozesses (eine Instanz). Der Versand läuft
innerhalb der Anfrage, bei 5000 Empfängern also eine Weile; ein
Proxy-Zeitlimit davor sollte großzügig sein. Endet der Versand
ohne klare Antwort (5xx oder keine Antwort), bleibt die Seite stehen und sagt, dass der
Versand noch laufen kann; „Bisherige Rundmails“ zeigt den Stand, ein
erneuter Klick ist ein sicherer erneuter Versuch (Zeilen, die noch `PENDING`
sind, bleiben dabei unangetastet; hängende erscheinen unter `/mails` als
„Hängt“). Lehnt dagegen schon der Server die Anfrage ab (4xx, etwa 2FA
abgelaufen, CSRF oder Anfrage zu groß), lief nichts, und der Entwurf bleibt
bearbeitbar.

Die Abfragen für Fortschritt, „Bisherige Rundmails“ und den gleichen Inhalt
suchen in `email_logs` nach `metadata->>'broadcastId'` bzw.
`metadata->>'contentHash'`. Ohne Index ist das ein Scan über die Tabelle,
bei einer großen `email_logs` lohnen sich (in der Datenbank der App, das
Dashboard legt keine Indizes an):

```sql
CREATE INDEX CONCURRENTLY email_logs_broadcast_id
  ON email_logs ((metadata->>'broadcastId')) WHERE type = 'broadcast';
CREATE INDEX CONCURRENTLY email_logs_broadcast_hash
  ON email_logs ((metadata->>'contentHash')) WHERE type = 'broadcast';
```

### Einrichtung

`LETTERMINT_API_TOKEN` (Projekt-Token), `BROADCAST_FROM` (z. B.
`Konta <hallo@konta.at>`, Domain in Lettermint verifiziert) und optional
`LETTERMINT_BROADCAST_ROUTE` (Slug der Broadcast-Route, Standard `broadcast`)
und `BROADCAST_REPLY_TO`. Dazu `DATABASE_WRITE_URL`, `MANAGE_EMAILS` und
`TWO_FACTOR_SECRET_KEY` wie für die Verwaltung und die Rechte auf
`email_logs` oben.

Das Formular geht als `multipart/form-data` an den Server. Mit 5000
Empfängern und viel HTML kann es größer werden als die 512 KB, die
`adapter-node` standardmäßig annimmt. Dann `BODY_SIZE_LIMIT=2M` setzen (gilt
für alle Anfragen).

## Einrichtung

```sh
npm ci
cp .env.example .env   # Werte eintragen
npm run dev
```

### Lese-Rolle in Postgres (empfohlen)

```sql
CREATE ROLE konta_dashboard LOGIN PASSWORD '…';
GRANT CONNECT ON DATABASE buchhaltungssoftware TO konta_dashboard;
GRANT USAGE ON SCHEMA public TO konta_dashboard;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO konta_dashboard;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO konta_dashboard;
```

### OpenPanel

Im OpenPanel-Projekt unter Einstellungen einen **eigenen Client im Modus
„read“** anlegen (der Tracking-Client der App darf nur schreiben) und
`OPENPANEL_CLIENT_ID` und `OPENPANEL_CLIENT_SECRET` setzen. Ein read-Client
gehört zu genau einem Projekt, `OPENPANEL_PROJECT_ID` braucht es daher nur bei
einem root-Client (die ID steht in der Dashboard-URL:
`https://dashboard.openpanel.dev/<org>/<projekt-id>`). Optional
`OPENPANEL_DASHBOARD_URL` für Direktlinks zu Profilen.

Die Landingpage trackt in ein **eigenes OpenPanel-Projekt**. Für die Seite
`/landingpage` dort ebenfalls einen read-Client anlegen und
`OPENPANEL_WEBSITE_CLIENT_ID` und `OPENPANEL_WEBSITE_CLIENT_SECRET` setzen
(optional `OPENPANEL_WEBSITE_DASHBOARD_URL` für den Link ins OpenPanel-Dashboard). Ohne
diese Variablen zeigt die Seite nur einen Hinweis.

### Lokale Demo-Daten

Gegen eine **lokale** Datenbank mit dem Schema der App
(`npx prisma migrate deploy` im konta_app-Repo):

```sh
npm run db:seed-demo
```

Legt rund 190 erfundene Konten mit Belegen, Rechnungen, Logins und
Änderungsprotokoll an. Login danach `admin@konta.at` / `konta-demo`
(`ADMIN_EMAILS="admin@konta.at"`). Das Skript bricht ab, wenn
`DATABASE_URL` nicht auf localhost zeigt.

## MCP für Claude

Unter `/mcp` läuft ein MCP-Server (Streamable HTTP, zustandslos). Darüber
sieht Claude dieselben Daten wie du im Dashboard und kann Auswertungen
machen. Alles nur lesend.

| Tool                | Inhalt                                                                    |
| ------------------- | ------------------------------------------------------------------------- |
| `overview`          | Kennzahlen, Registrierungen, DAU/WAU/MAU, Funnel, neueste Registrierungen |
| `list_users`        | Nutzerliste mit Suche, Filter und Sortierung wie unter `/nutzer`          |
| `get_user`          | Alles zu einem Konto, optional mit OpenPanel-Ereignissen                  |
| `growth`            | wie `/wachstum`                                                           |
| `billing`           | wie `/abos`                                                               |
| `usage`             | wie `/nutzung`                                                            |
| `emails`            | wie `/mails`                                                              |
| `broadcasts`        | bisherige Rundmails aus `/rundmail` (nur lesend, Versand nie über MCP)    |
| `activity`          | wie `/aktivitaet`                                                         |
| `app_analytics`     | wie `/analytics`, dazu Tagesreihen für frei wählbare Ereignisse           |
| `website_analytics` | wie `/landingpage`                                                        |
| `describe_schema`   | Tabellen, Spalten und Enums der Datenbank                                 |
| `run_sql`           | freie Abfrage, nur `SELECT`/`WITH`, höchstens 1000 Zeilen                 |

**Einrichten:** `MCP_API_KEY` setzen (mindestens 32 Zeichen,
`openssl rand -hex 32`). Ohne Key antwortet `/mcp` mit 404.

**Claude Code:**

```sh
claude mcp add --transport http konta https://<host>/mcp \
  --header "Authorization: Bearer <MCP_API_KEY>"
```

**Claude Desktop und claude.ai:** unter Einstellungen > Connectors einen
Custom Connector mit der URL `https://<host>/mcp?key=<MCP_API_KEY>`
anlegen. Custom Connectors können keine eigenen Header schicken, deshalb
steht der Key hier in der URL. Behandle die URL also wie ein Passwort.

**Erreichbarkeit:** Connectors in Claude Desktop und claude.ai rufen den
Server aus der Cloud von Anthropic auf, nicht von deinem Rechner. Dafür
muss `/mcp` öffentlich erreichbar sein. Am besten gibst du im Proxy nur
diesen Pfad frei und lässt den Rest hinter VPN oder IP-Allowlist. Claude
Code läuft lokal und kommt auch über das VPN an den Server.

**Sicherheit bei `run_sql`:** jede Abfrage läuft in einer eigenen
Transaktion mit `READ ONLY` und 15 Sekunden Zeitlimit, die immer per
ROLLBACK endet. Es geht nur eine Anweisung pro Aufruf. Die Tabellen
`user_tokens` und `two_factor_backup_codes` und die Spalten
`passwordHash`, `twoFactorSecret`, `tokenHash` und `codeHash` sind gesperrt.
Das schützt vor Versehen, ist aber keine harte Grenze: die Lese-Rolle
selbst darf `passwordHash` lesen, weil die Anmeldung am Dashboard das
braucht. Den API-Key deshalb so sorgfältig behandeln wie ein Admin-Passwort.

Falsche Keys werden pro IP gezählt, nach 20 Fehlversuchen in 15 Minuten
antwortet `/mcp` mit 429.

## Betrieb

```sh
npm run build
node build
```

Oder per `Dockerfile` (Port 3000). Der Build braucht keine Secrets; fehlen
Pflichtwerte beim Start, beendet sich der Server mit einer Liste der
fehlenden Variablen.

Hinter einem TLS-Proxy betreiben. SvelteKit 3 leitet den Origin aus dem
`Host`-Header und `https` ab; bei abweichendem Setup `PROTOCOL_HEADER` /
`HOST_HEADER` setzen. Das Dashboard enthält personenbezogene Daten: nur
intern erreichbar machen (VPN oder IP-Allowlist zusätzlich zur Anmeldung).

## Entwicklung

```sh
npm run check   # svelte-check (JSDoc-Typen)
npm run lint    # prettier + eslint
npm test        # vitest
```

Schemaänderungen in der App, die hier gelesene Spalten betreffen, müssen in
`src/lib/server/queries/*` nachgezogen werden. Labels für neue Enum-Werte und
Analytics-Ereignisse stehen in `src/lib/labels.js`, Tarifpreise in
`src/lib/plans.js`.
