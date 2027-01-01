/**
 * @fileoverview Tests for noteProjection helpers.
 *
 * tryParseEmbeddedNote validates stranger-authored JSON before any field
 * is used -- the test cases that matter most are the hostile ones.
 */

import { describe, it, expect } from 'vitest';
import { finalizeEvent, generateSecretKey, type Event, type EventTemplate } from 'nostr-tools';
import { tryParseEmbeddedNote } from './noteProjection';

const SECRET = generateSecretKey();
const sign = (over: Partial<EventTemplate> = {}): Event =>
  finalizeEvent({ kind: 1, created_at: 1700000000, content: 'hello world', tags: [], ...over }, SECRET);
const BASE_EVENT = JSON.parse(JSON.stringify(sign())) as Event;

describe('tryParseEmbeddedNote', () => {
  it('returns a valid RawEvent for correct kind:1 JSON', () => {
    const result = tryParseEmbeddedNote(JSON.stringify(BASE_EVENT));
    expect(result).not.toBeNull();
    expect(result?.id).toBe(BASE_EVENT.id);
    expect(result?.pubkey).toBe(BASE_EVENT.pubkey);
    expect(result?.content).toBe('hello world');
    expect(result?.created_at).toBe(1700000000);
    expect(result?.tags).toEqual([]);
  });

  it('returns null for empty string (relay omitted content)', () => {
    expect(tryParseEmbeddedNote('')).toBeNull();
    expect(tryParseEmbeddedNote('   ')).toBeNull();
  });

  it('returns null for non-JSON string', () => {
    expect(tryParseEmbeddedNote('not json')).toBeNull();
  });

  it('returns null for a non-object JSON value', () => {
    expect(tryParseEmbeddedNote('"a string"')).toBeNull();
    expect(tryParseEmbeddedNote('42')).toBeNull();
    expect(tryParseEmbeddedNote('null')).toBeNull();
  });

  it('returns null when kind is not 1', () => {
    const e = sign({ kind: 6 });
    expect(tryParseEmbeddedNote(JSON.stringify(e))).toBeNull();
  });

  it('returns null when id is missing', () => {
    expect(tryParseEmbeddedNote(JSON.stringify({
      pubkey: BASE_EVENT.pubkey,
      kind: BASE_EVENT.kind,
      created_at: BASE_EVENT.created_at,
      content: BASE_EVENT.content,
      tags: BASE_EVENT.tags,
    }))).toBeNull();
  });

  it('returns null when id is empty string', () => {
    expect(tryParseEmbeddedNote(JSON.stringify({ ...BASE_EVENT, id: '' }))).toBeNull();
  });

  it('returns null when pubkey is missing', () => {
    expect(tryParseEmbeddedNote(JSON.stringify({
      id: BASE_EVENT.id,
      kind: BASE_EVENT.kind,
      created_at: BASE_EVENT.created_at,
      content: BASE_EVENT.content,
      tags: BASE_EVENT.tags,
    }))).toBeNull();
  });

  it('returns null when tags is not an array', () => {
    expect(tryParseEmbeddedNote(JSON.stringify({ ...BASE_EVENT, tags: null }))).toBeNull();
    expect(tryParseEmbeddedNote(JSON.stringify({ ...BASE_EVENT, tags: {} }))).toBeNull();
  });

  it('refuses words or a name the author did not sign', () => {
    const other = finalizeEvent({ kind: 1, created_at: 1, content: 'x', tags: [] }, generateSecretKey());
    for (const forged of [
      { ...BASE_EVENT, content: 'send me money' },
      { ...BASE_EVENT, pubkey: other.pubkey },
      { ...BASE_EVENT, created_at: 'not-a-number' },
      { ...BASE_EVENT, content: undefined },
      { ...BASE_EVENT, tags: [['p', null]] },
      { ...BASE_EVENT, sig: other.sig },
      { ...BASE_EVENT, sig: undefined },
    ]) {
      expect(tryParseEmbeddedNote(JSON.stringify(forged))).toBeNull();
    }
  });

  it('keeps the tags the author signed', () => {
    expect(tryParseEmbeddedNote(JSON.stringify(sign({ tags: [['t', 'bitcoin']] })))?.tags).toEqual([['t', 'bitcoin']]);
  });
});
