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

Steg 5 innehåller ett Postgres-schema och en Drizzle-migrering med TED:s procedur-ID som primär affärsidentitet. Saknade procedur-ID:n använder publikationsnumret som explicit reservidentitet. Publikationer sparas som immutabla snapshots; `tenders` innehåller identitet och initialt publiceringsläge, men implementerar ännu inte steg 6:s atomiska jämförelse och uppdatering av nyare publiceringar.

Konfigurera `DATABASE_URL` i `.env` eller som miljövariabel. Kör migreringen med `npm run db:migrate`. Kör databastesterna mot en separat databas vars URL innehåller `_test`:

```sh
DATABASE_URL='postgresql://USER:PASSWORD@localhost:5432/upphandlingsbevakning_test' npm run test:db
```

Databastesterna kräver separat testdatabas och rensar endast sina egna testidentiteter och publikationsnummer.
