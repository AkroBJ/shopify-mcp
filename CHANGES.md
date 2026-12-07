# Änderungen gegenüber Upstream (GeLi2001/shopify-mcp v1.0.8, Commit c90faaf)

Version dieses Forks: **2.0.0** (Major, weil sich Verhalten und Parameter einzelner Tools geändert haben, siehe „Breaking Changes“).

Commits in dieser Reihenfolge:

1. `c552fd5` Merge Upstream-PR #14 (lucasjahn)
2. `3adee9b` Issues und PRs eingebaut (#4, #6, #11, #15, #18, #23)
3. `dd2c99c` Sicherheits- und Bug-Audit
4. `0cd8aec` Abgleich mit der Shopify-MCP-Dokumentation
5. `2df4489` Testsuite (Schema-Contract-Tests, Unit-Tests, A/B-Vergleich)
6. Dokumentation, Version 2.0.0, Dockerfile (dieser Commit)

---

## Breaking Changes

| Bereich | Vorher | Jetzt |
|---|---|---|
| Node.js | ≥ 18 | ≥ 20 (Node 18 ist End-of-Life) |
| Standard-API-Version | 2026-01 | 2026-10 (ältere Versionen erzeugen eine Warnung) |
| `refund-create` | buchte nur eine Rückerstattung ohne Geldfluss | zahlt standardmässig über Shopifys vorgeschlagene Transaktionen zurück (`refundMoney: false` = altes Verhalten); Parameter `currency` entfällt (wird automatisch gesetzt) |
| `inventory-set-quantities` | Parameter `ignoreCompareQuantity` | entfernt (in API 2026-04 entfallen); stattdessen optional `changeFromQuantity` pro Position |
| `MYSHOPIFY_DOMAIN` | beliebiger Host | nur `*.myshopify.com` (Override: `SHOPIFY_ALLOW_CUSTOM_DOMAIN=true`) |
| `fields`-Modus | Antwortschlüssel = rohe GraphQL-Namen (`displayFinancialStatus`, `totalPriceSet`, `defaultEmailAddress` …) | Schlüssel = angefragte Feldnamen (`financialStatus`, `totalPrice`, `email` …) |
| `countOnly` | `{ count }`, bei 10 000 gekappt | `{ count, precision }`, exakt |
| `get-products` (`fields`) | `priceRange` mit `minPrice`/`maxPrice` aus `priceRangeV2` | unverändert `minPrice`/`maxPrice` |
| Abhängigkeit `graphql-request` | verwendet | ersetzt durch eigenen Client |

---

## 1. Upstream-Issues und Pull Requests

### Übernommen

| Quelle | Inhalt | Umsetzung |
|---|---|---|
| PR #14 (lucasjahn) | `fields`-Auswahl für alle GET-Tools, `countOnly`, Seitengrösse bis 250, `manage-tags-bulk`, bessere Tool-Beschreibungen, Inventar-Grund als Enum | vollständig gemergt (7 Commits), danach Fehler darin behoben (siehe Audit: falsche Antwortschlüssel in 22 Fällen) |
| Issue #15 | Pagination für Bestellungen | Bug behoben: `before` wurde mit `first` kombiniert, was Shopify ablehnt; jetzt `last`/`before`. Pagination (`after` + `pageInfo`) zusätzlich für Kollektionen, Standorte, Märkte, Preislisten, Metafeld-Definitionen und Varianten |
| Issue #18 | ShopifyQL-Abfragen | neues Tool `run-shopifyql-query` (Zeilen als Objekte, Parse-Fehler als Fehlermeldung) |
| Issue #4, PR #3, PR #6 | HTTP-Transport (n8n) | optionaler Streamable-HTTP-Transport, aber sicher: nur auf Wunsch, standardmässig nur localhost, Bearer-Token Pflicht ausserhalb localhost, Origin-Prüfung, Grössenlimit, `/healthz`. Die PRs selbst wurden nicht gemergt (offenes CORS `*`, kein Login, stdio entfernt) |
| PR #6, PR #23 | Bestellung per Name/Nummer | `get-order-by-id` löst jetzt jeden Bestellnamen auf, auch mit eigenem Präfix (z. B. `AK-1001`) |
| PR #23 | Rabatte lesen | neues Tool `get-discounts` (Code- und automatische Rabatte) |
| PR #11 | stdout darf nur JSON-RPC enthalten | `console.log/info/debug` werden auf stderr umgeleitet |
| PR #1, PR #3 | Docker | neues `Dockerfile` für den HTTP-Modus (ohne Smithery/nginx/supervisord) |
| Issue #19 | Mehrere Shops | dokumentiert: pro Shop eine Server-Instanz mit eigenem Namen |
| Issue #21 | neue Version veröffentlichen | Version 2.0.0 |

### Bewusst nicht übernommen

| Quelle | Grund |
|---|---|
| PR #7 „complete redesign“, PR #11 als Ganzes | Komplett-Umbauten auf anderen Frameworks, nicht mit dem aktuellen Stand vereinbar; einzelne Ideen übernommen |
| PR #23 (ElevenLabs/Twilio-Sprachbot) | fachfremd (Telefonie), nur die Rabatt- und Bestellnummer-Idee übernommen |
| PR #24 „crumbs-attribution“ | sendet Daten an einen externen Ledger-Dienst und bewirbt x402-Zahlungen, kein Shopify-Bezug |
| PR #20, PR #22 | Werbung für Dritt-Proxys bzw. Fremdprodukte in der README |
| Issue #17 (x402-Bezahlung pro Aufruf) | nicht gewünscht für einen eigenen Shop-Server |
| Issue #16 | Spam-Hinweis, kein Inhalt |

---

## 2. Sicherheits- und Bug-Audit

### Ergebnis der Backdoor-Prüfung

Keine Backdoor gefunden. Geprüft wurden der gesamte Quellcode (Netzwerkaufrufe, `eval`, Kindprozesse, Dateizugriffe, Umgebungsvariablen), die Git-Historie (keine eingecheckten Tokens/Schlüssel), `package-lock.json` (alle Pakete aus registry.npmjs.org, Install-Skripte nur in Dev-Abhängigkeiten) und alle offenen PRs. Der Server kommuniziert ausschliesslich mit dem konfigurierten Shop.

### Sicherheit

- **Abhängigkeiten**: `@modelcontextprotocol/sdk` 1.17 → 1.32, `zod` 3 → 4 (beide mit Advisories „high“), `dotenv` 17, `graphql` 16.15. Codegen-Toolchain mit vielen verwundbaren Unterabhängigkeiten entfernt (ersetzt durch eigene Schema-Tests). `npm audit`: vorher 10 Schwachstellen (3 kritisch), jetzt 0.
- **Eigener GraphQL-Client** statt `graphql-request`: Timeout 30 s, Fehlermeldungen enthalten nie den Access-Token (vorher wurde bei Fehlern die ganze Anfrage in die Meldung kopiert).
- **Domain-Prüfung**: Token wird nur an `*.myshopify.com` gesendet.
- **Token nicht mehr in `process.env` kopiert** (wäre an Kindprozesse vererbt worden).
- **Warnung**, wenn Secrets als Kommandozeilen-Argument übergeben werden (in der Prozessliste sichtbar).
- **Read-only-Modus** (`SHOPIFY_READ_ONLY`) und **Allow-/Deny-Listen** für Tools.
- **MCP-Tool-Annotationen** (`readOnlyHint`, `destructiveHint`): Claude fragt vor löschenden, Geld bewegenden oder Kunden benachrichtigenden Tools nach.
- **Token-Erneuerung**: Timeout, gemeinsame laufende Erneuerung, Retry-Timer blockiert den Prozess nicht mehr, Mindestabstand gegen Endlosschleifen, fehlendes `expires_in` abgefangen, sofortige Erneuerung bei HTTP 401.
- Ungenutzte Testskripte `diagnostic.cjs` und `direct_test.cjs` entfernt (verwendeten ein falsches Protokoll).

### Behobene Bugs

1. **Tool-Beschreibungen kamen nie beim Client an** (`server.tool` ohne Beschreibung): 0 von 44 Tools hatten eine Beschreibung. Jetzt alle 59, inkl. Annotationen.
2. **`refund-create` erstattete kein Geld**: Es wurden nie Transaktionen mitgeschickt. Jetzt über `suggestedRefund`, mit `dryRun` und Idempotenz-Schlüssel.
3. **`inventory-set-quantities` funktionierte ab API 2026-04 nicht mehr** (`ignoreCompareQuantity` entfernt, `@idempotent` Pflicht). Behoben.
4. **Pagination rückwärts** (`before`) war ungültig (siehe Issue #15).
5. **`fields`-Modus lieferte falsche Schlüssel** (22 Fälle aus PR #14), jetzt GraphQL-Aliase.
6. **`countOnly` bei 10 000 gekappt**, jetzt exakt mit `precision`.
7. **Positionen wurden stillschweigend abgeschnitten** (Bestellungen 5–20 Positionen, Produkte 5–20 Varianten): höhere Limits (Bestellung einzeln 250) und Flags `lineItemsTruncated` / `variantsTruncated`.
8. **Veraltete API-Felder ersetzt**: Varianten-`barcode` → `barcodes`, `Customer.emailMarketingConsent` → `defaultEmailAddress.*`, `OrderTransaction.authorizationCode` → `paymentId`, `CustomerInput.addresses` → `customerAddressCreate`, `Publication.name` → `catalog.title`.
9. **Fehler wurden als Exception geworfen** statt als `isError`-Ergebnis; jetzt einheitlich mit Shopify-Meldung.
10. **Serverversion** war fest „1.0.0“, jetzt aus `package.json`.
11. **Titelsuche mit mehreren Wörtern** (`searchTitle: "Blue Shirt"`) erzeugte einen kaputten Suchausdruck; jetzt pro Wort.
12. **Kunden-Tools** akzeptieren jetzt numerische ID und GID.
13. **Kosten-Limit**: verständliche Meldung bei `MAX_COST_EXCEEDED` (Limit senken oder `fields` nutzen).
14. **Throttling/5xx/Netzwerkfehler**: automatische Wiederholung mit Backoff, nutzt Shopifys Kosteninformationen.
15. 6 Tools mit zu knappen Beschreibungen ergänzt (löschen, Kunde anlegen/ändern/löschen, Bestellung ändern).

### Neue Buchhaltungsfelder (für bexio)

Bestellungen enthalten jetzt `taxesIncluded`, `currencyCode`, `totalDiscounts`, `processedAt`; Positionen enthalten `sku`, `unitPrice`, `discountedTotal` und `taxLines` (Satz und Betrag).

---

## 3. Abgleich mit der Shopify-MCP-Dokumentation

Die Seite https://shopify.dev/docs/api/shopify-mcp ist ein Platzhalter (Shopify MCP ist noch nicht öffentlich). Beschrieben sind: Zugriff auf alle Admin-GraphQL-Queries und -Mutations, Shop-Einrichtung, Theme-Anpassung, Produktverwaltung. Daraus nachgerüstet:

| Neues Tool | Zweck |
|---|---|
| `run-graphql-query` | beliebige lesende Admin-API-Abfrage (Mutations werden abgelehnt) |
| `run-graphql-mutation` | beliebige Mutation (als „destruktiv“ markiert, abschaltbar) |
| `introspect-admin-schema` | Typen, Queries, Mutations des Shop-Schemas suchen und anzeigen |
| `search-product-variants` | shopweite Suche nach SKU/Barcode mit Preis, Einstandspreis und Bestand pro Standort (für den bexio-Abgleich) |
| `inventory-adjust-quantities` | Bestand um ±n ändern, mit Idempotenz-Schlüssel |
| `manage-collection` | Kollektion anlegen/ändern/löschen, Produkte hinzufügen/entfernen (neues Sources-Modell 2026-10) |
| `add-product-media` | Bilder/Videos per URL zu einem Produkt |
| `get-publications`, `publish-resource` | Verkaufskanäle auflisten, Produkte/Kollektionen veröffentlichen |
| `get-themes`, `get-theme-files`, `upsert-theme-files` | Themes auflisten, Dateien lesen und schreiben (Live-Theme geschützt) |

Nicht umsetzbar: Shop-Registrierung und -Erstellung (über die Admin API nicht verfügbar).

Bewusst beibehalten: `Collection.ruleSet` in `get-collections` / `get-collection-by-id` ist in 2026-10 als veraltet markiert, funktioniert aber noch; das neue `sources`-Modell ist über `run-graphql-query` abfragbar.

---

## 4. Tests

- Testframework Jest (ohne Tests) → Vitest; **354 Tests**, offline, ca. 3 s.
- **Schema-Contract-Tests**: jedes Tool mit vollständiger und minimaler Eingabe, jede `fields`-Option und `countOnly` wird gegen das echte Admin-API-Schema 2026-10 validiert und mit generierten Daten ausgeführt (unbekannte Felder, falsche Typen und veraltete Felder schlagen fehl). Vorher prüfte die CI nur statische Queries; dynamische Queries (alle `fields`-Tools) wurden übersprungen.
- **Unit-Tests**: Client (Retry, Throttling, 401, Kosten-Limit, kein Token in Fehlern), Konfiguration, Pagination, Projektion, Formatierung, Registry/Annotationen, Read-only-Filter, MCP-Server über In-Memory-Transport, HTTP-Transport (Token, Origin, Limits).
- **Verhaltenstests**: Rückerstattung, Inventar, Bestellnamen, Variantensuche, Generic-GraphQL-Schutz, Kundenadressen, Kollektionen, Theme-Schutz, ShopifyQL.
- **A/B-Vergleich** mit Upstream (`scripts/ab-compare.mjs`, Bericht `docs/AB-TEST-REPORT.md`): Upstream 0/44 Tool-Beschreibungen, 2 Schema-Fehler und 7 veraltete Felder unter 2026-10; dieser Fork 59/59, 0 Schema-Fehler, 2 bewusst beibehaltene veraltete Felder. Zusätzlich gegen den Release Candidate 2027-01 geprüft: 0 Fehler.
- CI (`.github/workflows/ci.yml`): Typecheck, Tests, Build und `npm audit` auf Node 20, 22, 24.

---

## 5. Dateien

Neu: `src/server.ts`, `src/lib/config.ts`, `src/lib/shopifyClient.ts`, `src/lib/pagination.ts`, `src/lib/httpTransport.ts`, `src/lib/stdioSafeConsole.ts`, `src/lib/projection.ts` (aus PR #14), 11 neue Tool-Dateien (15 neue Tools), `test/` (6 Testdateien, Schema-Fixture), `scripts/` (Schema-Update, Contract-Harness, A/B-Vergleich), `docs/AB-TEST-REPORT.md`, `Dockerfile`, `CHANGES.md`, `.github/workflows/ci.yml`.

Entfernt: `diagnostic.cjs`, `direct_test.cjs`, `.graphqlrc.ts`, `.github/workflows/graphql-validate.yml`.

Geändert: `src/index.ts` (neu aufgebaut), alle bestehenden Tools (Client-Import, Pagination, Beschreibungen, Fixes), `package.json` (Version, Skripte, Abhängigkeiten, Repository), `README.md` (neu geschrieben), `tsconfig.json`, `.gitignore`.

## 6. Live-Test im Testshop (MCPTest, qifgxg-km, 7.12.2026)

Alle 59 Tools gegen den echten Testshop ausgeführt (API 2026-10), Testdaten mit „MCPTEST“ markiert. `customer-merge` nach Ergänzung von `write_customer_merge` erfolgreich getestet (Duplikat zusammengeführt, Bestellungen erhalten). Nur `get-discounts` ist bloss ohne Daten geprüft (App ohne `write_discounts`).

Nach Installation von v2.0.1 live nachgeprüft: numerische Produkt-ID, Einwilligung an- und abmelden (Hinweis: Abmelden einer nie angemeldeten Kundin lässt Shopify bei `NOT_SUBSCRIBED`), Metafeld-Schlüssel, einheitliches `fields`-Format, Adress-IDs, `productsCount` als Zahl, Kanalnamen.

Live-A/B gegen Upstream-Verhalten (dieselben Aufrufe direkt an Shopify):

| Fall | Upstream | Fork |
|---|---|---|
| Rückerstattung 1 Artikel | Artikel als erstattet gebucht, **0.00 CHF** ausbezahlt, keine Transaktion | 56.16 CHF via ursprüngliche Zahlung zurückgezahlt |
| Rückwärts blättern (`before`) | Fehler „using first with before is not supported“ | korrekte Seite |
| Bestand setzen | Fehler: `ignoreCompareQuantity` existiert nicht | funktioniert, Compare-and-set greift |
| Zählen | „mindestens“ (gekappt) | exakt |

Tool-Ausgaben gegen unabhängige Roh-Abfragen geprüft (Bestände nach Bestellung, Teilversand, Rückerstattung und Storno; Kollektionen; Kanäle): übereinstimmend.

Dabei gefundene und behobene Fehler (Regressionstests in `test/live-regressions.test.ts`):

1. `get-product-by-id` lehnte numerische IDs ab, obwohl dokumentiert.
2. `update-customer` mit E-Mail-Marketing-Einwilligung schlug fehl (Upstream-Bug): Shopify verlangt dafür `customerEmailMarketingConsentUpdate`; `NOT_SUBSCRIBED` ist als Eingabe nicht erlaubt.
3. Kundenadressen in `get-customers` / `get-customer-by-id` ohne ID (für `manage-customer-address` nötig).
4. `update-customer` / `delete-customer` akzeptierten keine GID (andere Kunden-Tools schon).
5. `create-customer` meldete `defaultAddress: null`, obwohl gesetzt.
6. `get-metafields` lieferte mit `keys`-Filter `key: "custom.specs"` statt `"specs"`.
7. `fields`-Modus bei Bestellungen lieferte Rohformat (`{shopMoney}`, `originalUnitPriceSet`, `defaultEmailAddress`), jetzt gleich wie ohne `fields`.
8. `productsCount` als Objekt `{count}` statt Zahl.
9. `get-publications` zeigte „Channel Catalog … for Online Store“ statt „Online Store“.
10. `quantityAfterChange` war immer `null` und wurde entfernt.
11. Beschreibung der Metafeld-Parameter präzisiert (`type` ist auch für bestehende Metafelder nötig).
12. README: fehlende Berechtigung `write_customer_merge` ergänzt; Hinweis zu Idempotenz-Schlüsseln (Shopify hat einen wiederholten Schlüssel neu ausgeführt; der Compare-and-set-Schutz hat Doppelbuchungen trotzdem verhindert).

Hinweis Testshop: Im Testshop ist keine MWST eingerichtet (`taxLines` leer, Steuer 0). Für realistische bexio-Tests die Schweizer MWST im Testshop aktivieren.

## Offene Punkte

- Die Tests laufen gegen ein Schema-Mock, nicht gegen einen echten Shop. Vor dem produktiven Einsatz einmal mit einem Entwicklungsshop oder im Read-only-Modus testen.
- Die automatische Verbuchung von Verkäufen in bexio ist nicht Teil dieses Servers (er liefert die Daten dafür).
