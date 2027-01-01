import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { nip19 } from 'nostr-tools';

vi.mock('@/components/contacts', () => ({ ImportContactsCard: () => <p>import card</p> }));
vi.mock('@/services/profile/useAuthorProfiles', () => ({ useAuthorProfiles: () => new Map() }));
const { FindPeople } = await import('./FindPeople');

const Where = () => <output>{useLocation().pathname}</output>;
function open(value: string) {
  render(
    <MemoryRouter initialEntries={['/social']}>
      <FindPeople />
      <Routes>
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
  fireEvent.change(screen.getByLabelText("Someone's npub address"), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Open' }));
}

describe('FindPeople', () => {
  it('offers the import inside the feed and opens a person by npub', () => {
    open(nip19.npubEncode('a'.repeat(64)));
    expect(screen.getByText('import card')).toBeTruthy();
    expect(screen.getByRole('status').textContent).not.toBe('/social');
  });
  it('explains an address it cannot use', () => {
    open('hello');
    expect(screen.getByRole('alert').textContent).toMatch(/npub1/);
  });
  it('does not keep a pasted secret key on screen', () => {
    open(nip19.nsecEncode(new Uint8Array(32).fill(7)));
    expect(screen.getByRole('alert').textContent).toMatch(/secret key/);
    expect((screen.getByLabelText("Someone's npub address") as HTMLInputElement).value).toBe('');
  });
});
