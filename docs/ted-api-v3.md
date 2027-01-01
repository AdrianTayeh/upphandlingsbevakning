# TED Search API v3: verifiering för steg 2

Kontrollerat mot TED:s dokumentation och publika API den 30–31 december 2026. Exemplen är avgränsade stickprov, inte garantier för alla annonser eller framtida API-svar.

## Sökning och datum

API:t är anonymt och använder `POST https://api.ted.europa.eu/v3/notices/search` med JSON. En verifierad sökning är:

```json
{
  "query": "buyer-country = SWE AND (classification-cpv = 72* OR classification-cpv = 7934*) AND publication-date >= 20261101 AND publication-date <= 20261130",
  "fields": [
    "publication-number",
    "publication-date",
    "procedure-identifier",
    "buyer-country",
    "classification-cpv"
  ],
  "scope": "ALL",
  "paginationMode": "ITERATION",
  "limit": 250
}
```

Använd frysta datum från kommandoraden i formatet `YYYYMMDD`; båda gränserna är inkluderade. I ett prov gav `publication-date = 20261102` och både `>= 20261102` och `<= 20261102` samma 11 annonser. Ett separat prov gav fem annonser för 30 november. `scope: ALL` behövs för att även kunna hitta äldre eller inte längre aktiva annonser.

För hela november 2026 gav en bred svensk sökning 2 133 annonser. Lokal jämförelse med returnerade `classification-cpv` gav 233 annonser med minst en kod som börjar med `72` eller `7934`. Prefixfrågan ovan gav samma 233 publikationsnummer: inga extra eller saknade i detta stickprov. Av dessa matchade 215 `72` och 21 `7934`; en annons kan matcha båda. Koderna i exemplen var åttasiffriga och samma kod kunde förekomma flera gånger. Detta verifierar inte annonser där TED inte returnerar klassificering.

Även `classification-cpv IN (72000000 79340000)` gav 233 träffar i samma period, men endast antalet och de tre första träffarna jämfördes. Använd därför de direkt verifierade prefixuttrycken ovan, inte antagandet att kategorisökningen alltid är likvärdig.

## Svar, fält och paginering

- Svaret innehåller `notices`, `totalNoticeCount`, `timedOut` och i iterationsläge `iterationNextToken`. Varje annons kan även ha `links` till bland annat XML och HTML. Begärda fält kan saknas.
- `procedure-identifier`, `publication-number`, `publication-date`, `notice-identifier` och `change-notice-version-identifier` är strängar; `notice-version` är ett heltal. Datumexempel: `2026-11-05+01:00` och `2026-11-12Z`. Bevara datumets och tidens betydelse och eventuell tidszon.
- `buyer-country`, `classification-cpv`, `deadline-receipt-tender-date-lot` och `deadline-receipt-tender-time-lot` är arrayer av strängar. `title-proc` är enligt OpenAPI en språknycklad text, medan `buyer-name` är språknycklade textarrayer. Validera faktiska svar med Zod; saknade uppgifter är inte tomma strängar.
- `form-type` och `notice-type` returnerades som strängar. `deadline-receipt-request-date-lot` och `deadline-receipt-request-time-lot` returnerades som arrayer av datum respektive tider för anbudsansökningar. Exempelvis visar [849877-2026](https://ted.europa.eu/sv/notice/-/detail/849877-2026) ansökningsfrist 1 februari 2027 och [856499-2026](https://ted.europa.eu/sv/notice/-/detail/856499-2026) 25 januari 2027. Datum och tider är inte verifierat kopplade per delupphandling i API-svaret.
- `ITERATION` ger ett konsekvent ögonblickstillstånd. Första anropet saknar token; skicka sedan föregående svars token och avsluta när `notices` är tom. I båda fullständiga provsökningarna fanns en token **även på den tomma slutsidan**, så enbart förekomst av token är inte ett stoppvillkor.
- Det breda provet gav sidstorlekarna `250, 250, 250, 250, 250, 250, 250, 250, 133, 0`; prefixprovet gav `233, 0`. Högst 250 annonser och 10 000 begärda fältceller per sida är dokumenterat. Kontrollera timeout, saknad eller upprepad token och HTTP-fel utan att rapportera partiella resultat som fullständiga.
- Under en större kontroll svarade TED med HTTP 429. En senare, mindre avgränsad kontroll kunde genomföras. Hantera hastighetsbegränsning uttryckligt; anta ingen odokumenterad kvot.

## Rättelser och identitet

Enbart den första sökningen garanterar inte att en rättelse hittas om dess land eller klassificering inte längre matchar. Den kompletteras därför med följande sökningar:

1. Hämta nya träffar med land, CPV och datum enligt ovan.
2. Sök också inom samma publiceringsintervall efter redan kända och nyfunna procedur-ID:n, utan land- eller CPV-villkor, och slå ihop resultaten med annonsidentitet. TED accepterade `procedure-identifier IN (...)` för två kända ID:n och returnerade båda deras rättelser.
3. För poster utan procedur-ID: följ endast verifierbara TED-referenser och rapportera olösta fall. TED accepterade exempelvis `change-notice-version-identifier = 782f2afc-e334-4e5b-9b2c-839d6d857a6f-01` och returnerade rättelsen `768284-2026`. Om varken procedur-ID eller en sökbar säker referens finns är fullständig koppling inte verifierad.

Adaptern använder nu dessa kompletterande sökningar. Den 31 december accepterade TED en `IN`-fråga med 50 procedur-ID:n och returnerade 51 annonser; `IN` med två referenser gav även den kända rättelsen `768284-2026`. Sökbara procedur-ID:n begränsas till UUID-format och referenser till publikationsnummer eller annons-ID med version för att inte interpolera osäkra sökvärden. Ett annat procedur-ID stoppar körningen och kräver granskning.

I prefixresultatet fanns 32 annonser med `change-notice-version-identifier`. Annonsen [686868-2026](https://ted.europa.eu/en/notice/-/detail/686868-2026) och rättelsen [768284-2026](https://ted.europa.eu/en/notice/-/detail/768284-2026) har samma procedur-ID. Fristen ändrades från 6 till 12 november; båda matchade fortfarande CPV-filtret. Sökning enbart på procedur-ID hittade båda utan land- eller CPV-villkor.

En ytterligare jämförelse omfattade 178 svenska rättelser i november som inte matchade prefixen och hade en UUID-versionsreferens. Deras 176 olika refererade annons-ID:n slogs upp och matchades även mot angiven version; ingen av de refererade versionerna matchade prefixen. Detta bevisar inte att problemet inte förekommer under andra perioder eller för referenser utanför urvalet.

Referensen `change-notice-version-identifier` kan enligt TED vara annons-ID plus version eller ett publikations-ID. Den får inte behandlas som ett procedur-ID. Matcha en UUID-referens mot **både** `notice-identifier` och `notice-version`. Exempelvis returnerade TED tre publikationer för annons-ID `595e0aca-da98-46f7-ad1b-9f2972c2a64e`, med version 1, 2 och 3 och olika publikationsnummer. Det observerade API-svaret visar därmed flera publicerade versioner för samma annons-ID, trots den generella beskrivningen i eForms-dokumentationen.

`notice-version` ordnar versioner av **samma** annons, inte generellt separata annonser i samma procedur. Inget fält som säkert ordnar alla olika annonser inom samma publiceringsdag har verifierats. Använd planens numeriska reservordning på publikationsnummer och rapportera sådana fall; behandla det inte som en av TED verifierad tidsordning.

## Frister och avbrytning

- TED:s XML placerar en dels anbudsfrist under `ProcurementProjectLot/TenderingProcess/TenderSubmissionDeadlinePeriod` och dess ansökningsfrist under `ParticipationRequestReceptionPeriod`. Resultatens `LotResult/TenderLot/ID` och `LotResult/TenderResultCode` knyter resultatkod till del. Detta verifierades även mot publikationerna `843855-2026`, `849877-2026` och `872682-2026`. Search API-arrayerna används inte för att gissa denna koppling.
- Relevansfiltret läser projektbeskrivningar från `ProcurementProject/Description` på procedurnivå och under en `ProcurementProjectLot` av typen `Lot`. TED beskriver titel och beskrivning som delar av `ProcurementProject` på respektive nivå i [dokumentationen för procedur och delar](https://docs.ted.europa.eu/eforms/latest/schema/procedure-lot-part-information.html). Andra `Description`-fält blandas inte in.
- Enligt [TED:s dokumentation om delhantering](https://docs.ted.europa.eu/ESPD-EDM/5.0.0/technical/lots-management.html) anger `LOT-0000` en teknisk del för en procedur som inte är uppdelad i delar. Resultat för andra del-ID:n utan känd konkurrensannons bevisar inte att hela proceduren är avslutad. `open-nw` betyder att konkurrensen fortfarande pågår och får inte behandlas som ett avslut.
- Dynamiska inköpssystem identifieras per del via `TenderingProcess/ContractingSystem/ContractingSystemTypeCode` med `listName="dps-usage"`: `dps-list` och `dps-nlist` anger DPS, medan `none` inte gör det. Det kan finnas flera `ContractingSystem` med olika kodlistor. `LotResult/DPSTerminationIndicator` kan ange att DPS har avslutats. Detta verifierades i XML för `890064-2026` och `891376-2026` och mot [DPS-kodlistan](https://docs.ted.europa.eu/eforms/latest/reference/code-lists/dps-usage.html) och [TED:s resultatdokumentation](https://docs.ted.europa.eu/eforms/latest/schema/competition-results.html). Saknad eller okänd DPS-kod är inte bevis för att systemet saknas.
- DPS-kod och en icke-avslutssignal måste avse samma del. En resultatannons kan ange `ProcurementProject/PlannedPeriod/EndDate` för ett enskilt tilldelat kontrakt, inte DPS-systemet; det används därför inte som systemslutdatum. Utan verifierat systemslutdatum kan automatisk stängning när systemet löpt ut inte garanteras.
- Historikkompletteringen söker efter `procedure-identifier` utan datumvillkor och med `scope: ALL`. Till exempel hittades konkurrensannonsen `385394-2026` för resultatannonsen `837502-2026`; för `835655-2026` returnerades bara resultatannonsen. Fullständig paginering och identitetskontroll krävs innan en sökning kan ligga till grund för sparad orsak.
- TED:s ändringsannonser innehåller konsoliderad information och kan ange ändrad sektion och beskrivning. Det har **inte** verifierats någon entydig maskinläsbar signal för att en viss frist uttryckligen har tagits bort. Ett saknat fristfält räcker inte: behåll känt värde och rapportera för manuell granskning.
- XML-provet för `768284-2026` anger ändrad sektion `LOT-0000` och innehåller datum och tid under `ProcurementProjectLot/TenderingProcess/TenderSubmissionDeadlinePeriod`. Samma delupphandling innehåller även andra `EndDate`-fält för andra ändamål; de får inte förväxlas med anbudsfrist. XML kan därmed bevara delupphandlingens struktur, men provet bevisar inte hur en borttagen frist uttryckligen anges. Det finns ingen verifierad grund för generell XML-tolkning av borttagningar ännu.
- `change-reason-code = cancel` betyder enligt kodlistan att **annonsen** avbrutits; `cancel-intent` anger en avsikt. Det är inte i sig bevis för att hela upphandlingen avbrutits. I det faktiska svaret för `43396-2026` var ändringskoden `cancel` samtidigt som `competition-termination-proc` var `false`.
- `competition-termination-proc` motsvarar `BT-756`, som avser avslut av konkurrens i ett PIN-sammanhang; `true` betyder inte generellt att upphandlingen avbrutits utan tilldelning. Resultatfältet `winner-selection-status` kan innehålla `clos-nw` (ingen vinnare, konkurrensen stängd) och `non-award-justification` kan ange orsak. Resultat gäller delupphandlingar och arrayernas inbördes koppling är inte verifierad i Search API. Ingen generell regel för att markera hela upphandlingen som avbruten har verifierats; rapportera osäkra fall för manuell granskning.

## Källor

- [TED Search API OpenAPI v3](https://ted.europa.eu/docs/v3)
- [TED:s Search API och iterationsläge](https://docs.ted.europa.eu/ODS/latest/reuse/search-api.html)
- [TED:s sökfält och eForms-alias](https://docs.ted.europa.eu/ODS/latest/reuse/field-list.html)
- [TED:s eForms-information om annonser och identifierare](https://docs.ted.europa.eu/eforms/latest/schema/notice-information.html)
- [TED:s dokumentation om ändringsannonser](https://docs.ted.europa.eu/eforms/latest/schema/change-notice.html)
- [TED:s dokumentation om delupphandlingar](https://docs.ted.europa.eu/eforms/latest/schema/procedure-lot-part-information.html)
- [Ändringsorsaker](https://docs.ted.europa.eu/eforms/latest/reference/code-lists/change-corrig-justification.html), [resultatstatus](https://docs.ted.europa.eu/eforms/latest/reference/code-lists/winner-selection-status.html) och [skäl till utebliven tilldelning](https://docs.ted.europa.eu/eforms/latest/reference/code-lists/non-award-justification.html)
