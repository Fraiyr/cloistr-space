/**
 * @fileoverview Reading a reaction's custom icon (NIP-30), for notifications.
 *
 * Notifications rendered a custom reaction as its raw `:name:` content and
 * never read the emoji tag, so it could never show the picture.
 */

import { describe, it, expect } from 'vitest';
import { reactionCustomEmoji } from './emojiSets';
import { parseMentionEvent } from '@/services/activity/useMentions';
import type { NDKEvent } from '@nostr-dev-kit/ndk';

const URL = 'https://stranger.test/blob.png';

describe('reactionCustomEmoji', () => {
  it('finds the icon a :name: reaction names', () => {
    expect(reactionCustomEmoji(':blob:', [['emoji', 'blob', URL]])).toEqual({ shortcode: 'blob', url: URL });
  });

  it('ignores unicode, "+", and a :name: with no matching tag', () => {
    expect(reactionCustomEmoji('❤️', [['emoji', 'blob', URL]])).toBeNull();
    expect(reactionCustomEmoji('+', [])).toBeNull();
    expect(reactionCustomEmoji(':blob:', [['emoji', 'other', URL]])).toBeNull();
  });
});

describe('a reaction notification', () => {
  const event = (content: string, tags: string[][]) =>
    ({ id: 'e1', pubkey: 'p1', kind: 7, content, tags, created_at: 1 }) as unknown as NDKEvent;

  it('carries the custom icon so the row can show its picture', () => {
    const m = parseMentionEvent(event(':blob:', [['e', 'n1'], ['emoji', 'blob', URL]]), new Set());
    expect(m.type).toBe('reaction');
    expect(m.customEmoji).toEqual({ shortcode: 'blob', url: URL });
  });

  it('carries none for a plain emoji reaction', () => {
    const m = parseMentionEvent(event('🔥', [['e', 'n1']]), new Set());
    expect(m.customEmoji).toBeUndefined();
  });
});
