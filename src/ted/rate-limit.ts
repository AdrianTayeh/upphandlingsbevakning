export function rateLimitDelay(response: Response, attempt: number, now = Date.now()): number {
  const retryAfter = response.headers.get('retry-after');
  let milliseconds = 2 ** (attempt + 1) * 1000;
  if (retryAfter && /^\d+$/.test(retryAfter)) {
    milliseconds = Number(retryAfter) * 1000;
  } else if (retryAfter) {
    const date = Date.parse(retryAfter);
    if (Number.isFinite(date)) milliseconds = Math.max(0, date - now);
  }
  if (milliseconds > 60_000) {
    throw new Error(`TED svarade HTTP 429 och begär mer än 60 sekunders väntetid (${retryAfter}). Försök igen senare.`);
  }
  return milliseconds;
}
