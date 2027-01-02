import { describe, it, expect } from 'vitest';
import { zapSats } from './zapSats';

describe('zapSats', () => {
  it.each([['lnbc210n1abc', 21], ['lnbc10u1abc', 1000], ['lnbc1m1abc', 100000], ['lnbc21abc', 200000000], ['lnbc1abc', 0], ['junk', 0]])('%s is %d', (inv, sats) => {
    expect(zapSats([['bolt11', inv]])).toBeCloseTo(sats);
  });
});
