# Upphandlingsbevakning
Internt verktyg som hittar offentliga upphandlingar för vår byrå
(webbplatser, teknisk support, marknadsföring).

## Stack
TypeScript (strict), Node, Postgres, Drizzle, Zod, Vitest. Inget UI ännu.

## Regler
- Validera all extern data med Zod.
- Varje källa är en egen adapter som returnerar samma Tender-typ.
- Skriv test för filtrering och dubblettkontroll.
- Gissa aldrig API-fält. Testa mot API:t eller läs dokumentationen.
- Inga hemligheter i koden. Använd .env.
- Gör ett steg i taget och stanna för granskning.