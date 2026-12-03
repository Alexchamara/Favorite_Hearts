/**
 * The profiles picked to compare (owner, 2 Dec 2026): at most 3 at a time, kept for this browser tab only (session
 * storage), so a reload keeps the picks and nothing leaves the device. Cards' "Compare profiles" boxes and the compare
 * window read and change it.
 */
import { useSyncExternalStore } from 'react';

export const MAX_COMPARE = 3;
const KEY = 'fh.compare';
const listeners = new Set<() => void>();

function read(): string[] {
  try {
    const raw = sessionStorage.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string').slice(0, MAX_COMPARE) : [];
  } catch {
    return [];
  }
}

let current = read();

function write(next: string[]) {
  current = next;
  try {
    sessionStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Private mode or storage turned off: the picks last until the page closes.
  }
  for (const listener of listeners) listener();
}

export function useCompare(): string[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
    () => current,
  );
}

/** Adds or removes a profile; false when adding would go over the limit (the caller says so). */
export function toggleCompare(id: string): boolean {
  if (current.includes(id)) {
    write(current.filter((item) => item !== id));
    return true;
  }
  if (current.length >= MAX_COMPARE) return false;
  write([...current, id]);
  return true;
}

export const removeFromCompare = (id: string) => write(current.filter((item) => item !== id));
export const clearCompare = () => write([]);
