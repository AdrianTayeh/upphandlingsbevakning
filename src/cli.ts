import { parseOptions, publicationWindow } from './options.ts';

try {
  const { days } = parseOptions(process.argv.slice(2));
  const { from, through } = publicationWindow(days, new Date());
  console.error(`Valt publiceringsintervall: ${from}–${through} (Europe/Stockholm).`);
  console.error('TED-hämtning är inte implementerad ännu.');
  process.exitCode = 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
