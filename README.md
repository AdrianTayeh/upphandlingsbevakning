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

Kommandot visar ännu endast det valda intervallet och avslutas med felkod 1 eftersom TED-hämtningen inte är implementerad. Ingen nätverksanslutning eller databas används.

Resultaten från steg 2 finns i [verifieringen av TED Search API v3](docs/ted-api-v3.md).

Steg 3 innehåller en gemensam `Tender`-typ, validering och mappning av TED-data samt filtrering av nya träffar. Om land eller CPV saknas blir filterresultatet `unknown` i stället för att annonsen tyst väljs bort. Datum och tider för anbudsfrister bevaras separat eftersom Search API inte har verifierats koppla arrayerna till respektive delupphandling.

Steg 4 innehåller en TED-adapter som hämtar och validerar alla sidor för ett fryst datumintervall. Varje anrop har en tidsgräns på 30 sekunder; nätverksfel, API-fel och ofullständig paginering rapporteras som fel utan delresultat. Den är ännu inte kopplad till kommandot eller någon databas. Kompletterande sökning efter rättelser för redan kända procedurer är inte implementerad.

Steg 5 innehåller ett Postgres-schema och Drizzle-migreringar med TED:s procedur-ID som primär affärsidentitet. Saknade procedur-ID:n använder publikationsnumret som explicit reservidentitet. Publikationer sparas som immutabla snapshots.

Steg 6 sparar även `tenders.current_data`, den sammanslagna aktuella Tender-datan. Migreringen fyller kolumnen från den publikation som redan är markerad som aktuell. Äldre publikationer sparas som snapshots men ersätter inte aktuell data; nyare publiceringar uppdateras transaktionellt under radlås och saknade fält behåller kända värden. Samma dags publiceringar ordnas numeriskt efter publikationsnummer och flaggas för manuell granskning eftersom TED inte erbjuder ett verifierat generellt ordningsfält.

Frister jämförs som separata, ordningsoberoende mängder. Vid faktisk ändring sparas föregående mängder och upptäcktstid. Om en ny annons saknar fristfält eller skickar tomma fristarrayer behålls kända frister och resultatet flaggas för manuell granskning. Ändringsorsakerna `cancel` och `cancel-intent` flaggas också; de ändrar inte automatiskt upphandlingens status.

Konfigurera `DATABASE_URL` i `.env` eller som miljövariabel. Kör migreringen med `npm run db:migrate`. Kör databastesterna mot en separat databas vars URL innehåller `_test`:

```sh
DATABASE_URL='postgresql://USER:PASSWORD@localhost:5432/upphandlingsbevakning_test' npm run test:db
```

Databastesterna kräver separat testdatabas och rensar endast sina egna testidentiteter och publikationsnummer.
