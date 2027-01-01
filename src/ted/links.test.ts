import { expect, it } from 'vitest';
import { tedNoticeUrl } from './links.ts';

it('formats a TED notice link using its publication number', () => {
  expect(tedNoticeUrl('840544-2026')).toBe('https://ted.europa.eu/sv/notice/-/detail/840544-2026');
});
