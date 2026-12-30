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

I steg 1 visar kommandot endast det valda intervallet och avslutas med felkod 1 eftersom TED-hämtningen ännu inte är implementerad. Ingen nätverksanslutning eller databas används.

Resultaten från steg 2 finns i [verifieringen av TED Search API v3](docs/ted-api-v3.md).
