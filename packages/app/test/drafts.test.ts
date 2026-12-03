import { beforeEach, describe, expect, it, vi } from 'vitest';

// jsdom has no IndexedDB. This stand-in for idb-keyval keeps records in memory, per store, and
// can be told to fail the way a browser with storage blocked does.
const fake = vi.hoisted(() => ({ records: new Map<string, unknown>(), blocked: false }));

vi.mock('idb-keyval', () => {
  // idb-keyval throws synchronously when IndexedDB is missing, so the stand-in does too.
  const guard = () => {
    if (fake.blocked) throw new DOMException('Storage is blocked', 'InvalidStateError');
  };
  const slot = (store: string, key: string) => `${store}/${key}`;
  return {
    createStore: (db: string, name: string) => `${db}#${name}`,
    get: (key: string, store: string) => {
      guard();
      return Promise.resolve(fake.records.get(slot(store, key)));
    },
    set: (key: string, value: unknown, store: string) => {
      guard();
      fake.records.set(slot(store, key), value);
      return Promise.resolve();
    },
    del: (key: string, store: string) => {
      guard();
      fake.records.delete(slot(store, key));
      return Promise.resolve();
    },
  };
});

import {
  UNTITLED_KEY,
  clearDraft,
  formatAge,
  formatDraftTime,
  loadDraft,
  saveDraft,
  type Draft,
} from '../src/drafts';

const draft: Draft = {
  key: 'diagram.mmd',
  text: 'architecture-beta\n  service api(server)[API]\n',
  savedText: 'architecture-beta\n',
  fileName: 'diagram.mmd',
  at: Date.UTC(2026, 0, 5, 12, 5),
};

beforeEach(() => {
  fake.records.clear();
  fake.blocked = false;
});

describe('drafts', () => {
  it('stores a draft under its key and loads it back', async () => {
    expect(await saveDraft(draft)).toBe(true);
    expect(await loadDraft('diagram.mmd')).toEqual(draft);
    expect(await loadDraft(UNTITLED_KEY)).toBeUndefined();
  });

  it('keeps drafts in a database of their own, apart from the icon packs', async () => {
    await saveDraft(draft);
    expect([...fake.records.keys()]).toEqual(['opsdraw/drafts#drafts/diagram.mmd']);
  });

  it('replaces the draft of the same document', async () => {
    await saveDraft(draft);
    await saveDraft({ ...draft, text: 'architecture-beta\n', at: draft.at + 1000 });
    expect((await loadDraft('diagram.mmd'))?.at).toBe(draft.at + 1000);
    expect(fake.records.size).toBe(1);
  });

  it('clears a draft; clearing one that was never stored is fine', async () => {
    await saveDraft(draft);
    await clearDraft('diagram.mmd');
    expect(await loadDraft('diagram.mmd')).toBeUndefined();
    await expect(clearDraft('never-stored')).resolves.toBeUndefined();
  });

  it('fails silently when storage is blocked', async () => {
    await saveDraft(draft);
    fake.blocked = true;
    expect(await saveDraft({ ...draft, text: 'changed' })).toBe(false);
    expect(await loadDraft('diagram.mmd')).toBeUndefined();
    await expect(clearDraft('diagram.mmd')).resolves.toBeUndefined();
  });
});

describe('formatDraftTime', () => {
  it('shows hours and minutes in the UI language', () => {
    const at = new Date(2026, 0, 5, 14, 5).getTime();
    expect(formatDraftTime(at, 'de')).toBe('14:05');
    expect(formatDraftTime(at, 'he')).toBe('14:05');
    expect(formatDraftTime(at, 'en')).toMatch(/^0?2:05\sPM$/);
  });
});

describe('formatAge', () => {
  const now = Date.UTC(2026, 11, 3, 12, 0, 0);
  it('says how long ago in the UI language, never "now"', () => {
    expect(formatAge(now, 'en', now)).toBe('1 second ago');
    expect(formatAge(now - 30_000, 'en', now)).toBe('30 seconds ago');
    expect(formatAge(now - 4 * 60_000, 'en', now)).toBe('4 minutes ago');
    expect(formatAge(now - 3 * 3_600_000, 'en', now)).toBe('3 hours ago');
    expect(formatAge(now - 2 * 86_400_000, 'en', now)).toBe('2 days ago');
    expect(formatAge(now - 4 * 60_000, 'de', now)).toBe('vor 4 Minuten');
  });
});
