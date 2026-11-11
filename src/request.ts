import { config, fragmentUrl, negotiatesDepth, requestHeaders } from "./config.ts";
import { dispatch } from "./events.ts";
import { mergeScripts, mergeStyles, responseHead } from "./head.ts";
import { take } from "./prefetch.ts";
import {
  applyOutOfBand,
  narrowToSharedLayout,
  parseFragment,
  layerTarget,
  selectFrom,
  settle,
  sharedLayerDepth,
  swapInto,
} from "./swap.ts";
import type { RequestSpec } from "./types.ts";

/**
 * Runs one request: fetch the prerendered fragment, swap it in, settle it.
 *
 * A boosted navigation that fails falls back to a normal page load, so a
 * missing fragment or an offline moment degrades to what the browser would
 * have done anyway rather than leaving the page stuck.
 */
export async function perform(spec: RequestSpec): Promise<void> {
  if (!dispatch(spec.source, "dp:beforeRequest", { spec })) return;

  // Counted before the URL is resolved: with a partial directory, the depth
  // is part of the path. Left at 1 when the request cannot carry it, so the
  // response is matched by its markers instead.
  const depth =
    spec.fragment && negotiatesDepth() ? sharedLayerDepth(spec.target.ownerDocument, spec.url) : 1;
  const url = resolve(spec, depth);
  const indicator = spec.indicator;
  indicator?.classList.add(config.requestClass);

  try {
    // A hover long enough to have started a prefetch turns the click into a
    // swap with nothing to wait for.
    const prefetched = await take(url)?.catch(() => null);
    if (prefetched !== null && prefetched !== undefined) {
      apply(spec, prefetched, depth);
      return;
    }

    const response = await fetchWithTimeout(url, spec.fragment, depth);

    if (!response.ok) {
      dispatch(spec.source, "dp:responseError", { spec, response });
      if (spec.boosted) navigate(spec.source, spec.url);
      return;
    }

    apply(spec, await response.text(), depth);
  } catch (error) {
    dispatch(spec.source, "dp:sendError", { spec, error });
    if (spec.boosted) navigate(spec.source, spec.url);
  } finally {
    indicator?.classList.remove(config.requestClass);
    dispatch(spec.source, "dp:afterRequest", { spec });
  }
}

function apply(spec: RequestSpec, html: string, depth = 1): void {
  const doc = spec.target.ownerDocument;

  // A whole document brings its `<head>`: its stylesheets go in before the
  // swap, its scripts after it. A fragment has none.
  const head = responseHead(doc, html);

  const parsed = parseFragment(doc, html);
  applyOutOfBand(doc, parsed);
  let content = selectFrom(doc, parsed, spec.select);

  // Only a whole-content replacement can be narrowed. An explicit dp-select or
  // a positional swap means the author chose the region, so leave it alone.
  let target = spec.target;
  if (!spec.select && spec.swap.style === "innerHTML") {
    // A depth-negotiated response has had those layers trimmed off, so there
    // are no markers left to match. The depth says where it goes.
    const byDepth = depth > 1 ? layerTarget(doc, depth) : null;
    if (byDepth) {
      target = byDepth;
    } else {
      const narrowed = narrowToSharedLayout(target, content);
      target = narrowed.target;
      content = narrowed.content;
    }
  }

  if (!dispatch(target, "dp:beforeSwap", { spec, content })) return;

  // Resolved before the swap: a style that replaces or removes the target
  // leaves it detached, and an event on a detached node reaches no listener.
  const root = swapRoot({ ...spec, target });

  if (head) mergeStyles(doc, head);
  swapInto(target, content, spec.swap);
  if (head) mergeScripts(doc, head);
  dispatch(root, "dp:afterSwap", { spec });

  settle(target, spec.swap);
  dispatch(root, "dp:afterSettle", { spec });
}

/**
 * The connected element containing whatever the swap produced. Listeners bind
 * new content by processing this, so it has to hold the new nodes and survive
 * the swap.
 */
function swapRoot(spec: RequestSpec): Element {
  switch (spec.swap.style) {
    case "innerHTML":
    case "afterbegin":
    case "beforeend":
    case "none":
      return spec.target;
    default:
      return spec.target.parentElement ?? spec.target.ownerDocument.documentElement;
  }
}

/**
 * What to actually fetch.
 *
 * A boosted navigation wants the page's prerendered fragment; a declared
 * request wants the URL it named, which is what lets the same library drive a
 * static site and a server.
 */
function resolve(spec: RequestSpec, depth: number): string {
  const base = documentBase(spec.source);
  if (spec.fragment) return fragmentUrl(spec.url, base, depth);

  const parsed = new URL(spec.url, base ?? "http://localhost");
  return parsed.pathname + parsed.search + parsed.hash;
}

async function fetchWithTimeout(url: string, fragment: boolean, depth: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeout);

  try {
    return await config.fetch(url, {
      signal: controller.signal,
      headers: requestHeaders(fragment, depth),
    });
  } finally {
    clearTimeout(timer);
  }
}

function documentBase(el: Element): string | undefined {
  return el.ownerDocument.defaultView?.location.href;
}

/** Hands the navigation back to the browser, which is the whole fallback. */
function navigate(source: Element, url: string): void {
  source.ownerDocument.defaultView?.location?.assign(url);
}
