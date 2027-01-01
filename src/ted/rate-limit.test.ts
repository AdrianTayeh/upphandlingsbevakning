import { expect, it } from 'vitest';
import { rateLimitDelay } from './rate-limit.ts';

it('honors an HTTP-date Retry-After and falls back for malformed values', () => {
  const now = Date.parse('2027-01-01T12:00:00Z');
  const response = new Response(null, { status: 429, headers: { 'Retry-After': 'Fri, 01 Jan 2027 12:00:05 GMT' } });
  expect(rateLimitDelay(response, 0, now)).toBe(5000);
  const malformed = new Response(null, { status: 429, headers: { 'Retry-After': 'invalid' } });
  expect(rateLimitDelay(malformed, 1, now)).toBe(4000);
});
