import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Tender } from '../tender.ts';
import { fetchStatusXml } from './status-fetch.ts';
import { parseStatusXml, type StatusXml } from './status-xml.ts';

export function createStatusXmlCache(
  directory: string,
  http: typeof fetch = fetch,
  wait: (milliseconds: number) => Promise<void> = sleep,
  now: () => number = Date.now,
): (tender: Tender) => Promise<StatusXml> {
  let lastRequest: number | undefined;
  return async (tender) => {
    if (!/^\d+-\d{4}$/.test(tender.publicationNumber)) throw new Error('Ogiltigt TED-publikationsnummer.');
    const path = join(directory, `${tender.publicationNumber}.xml`);
    let xml: string | undefined;
    try {
      xml = await readFile(path, 'utf8');
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }
    if (xml !== undefined) return parseStatusXml(xml, tender);
    if (lastRequest !== undefined) {
      const delay = 1000 - (now() - lastRequest);
      if (delay > 0) await wait(delay);
    }
    lastRequest = now();
    return fetchStatusXml(tender, http, wait, async (body) => {
      await mkdir(directory, { recursive: true });
      const temporary = join(directory, `.${tender.publicationNumber}.${randomUUID()}.tmp`);
      try {
        await writeFile(temporary, body, { flag: 'wx' });
        await rename(temporary, path);
      } finally {
        await rm(temporary, { force: true });
      }
    });
  };
}
