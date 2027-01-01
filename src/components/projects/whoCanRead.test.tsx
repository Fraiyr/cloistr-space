/**
 * @fileoverview A project marked private is readable by anyone who asks a relay
 * for it (measured 2027-01-01). Nothing in Space may say or hint otherwise.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, expect, it } from 'vitest';
import { closeNotPrivate, NotPrivate, WhoCanRead } from './ProjectNotices';

beforeEach(() => localStorage.clear());

it('says who can read a project, and where confidential things belong', () => {
  render(<WhoCanRead />);
  expect(screen.getByText(/anyone who knows how can read a project's chat, public threads, files and member list/)).toBeInTheDocument();
  expect(screen.getByText(/start a private thread/)).toBeInTheDocument();
  expect(screen.queryByText(/Earlier messages/)).toBeNull(); // a new project has none
  render(<WhoCanRead existing />);
  expect(screen.getByText(/Earlier messages were also sent to other public relays/)).toBeInTheDocument();
});

it('is shown wherever a project is listed or taken off the list', () => {
  for (const file of ['CreateGroupModal.tsx', 'GroupSettings.tsx']) expect(readFileSync(join(__dirname, file), 'utf8'), file).toMatch(/<WhoCanRead( existing=\{group\.sentElsewhere\})? \/>/);
});

it('no page promises a private project, or joining without the owner', () => {
  for (const file of readdirSync(__dirname).filter((f) => f.endsWith('.tsx') && !f.includes('.test.'))) {
    const shown = readFileSync(join(__dirname, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/[^\n]*/g, '$1');
    expect(shown, file).not.toMatch(/Anyone can see this group|without approval|Private (group|project)|Make private/i);
  }
});

it('tells the owner of a project marked private, until they close it', () => {
  const { unmount } = render(<NotPrivate groupId="g1" />);
  expect(screen.getByRole('status')).toHaveTextContent('marked private, but anyone who knows how can read its chat, files and member list');
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.queryByRole('status')).toBeNull();
  unmount();
  render(<NotPrivate groupId="g1" />);
  expect(screen.queryByRole('status')).toBeNull();
  render(<NotPrivate groupId="g2" />);
  expect(screen.getByRole('status')).toBeInTheDocument();
});

it('not for a project just made unlisted: its form said so', () => {
  closeNotPrivate('g3');
  render(<NotPrivate groupId="g3" />);
  expect(screen.queryByRole('status')).toBeNull();
});
