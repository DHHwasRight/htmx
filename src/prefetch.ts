import { config, fragmentUrl, requestHeaders } from "./config.ts";

/**
 * Fragments already fetched, or in flight.
 *
 * Keyed by fragment URL and bounded, so a long session hovering over a large
 * navigation cannot grow it without limit. The value is the promise rather
 * than the text, so hovering twice before the first response lands does not
 * fetch twice.
 */
const cache = new Map<string, { body: Promise<string | null>; at: number }>();

/**
 * Forgets every prefetched fragment. Public as `dpswap.prefetch.clear()`: a
 * script that knows the server's data changed (a write it just made) calls
 * it, so the next click fetches the page again.
 */
export function clear(): void {
  cache.clear();
}

export function size(): number {
  return cache.size;
}

/**
 * Starts fetching a page's fragment, unless it is already on its way.
 *
 * `depth` has to be the one the click will compute, or the click asks for a
 * different URL and the prefetch is wasted.
 */
export function prefetch(url: string, base?: string, depth = 1): void {
  const target = fragmentUrl(url, base, depth);
  if (fresh(target)) return;

  cache.delete(target);
  evictOldest();
  cache.set(target, { body: load(target, depth), at: Date.now() });
}

/**
 * The prefetched body for a fragment URL, or null if there is none and none
 * is coming. A failed prefetch resolves to null and is forgotten, so the real
 * request can report the failure itself. An entry older than
 * `config.prefetchTtl` is dropped and not used: a page hovered minutes ago
 * may have changed since.
 */
export function take(target: string): Promise<string | null> | null {
  return fresh(target) ? cache.get(target)!.body : null;
}

/** Whether `target` has an entry young enough to use; drops an old one. */
function fresh(target: string): boolean {
  const entry = cache.get(target);
  if (!entry) return false;
  if (Date.now() - entry.at < config.prefetchTtl) return true;
  cache.delete(target);
  return false;
}

async function load(target: string, depth: number): Promise<string | null> {
  try {
    const response = await config.fetch(target, { headers: requestHeaders(true, depth) });
    if (!response.ok) {
      cache.delete(target);
      return null;
    }
    return await response.text();
  } catch {
    cache.delete(target);
    return null;
  }
}

function evictOldest(): void {
  if (cache.size < config.prefetchLimit) return;

  const oldest = cache.keys().next();
  if (!oldest.done) cache.delete(oldest.value);
}
