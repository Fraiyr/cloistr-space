/**
 * @fileoverview Labelled card for Cloistr's own subdomains (R9).
 *
 * Built from the URL string alone -- label, icon and path, nothing fetched.
 * Asking Docs/Drive/Stash "what is this called" would leak a private
 * document's slug to anyone who can see the note, signed in or not.
 */

import { displayUrl } from '@/services/social/noteContent';

interface Props {
  href: string;
  label: string;
  icon: string;
}

const ICON_PATHS: Record<string, string> = {
  'file-text': 'M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z',
  folder: 'M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z',
  'check-square': 'M9 12l2 2 4-4m5 2a9 9 0 11-18 0 9 9 0 0118 0z',
  file: 'M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z',
  paperclip: 'M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13',
  'hard-drive': 'M5 13l4-9h6l4 9M5 13v5a2 2 0 002 2h10a2 2 0 002-2v-5M5 13h14M9 17h.01M13 17h.01',
};

/** The path and query only -- never a title fetched from the linked resource. */
function pathOf(href: string): string {
  try {
    const u = new URL(href);
    return (u.pathname + u.search) || '/';
  } catch {
    return displayUrl(href);
  }
}

export function CloistrLinkCard({ href, label, icon }: Props) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className="flex items-center gap-3 rounded-lg border border-cloistr-light/10 bg-cloistr-light/5 px-3 py-2.5 hover:border-cloistr-primary/30 hover:bg-cloistr-light/10"
    >
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-cloistr-primary/10">
        <svg className="h-4 w-4 text-cloistr-primary" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d={ICON_PATHS[icon] ?? ICON_PATHS.file} />
        </svg>
      </span>
      <span className="min-w-0">
        <span className="block text-xs text-cloistr-light/50">{label}</span>
        <span className="block truncate text-sm text-cloistr-light/80">{pathOf(href)}</span>
      </span>
    </a>
  );
}
