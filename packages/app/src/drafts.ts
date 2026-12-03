/**
 * Browser-side drafts: a copy of unsaved work kept in IndexedDB, so a crash, a closed tab or a
 * failed download does not lose the document. Storage may be blocked (private windows, strict
 * site settings), so every access fails silently and the caller carries on without a draft.
 */

import { createStore, del, get, set } from 'idb-keyval';

export interface Draft {
  /** The file name, or UNTITLED_KEY for a document that has no file yet. */
  key: string;
  text: string;
  /** The text last read from or written to disk, so recovery can tell what differs. */
  savedText: string;
  fileName: string;
  /** When the draft was stored, in milliseconds since the epoch. */
  at: number;
}

/** Draft key of the document without a file: the bundled sample, or File > New. */
export const UNTITLED_KEY = 'untitled';

// A database of its own: idb-keyval creates the object store only when the database is first
// created, so a second store in the icon packs' database would never exist.
const store = createStore('opsdraw/drafts', 'drafts');

/** Stores the draft; resolves to false when the browser would not keep it. */
export async function saveDraft(draft: Draft): Promise<boolean> {
  try {
    await set(draft.key, draft, store);
    return true;
  } catch {
    return false;
  }
}

export async function loadDraft(key: string): Promise<Draft | undefined> {
  try {
    return await get<Draft>(key, store);
  } catch {
    return undefined;
  }
}

export async function clearDraft(key: string): Promise<void> {
  try {
    await del(key, store);
  } catch {
    // Nothing stored, or storage blocked: either way there is no draft left.
  }
}

/** The time a draft was stored, as hours and minutes in the UI language. */
export function formatDraftTime(at: number, language: string): string {
  return new Date(at).toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' });
}

/**
 * How long ago a moment was, in the UI language: "4 minutes ago", "vor 2 Stunden". Under a
 * minute it counts seconds, so it never says "now" about work that exists.
 */
export function formatAge(at: number, language: string, now = Date.now()): string {
  const rtf = new Intl.RelativeTimeFormat(language, { numeric: 'auto' });
  const seconds = Math.max(1, Math.round((now - at) / 1000));
  if (seconds < 60) return rtf.format(-seconds, 'second');
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return rtf.format(-minutes, 'minute');
  const hours = Math.round(minutes / 60);
  if (hours < 24) return rtf.format(-hours, 'hour');
  return rtf.format(-Math.round(hours / 24), 'day');
}
