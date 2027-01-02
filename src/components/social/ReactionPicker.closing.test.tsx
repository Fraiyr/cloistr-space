import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ReactionPicker } from './ReactionPicker';
import { FALLBACK_EMOJI } from '@/services/social/emojiSets';

function open() {
  const onClose = vi.fn();
  render(<ReactionPicker emoji={FALLBACK_EMOJI} isLoading={false} mirrorMap={new Map()} isMirroring={false} onPick={vi.fn()} onClose={onClose} />);
  return onClose;
}

it('closes at a new touch or click outside, not at one inside', () => {
  const onClose = open();
  screen.getAllByRole('menuitem')[0].dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  expect(onClose).not.toHaveBeenCalled();
  document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  expect(onClose).toHaveBeenCalledOnce();
});

it('stays open at the mousedown a phone sends after the long press that opened it', () => {
  const onClose = open();
  document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  expect(onClose).not.toHaveBeenCalled();
});
