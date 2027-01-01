import { expect, it, vi } from 'vitest';
import type { Tender } from '../tender.ts';
import { fetchStatusXml } from './status-fetch.ts';

it('retries HTTP 429 within a bound and surfaces a persistent failure', async () => {
  const http = vi.fn().mockResolvedValue(new Response('', { status: 429 }));
  const wait = vi.fn().mockResolvedValue(undefined);
  const tender = { publicationNumber: '1-2027' } as Tender;
  await expect(fetchStatusXml(tender, http, wait)).rejects.toThrow('HTTP 429');
  expect(http).toHaveBeenCalledTimes(4);
  expect(wait.mock.calls).toEqual([[2000], [4000], [8000]]);
});
