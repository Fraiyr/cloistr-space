/**
 * @fileoverview Nothing Space draws may fetch a picture by itself from a host a
 * stranger chose. Every element that loads an address sits in one of the files
 * below, each of which decides who may be asked. A new one elsewhere fails here:
 * use Avatar for a person or a project, OwnServerImage for a file's thumbnail,
 * NoteContent for a post.
 */
import { describe, expect, it } from 'vitest';
import { isPublicHttps } from '@/services/social/publicUrl';

const sources = import.meta.glob<string>(['/src/**/*.{ts,tsx,css}', '!/src/**/*.test.{ts,tsx}'], { query: '?raw', import: 'default', eager: true });

const GUARDED: Record<string, string> = {
  '/src/components/social/Avatar.tsx': "people the reader follows; else Cloistr's copy or initials",
  '/src/components/common/OwnServerImage.tsx': "Cloistr's file server only",
  '/src/components/social/NoteContent.tsx': 'pictures and videos in a post',
  '/src/components/social/CustomEmoji.tsx': "Cloistr's copy only",
  '/src/components/social/ReactionPicker.tsx': "Cloistr's copy only, or the reader's own upload there",
  '/src/components/social/EmojiListEditor.tsx': "Cloistr's copy only, or the reader's own upload there",
  '/src/components/social/VideoLinkPreview.tsx': 'after a tap',
  '/src/components/integrations/StashEmbedFrame.tsx': "Stash's own page",
  '/src/components/profile/UserProfileView.tsx': 'the banner: people the reader follows; else after a tap',
  '/src/components/profile/ProfileView.tsx': "the reader's own profile form",
  '/src/components/social/PostComposer.tsx': "the reader's own file, before upload",
  '/src/services/cloistr/useFileUpload.ts': "the reader's own file, before upload",
};
// Not after a word: Promise<object> is a type.
const LOADS = /(?<!\w)<(img|video|audio|iframe|source|object|embed|image|track)[\s>/]|\bnew (Image|Audio)\(|\burl\(\s*[$'"`]?|background(Image)?:\s*[`'"]?[^;,\n]*\burl\b|\bsrcSet\b|createElement\(\s*['"](img|video|audio|iframe|source|embed|object)/;
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/[^\n]*/g, '$1');

describe('what loads an address from data', () => {
  it('is only in the components that decide who may be asked', () => {
    expect(Object.keys(sources).length).toBeGreaterThan(150);
    const found = Object.entries(sources).filter(([, text]) => LOADS.test(code(text))).map(([path]) => path);
    expect(found.filter((path) => !(path in GUARDED))).toEqual([]);
    expect(Object.keys(GUARDED).filter((path) => !found.includes(path))).toEqual([]); // none left over
  });

  it('never tells a picture host which page the reader is on', () => {
    for (const path of Object.keys(GUARDED)) {
      for (const [tag] of code(sources[path]).matchAll(/<img[\s\S]*?\/>/g)) expect(`${path} ${tag}`).toMatch(/referrerPolicy="no-referrer"/);
    }
  });

  it.each(['<img src={x} />', "<video\n src={x}", "new Image()", "style={{ backgroundImage: `url(${x})` }}", 'background: url("https://x")', "document.createElement('img')"])('the check sees %s', (line) => {
    expect(LOADS.test(line)).toBe(true);
  });
});

describe('isPublicHttps', () => {
  it.each(['https://img.example/a.png', 'https://8.8.8.8/a.png', 'https://172.32.0.1/a'])('takes %s', (u) => expect(isPublicHttps(u)).toBe(true));
  it.each([
    'http://img.example/a.png', 'https://localhost/a', 'https://router/a', 'https://printer.local/a', 'https://nas.lan', 'https://127.0.0.1/a', 'https://2130706433/a', 'https://0x7f.1/a',
    'https://10.1.2.3', 'https://192.168.1.1/a', 'https://172.16.0.1', 'https://169.254.169.254/x', 'https://100.64.0.1', 'https://0.0.0.0', 'https://[::1]/a', 'https://[::ffff:192.168.1.1]/a',
    'https://localhost./a', 'https://a.localhost', 'https://user:pass@img.example/a', 'javascript:alert(1)', 'data:image/png;base64,AA', '/a.png', '', undefined,
  ])('refuses %s', (u) => expect(isPublicHttps(u)).toBe(false));
});
