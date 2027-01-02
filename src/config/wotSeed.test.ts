import { describe, it, expect } from 'vitest';
import { nip19 } from 'nostr-tools';
import { WOT_SEED } from './wotSeed';

describe('the starter list', () => {
  it('holds the approved accounts: valid keys, each once', () => {
    expect(WOT_SEED).toHaveLength(23);
    expect(new Set(WOT_SEED).size).toBe(23);
    for (const pk of WOT_SEED) expect(pk).toMatch(/^[0-9a-f]{64}$/);
    expect(WOT_SEED).toContain(nip19.decode('npub180cvv07tjdrrgpa0j7j7tmnyl2yr6yr7l8j4s3evf6u64th6gkwsyjh6w6').data);
  });
});
