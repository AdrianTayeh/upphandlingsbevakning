import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { Tender } from '../tender.ts';
import { createStatusXmlCache } from './status-cache.ts';

const tender: Tender = {
  source: 'ted', procedureId: 'procedure', publicationNumber: '1-2027', publicationDate: '2027-01-01Z',
  noticeId: 'notice-id', noticeVersion: 1, previousNoticeReference: null, changeReason: null, formType: null,
  noticeType: 'cn-standard', title: null, buyerNames: null, buyerCountries: null, cpvCodes: null,
  deadlineDates: null, deadlineTimes: null, applicationDeadlineDates: null, applicationDeadlineTimes: null,
  noticeLinks: null,
};
const xml = `<x:ContractNotice xmlns:x="urn:oasis:names:specification:ubl:schema:xsd:ContractNotice-2"
 xmlns:b="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
 <b:ID>notice-id</b:ID><b:VersionID>1</b:VersionID><b:NoticeTypeCode>cn-standard</b:NoticeTypeCode>
 </x:ContractNotice>`;

it('caches validated XML, skips network and waits on hits, and rejects corrupt cached XML', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ted-cache-test-'));
  try {
    const http = vi.fn<typeof fetch>(async () => new Response(xml));
    const wait = vi.fn(async () => {});
    const cached = createStatusXmlCache(directory, http, wait, () => 1000);
    await cached(tender);
    expect(await readFile(join(directory, '1-2027.xml'), 'utf8')).toBe(xml);
    await cached(tender);
    expect(http).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
    await cached({ ...tender, publicationNumber: '2-2027' });
    expect(wait).toHaveBeenCalledWith(1000);
    await writeFile(join(directory, '1-2027.xml'), '<invalid/>');
    await expect(cached(tender)).rejects.toThrow();
    expect(http).toHaveBeenCalledTimes(2);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
