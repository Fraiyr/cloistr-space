import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { OVER_CARD_LINK } from './NoteContent';

/** A video card's button was dead on the profile and hashtag pages: each kept its own list of what stays clickable. */
describe('note content over a card-wide link', () => {
  it.each(['social/SocialFeed.tsx', 'social/HashtagView.tsx', 'profile/UserProfileView.tsx'])('%s uses the one shared rule', (file) => {
    const src = readFileSync(join(process.cwd(), 'src/components', file), 'utf8');
    expect(src).toContain('className={OVER_CARD_LINK}');
    expect(src).not.toContain('[&_a]:pointer-events-auto');
  });
  it('keeps buttons and embedded players clickable', () => {
    for (const el of ['a', 'button', 'iframe', 'video']) expect(OVER_CARD_LINK).toContain(`[&_${el}]:pointer-events-auto`);
  });
});
