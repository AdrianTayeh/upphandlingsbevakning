import { setTimeout as sleep } from 'node:timers/promises';
import type { Tender } from '../tender.ts';
import { parseStatusXml, type StatusXml } from './status-xml.ts';

type FetchXml = (url: string, init: RequestInit) => Promise<Response>;
const maxBytes = 3_000_000;

async function readXml(response: Response): Promise<string> {
  const length = response.headers.get('content-length');
  if (length && Number(length) > maxBytes) throw new Error('TED-XML är större än 3 MB.');
  if (!response.body) throw new Error('TED-XML saknar innehåll.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let xml = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        throw new Error('TED-XML är större än 3 MB.');
      }
      xml += decoder.decode(value, { stream: true });
    }
    return xml + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

export async function fetchStatusXml(
  tender: Tender,
  http: FetchXml = fetch,
  wait: (milliseconds: number) => Promise<void> = sleep,
  saveXml?: (xml: string) => Promise<void>,
): Promise<StatusXml> {
  if (!/^\d+-\d{4}$/.test(tender.publicationNumber)) throw new Error('Ogiltigt TED-publikationsnummer.');
  const url = `https://ted.europa.eu/en/notice/${tender.publicationNumber}/xml`;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const response = await http(url, { signal: AbortSignal.timeout(30_000) });
    if (response.status === 429 && attempt < 3) {
      const retryAfter = response.headers.get('retry-after');
      const seconds = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : 2 ** (attempt + 1);
      if (seconds > 60) throw new Error('TED begär längre väntetid än 60 sekunder.');
      await response.body?.cancel();
      await wait(seconds * 1000);
      continue;
    }
    if (!response.ok) throw new Error(`TED-XML ${tender.publicationNumber}: HTTP ${response.status}.`);
    const xml = await readXml(response);
    const parsed = parseStatusXml(xml, tender);
    if (saveXml) await saveXml(xml);
    return parsed;
  }
  throw new Error(`TED-XML ${tender.publicationNumber}: hastighetsgränsen kvarstår.`);
}
