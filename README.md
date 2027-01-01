# Upphandlingsbevakning

## Kom igång

Använd Node.js 22.18+, 24 eller 26+ och installera beroendena med `npm install`.

```sh
npm run fetch
npm run fetch -- --days 7
npm run fetch -- --resume
npm run backfill:history
npm run status
npm run matches
npm test
npm run typecheck
```

Kommandot använder 30 dagar som standard. `--days` måste vara ett positivt heltal och kan anges en gång. Intervallet omfattar dagens kalenderdatum och föregående dagar i tidszonen Europe/Stockholm, med båda datumen inkluderade. Datumintervallet bestäms en gång vid start.

Med `--resume` sparas slutdatumet för den senaste färdigbehandlade körningen i databasen. Första körningen använder 30 dagar eller angivet `--days`. Senare körningar börjar dagen före det sparade datumet och hämtar även missade dagar. `--resume --days N` kan utöka intervallet bakåt men aldrig korta bort missade dagar. En körning utan `--resume` använder sitt vanliga intervall och ändrar inte den sparade återhämtningspunkten.

Kopiera `.env.example` till `.env` och ange en egen Postgres-URL i `DATABASE_URL`. Kör `npm run db:migrate` innan första körningen och efter nya migreringar. Kommandona läser `.env` automatiskt; en redan satt miljövariabel har företräde. Dela eller committa inte `.env`.

Kommandot hämtar annonser i intervallet från TED, filtrerar matchande svenska annonser, sparar dem och skriver ut nya upphandlingar samt upptäckta friständringar. Annonser med okänt land eller CPV sparas också om övriga kända filtervärden inte utesluter dem, och räknas som ofullständiga.

Resultaten från steg 2 finns i [verifieringen av TED Search API v3](docs/ted-api-v3.md).

Steg 3 innehåller en gemensam `Tender`-typ, validering och mappning av TED-data samt filtrering av nya träffar. Om land eller CPV saknas blir filterresultatet `unknown` i stället för att annonsen tyst väljs bort. Datum och tider för anbudsfrister bevaras separat eftersom Search API inte har verifierats koppla arrayerna till respektive delupphandling.

TED-adaptern hämtar och validerar alla sidor för ett fryst datumintervall. Den söker också efter rättelser för kända och nyfunna procedur-ID:n och verifierbara publikationsreferenser, även om land eller CPV har ändrats. Kedjor följs vidare i intervallet; annonser kopplas aldrig ihop genom gissningar. Varje anrop har en tidsgräns på 30 sekunder; nätverksfel, API-fel, motstridiga data och ofullständig paginering rapporteras utan delresultat. Ett procedur-ID som inte kan användas säkert i TED-sökningen stoppar körningen för granskning.

Vid HTTP 429 försöker TED-sökningen samma sida högst tre gånger till och följer `Retry-After` när den anges. Utan giltig instruktion väntar den 2, 4 respektive 8 sekunder. Begär TED mer än 60 sekunders väntan, eller kvarstår felet efter återförsöken, avbryts körningen med felmeddelande; försök igen senare. Hämtningen måste bli klar innan några annonser sparas.

TED:s formulärtyp, annonstyp samt frister för anbudsansökan hämtas och sparas för nya publikationer. Ansökningsfrister visas separat från anbudsfrister; ändrade ansökningsfrister flaggas tills de kan hanteras som egna friständringshändelser.

`npm run backfill:history` söker utan datumbegränsning efter samtliga TED-publikationer för sparade resultatposter som saknar konkurrensannons. Publikationerna kopplas med verifierat procedur-ID och sparas transaktionellt utan att skapa händelser eller registrera friständringar. Saknade eller osökbara procedur-ID:n och ofullständiga eller motstridiga TED-svar rapporteras; motstridiga data avbryter importen. Kommandot sparar även sökresultatets omfattning, tidpunkt och orsak. Om ingen konkurrensannons hittas kontrolleras resultatens XML för DPS: ett verifierat aktivt DPS utan ansökningsfrist sparas för manuell granskning, och motstridiga eller ofullständiga DPS-uppgifter kräver också granskning. Övriga klassas som ej anbudsbara utifrån TED:s sökresultat; det är inte bevis för att ingen annan anbudsväg finns.

`npm run status` beräknar och visar status per sparad upphandling samt antal per status. Det läser alla sparade publikationer och hämtar TED:s XML för konkurrens- och resultatannonser, utan att skriva till databasen. Därmed kan frister och resultat kopplas till rätt del och ett delresultat stänger inte övriga delar. Annonser med kommande anbuds- eller ansökningsfrist på en öppen del kan vara öppna; en upphandling stängs när alla kända delar har avslutats eller deras frister passerat. Dynamiska inköpssystem stängs inte enbart för att ett resultat har publicerats. `veat` och `pin-only` är inte anbudsbara. Saknade eller motstridiga uppgifter, okända typer, osäker ordning och resultat med okänd omfattning kräver manuell granskning.

En resultatpost utan konkurrensannons kräver manuell granskning tills en fullständig historiksökning har sparats. Om den sparade publikationsmängden eller proceduridentiteten ändras efter sökningen används inte längre dess slutsats. Kör då historikkompletteringen på nytt. Även en giltig sökning beskriver endast vad TED returnerade vid söktillfället.

Aktiva DPS utan ansökningsfrist redovisas som en egen grupp med TED-länkar. Systemets slutdatum visas som ej verifierat: resultatannonsens allmänna slutdatum kan gälla ett enskilt kontrakt. Automatisk stängning utifrån ett passerat DPS-slutdatum stöds därför inte förrän datumet kan identifieras säkert.

Status beräknas på nytt vid varje körning och lagras inte i den äldre `tenders.status`-kolumnen. Tidpunkten fryses vid start; frister med tidszon jämförs med den, och en pågående fristdag utan klockslag kräver granskning. XML hämtas med en sekund mellan anrop och begränsade återförsök vid HTTP 429; ett kvarstående fel avbryter utan statusrapport. Kommandot kan därför ta tid och kräver kontakt med TED. Status beror på sparad historik och kan bli fel om en publikation inte har hittats. Det befintliga `fetch`-kommandots utskrift filtreras inte efter status.

`npm run matches` använder samma statusberäkning och visar endast öppna upphandlingar och verifierat aktiva DPS som även klarar relevansfiltret. Varje träff visar poäng, matchande regler, status, frist och TED-länk. Resultaten sorteras efter fallande poäng och sedan närmaste kommande frist på en del som inte stängts av resultatet; saknad frist sorteras sist. Ett fristdatum utan klockslag sorteras efter dagens slut i angiven tidszon. Därefter visas upp till tio bortfiltrerade öppna upphandlingar eller aktiva DPS med högst poäng. Inga databasskrivningar görs.

I [relevance.config.json](relevance.config.json) kan gräns, CPV-prefix, ord och poäng justeras. Varje regel räknas högst en gång per upphandling, även om flera av dess fraser eller CPV-koder matchar; olika regler summeras. Minst en positiv regel och en totalpoäng efter avdrag på minst `minimumScore` krävs. Sökning görs skiftlägesokänsligt i titel och beskrivning. Beskrivningarna kommer från proceduren och delarna i den senast sparade konkurrensannonsen, eller senast sparade resultatannonsen om konkurrensannons saknas; de lagras inte i databasen. Om beskrivning saknas markeras det och titel och CPV poängsätts ändå.

`matches` sparar validerad TED-XML i `.cache/ted-xml/`, som inte versionshanteras. Om reglerna ändras kan kommandot köras igen utan att hämta cachade publikationer på nytt; nya publikationer hämtas från TED. Filerna återvalideras vid läsning och fel rapporteras. För att hämta om en publikation, radera dess namngivna cachefil och kör kommandot igen; cachen har ingen automatisk förfallotid.

För tidigare sparade TED-publikationer kompletterar `npm run backfill:ted` enbart saknade typ- och ansökningsfristfält från samma publikation. Det uppdaterar även motsvarande aktuella upphandlingsbild, skapar inga friständringshändelser och kan köras igen. Befintliga värden behålls; värden som skiljer sig från TED rapporteras och ger felkod 1. Kommandot redovisar antal per annonstyp och hur många publikationer som saknar både anbuds- och ansökningsfrist. Fel vid TED-hämtning avbryter utan databasskrivning.

Rättelser utan procedur-ID och utan en sökbar koppling till en känd publikation kan fortfarande missas. En dags överlapp garanterar inte heller att en annons som TED tillgängliggör med längre fördröjning fångas; använd en längre `--resume --days N` för kontrollerad återhämtning. Antalet kompletterande API-anrop växer med historiken och TED:s hastighetsgränser kan påverka körningen.

Steg 5 innehåller ett Postgres-schema och Drizzle-migreringar med TED:s procedur-ID som primär affärsidentitet. Saknade procedur-ID:n använder publikationsnumret som explicit reservidentitet. Publikationer sparas som snapshots; kompletteringskommandot ovan får endast lägga till saknade fält.

Steg 6 sparar även `tenders.current_data`, den sammanslagna aktuella Tender-datan. Migreringen fyller kolumnen från den publikation som redan är markerad som aktuell. Äldre publikationer sparas som snapshots men ersätter inte aktuell data; nyare publiceringar uppdateras transaktionellt under radlås och saknade fält behåller kända värden. Samma dags publiceringar ordnas numeriskt efter publikationsnummer och flaggas för manuell granskning eftersom TED inte erbjuder ett verifierat generellt ordningsfält.

Frister jämförs som separata, ordningsoberoende mängder. Vid faktisk ändring sparas föregående mängder och upptäcktstid. Om en ny annons saknar fristfält eller skickar tomma fristarrayer behålls kända frister och resultatet flaggas för manuell granskning. Ändringsorsakerna `cancel` och `cancel-intent` flaggas också; de ändrar inte automatiskt upphandlingens status.

Steg 7 kopplar CLI:t till TED-adaptern och databasen via en separat, testbar körfunktion. Terminalen visar nya upphandlingar och ändrade datum-/tidsmängder. Närmaste fristdatum jämförs mot dagens datum i Stockholm; tider visas separat eftersom TED:s arrayer inte är verifierat kopplade per delupphandling. Saknade procedur-ID:n, ofullständiga fält, samma-dagsordning, manuella granskningsfall och identitetskonflikter sammanfattas. Hämtningen slutförs innan lagring börjar. Lagringarna sker i en gemensam transaktion: vid ett lagringsfel rullas de tillbaka, kommandot ger felkod 1 och ingen framgångsrapport skrivs. Identitetskonflikter skrivs ut i rapporten och ger också felkod 1.

Nya upphandlingar, friständringar och granskningsbehov sparas som separata händelser i `tender_events` samtidigt som annonsdatan. Varje händelse behåller annonsen, den aktuella upphandlingsbilden och resultatet vid tillfället. Unika händelseidentiteter skyddar mot dubbletter vid omkörning och samtidiga körningar. Identitetskonflikter sparas för granskning utan att osäkra upphandlingar slås ihop.

Händelser skapas från och med att den nya migreringen används; tidigare sparade träffar fylls inte på automatiskt. Terminalutskriften är fortfarande tillfällig: händelserna skrivs inte ut igen vid omkörning och ingen mejlleverans eller kvittering finns ännu. Det framtida första utskicket behöver därför hantera befintliga upphandlingar separat.

I återhämtningsläget uppdateras bevakningspunkten i samma transaktion som lagringen. Fel eller identitetskonflikter flyttar inte fram den; samtidiga körningar som utgår från en föråldrad bevakningspunkt avvisas. Den beständiga bevakningspunkten garanterar däremot inte att terminalutskriften eller ett framtida mejl har levererats.

## Testning

Kör databastesterna mot en separat databas vars namn slutar på `_test`, aldrig mot databasen för ordinarie körningar. Skapa databasen först och kör migreringarna även där:

```sh
DATABASE_URL='postgresql://USER:PASSWORD@localhost:5432/upphandlingsbevakning_test' npm run db:migrate
DATABASE_URL='postgresql://USER:PASSWORD@localhost:5432/upphandlingsbevakning_test' npm run test:db
```

Databastesterna kräver separat testdatabas och rensar endast sina egna testidentiteter och publikationsnummer.

CI kör enhetstester, typkontroll och databastester mot en tillfällig Postgres-service utan produktionshemligheter. Den provar migrering från tomt och äldre schema, återhämtningspunkter och beständiga händelser. Uppgraderingstestet kräver en egen tom databas vars namn slutar på `_test`:

```sh
DATABASE_URL='postgresql://USER:PASSWORD@localhost:5432/upphandlingsbevakning_migration_test' npm run test:db:migrations
```

Använd aldrig databasen i `.env` för något av databastesterna.

Även testet av återhämtningspunkter kräver en egen, tom och migrerad testdatabas:

```sh
DATABASE_URL='postgresql://USER:PASSWORD@localhost:5432/upphandlingsbevakning_monitor_test' npm run db:migrate
DATABASE_URL='postgresql://USER:PASSWORD@localhost:5432/upphandlingsbevakning_monitor_test' npm run test:db:monitor
```

Testet av beständiga händelser kräver ytterligare en egen, tom och migrerad testdatabas:

```sh
DATABASE_URL='postgresql://USER:PASSWORD@localhost:5432/upphandlingsbevakning_events_test' npm run db:migrate
DATABASE_URL='postgresql://USER:PASSWORD@localhost:5432/upphandlingsbevakning_events_test' npm run test:db:events
```

En avgränsad liveverifiering den 31 december 2026 mot en isolerad testdatabas gav 16 nya upphandlingar för 25–31 december. En omkörning av samma intervall gav 0 nya upphandlingar och 0 friständringar. Samma verifiering kontrollerade separat en större TED-sökning med 740 annonser över tre resultatsidor och en tom slutsida. Friständringar och felhantering kontrolleras även med tester; livekörningen innehöll inga friständringar.

## Framtida schemaläggning

Körningen är manuell; ingen schemaläggare ingår. Körlogiken i `src/run-monitor.ts` är separat från CLI:t och kan anropas av en framtida schemaläggare med lämpliga beroenden.
