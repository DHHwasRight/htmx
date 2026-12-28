import { config, fragmentUrl, negotiatesDepth, requestHeaders } from "./config.ts";
import { dispatch } from "./events.ts";
import * as history from "./history.ts";
import { defaultBoostTarget } from "./history.ts";
import { mergeScripts, mergeStyles, responseBase, tracksChanged, wholeDocument } from "./head.ts";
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

  // The last request to a target wins: an older one still on its way is
  // aborted, so a slow answer cannot land on top of a newer one.
  const controller = new AbortController();
  CURRENT.get(spec.target)?.abort(SUPERSEDED);
  CURRENT.set(spec.target, controller);
  const live = () => CURRENT.get(spec.target) === controller;

  try {
    // A hover long enough to have started a prefetch turns the click into a
    // swap with nothing to wait for.
    const prefetched = await take(url)?.catch(() => null);
    if (!live()) return;
    if (prefetched !== null && prefetched !== undefined) {
      await apply(spec, prefetched, absolute(spec, url), depth, live);
      return;
    }

    const response = await fetchWithTimeout(url, spec.fragment, depth, controller);
    if (!live()) return;

    if (!response.ok) {
      dispatch(spec.source, "dp:responseError", { spec, response });
      if (spec.boosted) navigate(spec.source, spec.url);
      return;
    }

    const html = await response.text();
    if (!live()) return;
    await apply(spec, html, response.url || absolute(spec, url), depth, live);
  } catch (error) {
    // A superseded request was answered by the newer one: not an error,
    // and no reason to leave the page.
    if (!live()) return;
    dispatch(spec.source, "dp:sendError", { spec, error });
    if (spec.boosted) navigate(spec.source, spec.url);
  } finally {
    if (live()) CURRENT.delete(spec.target);
    indicator?.classList.remove(config.requestClass);
    dispatch(spec.source, "dp:afterRequest", { spec });
  }
}

/** The request in flight for each target. */
const CURRENT = new WeakMap<Element, AbortController>();

/** The reason a request is aborted when a newer one takes its target. */
const SUPERSEDED = new Error("dp-swap: a newer request took this target");

/**
 * Swaps `html`, the response from `responseUrl`, into the page.
 *
 * A navigation whose response is a whole document also merges its
 * `<head>`: its stylesheets go in before the swap, which waits for them,
 * and its scripts after it. `dp:headLoaded` fires once those scripts have
 * run. A request that is not a navigation, and a fragment, leave the head
 * alone.
 */
async function apply(
  spec: RequestSpec,
  html: string,
  responseUrl: string,
  depth = 1,
  live: () => boolean = () => true,
): Promise<void> {
  const doc = spec.target.ownerDocument;

  const whole = wholeDocument(doc, html);
  const head = whole && isNavigation(spec) ? whole.head : null;
  const base = head ? responseBase(head, responseUrl) : responseUrl;

  // A new version of a tracked file means a new version of the
  // application: load the page in full rather than run both.
  if (head && tracksChanged(doc, head, base)) {
    navigate(spec.source, spec.url);
    return;
  }

  const parsed = parseFragment(doc, html, whole);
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

  if (head) await mergeStyles(doc, head, base);
  // The stylesheets took time, and a newer request may have started.
  if (!live()) return;
  swapInto(target, content, spec.swap);
  dispatch(root, "dp:afterSwap", { spec });

  settle(target, spec.swap);
  dispatch(root, "dp:afterSettle", { spec });

  // A boosted link pushed before it fetched. A declared request pushes once
  // its content is on the page, so a failed or cancelled one leaves the URL.
  if (!spec.boosted && spec.pushUrl !== null) pushDeclared(spec);

  // Not awaited: the request is over, and a slow script must not hold the
  // indicator. The event says when the new page's code has run.
  if (head) {
    void mergeScripts(doc, head, base).then(() =>
      dispatch(doc.documentElement, "dp:headLoaded", { spec }),
    );
  }
}

/**
 * Pushes a declared request's URL, with what back needs to repeat it: the
 * target by its id and the `dp-select`. A target without an id cannot be
 * found again, so back then replays the URL as a boosted navigation does,
 * into the default boost target.
 */
function pushDeclared(spec: RequestSpec): void {
  const doc = spec.target.ownerDocument;
  const entry = spec.target.id
    ? { target: `#${spec.target.id}`, select: spec.select }
    : { target: defaultBoostTarget(doc), select: null };
  history.push(doc, spec.pushUrl!, entry);
}

/** A request that goes to a page: a boosted link, a history step, a push. */
function isNavigation(spec: RequestSpec): boolean {
  return spec.boosted || spec.pushUrl !== null;
}

/** `url`, as fetched, made absolute: the URL a response came from. */
function absolute(spec: RequestSpec, url: string): string {
  return new URL(url, documentBase(spec.source) ?? "http://localhost/").href;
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

async function fetchWithTimeout(
  url: string,
  fragment: boolean,
  depth: number,
  controller: AbortController,
): Promise<Response> {
  const timer = setTimeout(() => controller.abort(new Error("dp-swap: timed out")), config.timeout);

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
