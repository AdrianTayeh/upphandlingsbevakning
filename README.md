# Upphandlingsbevakning

## Kom igång

Använd Node.js 22.18+, 24 eller 26+ och installera beroendena med `npm install`.

```sh
npm run fetch
npm run fetch -- --days 7
npm test
npm run typecheck
```

Kommandot använder 30 dagar som standard. `--days` måste vara ett positivt heltal och kan anges en gång. Intervallet omfattar dagens kalenderdatum och föregående dagar i tidszonen Europe/Stockholm, med båda datumen inkluderade. Datumintervallet bestäms en gång vid start.

Kopiera `.env.example` till `.env` och ange en egen Postgres-URL i `DATABASE_URL`. Kör `npm run db:migrate` innan första körningen och efter nya migreringar. Kommandona läser `.env` automatiskt; en redan satt miljövariabel har företräde. Dela eller committa inte `.env`.

Kommandot hämtar annonser i intervallet från TED, filtrerar matchande svenska annonser, sparar dem och skriver ut nya upphandlingar samt upptäckta friständringar. Annonser med okänt land eller CPV sparas också om övriga kända filtervärden inte utesluter dem, och räknas som ofullständiga.

Resultaten från steg 2 finns i [verifieringen av TED Search API v3](docs/ted-api-v3.md).

Steg 3 innehåller en gemensam `Tender`-typ, validering och mappning av TED-data samt filtrering av nya träffar. Om land eller CPV saknas blir filterresultatet `unknown` i stället för att annonsen tyst väljs bort. Datum och tider för anbudsfrister bevaras separat eftersom Search API inte har verifierats koppla arrayerna till respektive delupphandling.

Steg 4 innehåller en TED-adapter som hämtar och validerar alla sidor för ett fryst datumintervall. Varje anrop har en tidsgräns på 30 sekunder; nätverksfel, API-fel och ofullständig paginering rapporteras som fel utan delresultat. Kompletterande sökning efter rättelser för redan kända procedurer är inte implementerad: rättelser som inte längre matchar land och CPV kan därför missas.

Steg 5 innehåller ett Postgres-schema och Drizzle-migreringar med TED:s procedur-ID som primär affärsidentitet. Saknade procedur-ID:n använder publikationsnumret som explicit reservidentitet. Publikationer sparas som immutabla snapshots.

Steg 6 sparar även `tenders.current_data`, den sammanslagna aktuella Tender-datan. Migreringen fyller kolumnen från den publikation som redan är markerad som aktuell. Äldre publikationer sparas som snapshots men ersätter inte aktuell data; nyare publiceringar uppdateras transaktionellt under radlås och saknade fält behåller kända värden. Samma dags publiceringar ordnas numeriskt efter publikationsnummer och flaggas för manuell granskning eftersom TED inte erbjuder ett verifierat generellt ordningsfält.

Frister jämförs som separata, ordningsoberoende mängder. Vid faktisk ändring sparas föregående mängder och upptäcktstid. Om en ny annons saknar fristfält eller skickar tomma fristarrayer behålls kända frister och resultatet flaggas för manuell granskning. Ändringsorsakerna `cancel` och `cancel-intent` flaggas också; de ändrar inte automatiskt upphandlingens status.

Steg 7 kopplar CLI:t till TED-adaptern och databasen via en separat, testbar körfunktion. Terminalen visar nya upphandlingar och ändrade datum-/tidsmängder. Närmaste fristdatum jämförs mot dagens datum i Stockholm; tider visas separat eftersom TED:s arrayer inte är verifierat kopplade per delupphandling. Saknade procedur-ID:n, ofullständiga fält, samma-dagsordning, manuella granskningsfall och identitetskonflikter sammanfattas. Hämtningen slutförs innan lagring börjar. Lagringarna sker i en gemensam transaktion: vid ett lagringsfel rullas de tillbaka, kommandot ger felkod 1 och ingen framgångsrapport skrivs. Identitetskonflikter skrivs ut i rapporten och ger också felkod 1.

Utskriften är inte en beständig meddelandekö. Om processen avbryts eller utskriften misslyckas efter att transaktionen har genomförts kan informationen i körningens rapport gå förlorad; en omkörning skriver inte ut samma nya träffar på nytt.

## Testning

Kör databastesterna mot en separat databas vars namn slutar på `_test`, aldrig mot databasen för ordinarie körningar. Skapa databasen först och kör migreringarna även där:

```sh
DATABASE_URL='postgresql://USER:PASSWORD@localhost:5432/upphandlingsbevakning_test' npm run db:migrate
DATABASE_URL='postgresql://USER:PASSWORD@localhost:5432/upphandlingsbevakning_test' npm run test:db
```

Databastesterna kräver separat testdatabas och rensar endast sina egna testidentiteter och publikationsnummer.

En avgränsad liveverifiering den 31 december 2026 mot en isolerad testdatabas gav 16 nya upphandlingar för 25–31 december. En omkörning av samma intervall gav 0 nya upphandlingar och 0 friständringar. Samma verifiering kontrollerade separat en större TED-sökning med 740 annonser över tre resultatsidor och en tom slutsida. Friständringar och felhantering kontrolleras även med tester; livekörningen innehöll inga friständringar.

## Framtida schemaläggning

Körningen är manuell; ingen schemaläggare ingår. Körlogiken i `src/run-monitor.ts` är separat från CLI:t och kan anropas av en framtida schemaläggare med lämpliga beroenden.
