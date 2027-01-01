import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CHECK_EVERY_MS, NewVersionNotice } from './NewVersionNotice';

let answer: () => unknown;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', async () => answer());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const version = (commit: string) => () => ({ ok: true, json: async () => ({ commit }) });
const later = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

it('says so once a newer one is out, and not before', async () => {
  answer = version('a');
  render(<NewVersionNotice />);
  await later(CHECK_EVERY_MS * 2);
  expect(screen.queryByRole('status')).toBeNull();
  answer = version('b');
  await later(CHECK_EVERY_MS);
  expect(screen.getByRole('status')).toHaveTextContent('There is a new version of Space');
  expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
});

it('looks as soon as the tab is looked at again', async () => {
  answer = version('a');
  render(<NewVersionNotice />);
  await later(10);
  answer = version('b');
  document.dispatchEvent(new Event('visibilitychange'));
  await later(10);
  expect(screen.getByRole('status')).toBeInTheDocument();
});

it.each([
  ['offline', () => { throw new Error('offline'); }], ['no such file', () => ({ ok: false })], ['the page itself instead', () => ({ ok: true, json: async () => { throw new Error('not JSON'); } })], ['a build that does not know', version('unknown')],
])('%s is not a new version', async (_what, odd) => {
  answer = version('a');
  render(<NewVersionNotice />);
  await later(10);
  answer = odd;
  await later(CHECK_EVERY_MS);
  expect(screen.queryByRole('status')).toBeNull();
});
