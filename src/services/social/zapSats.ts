/** Sats in a zap receipt, read from its invoice's amount; 0 when it states none. */
export function zapSats(tags: string[][]): number {
  const bolt11 = tags.find((t) => t[0] === 'bolt11')?.[1];
  const m = bolt11 ? /^lnbc(\d+)([munp]?)1/i.exec(bolt11) : null;
  if (!m) return 0;
  const perUnit: Record<string, number> = { '': 1e8, m: 1e5, u: 100, n: 0.1, p: 0.0001 };
  return Number(m[1]) * perUnit[m[2].toLowerCase()];
}
