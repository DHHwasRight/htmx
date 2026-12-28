import { attr, hasAttr, inherited, parseSwap, parseTrigger, resolveTarget } from "./attrs.ts";
import { config } from "./config.ts";
import * as history from "./history.ts";
import { defaultBoostTarget } from "./history.ts";
import { prefetch } from "./prefetch.ts";
import { perform } from "./request.ts";
import { sharedLayerDepth } from "./swap.ts";
import type { RequestSpec } from "./types.ts";

const BOUND = new WeakSet<Element>();

/**
 * Binds every element in the subtree that declares a request, plus boosted
 * links. Safe to call repeatedly: elements already bound are skipped, which is
 * what lets swapped-in content be processed without rebinding the page.
 */
export function process(root: ParentNode): void {
  for (const el of Array.from(root.querySelectorAll("[dp-get]"))) {
    bindRequest(el);
  }
  if (isElement(root) && hasAttr(root, "get")) bindRequest(root);

  for (const el of Array.from(root.querySelectorAll("[dp-boost]"))) {
    bindBoost(el);
  }
  if (isElement(root) && hasAttr(root, "boost")) bindBoost(root);
}

function isElement(node: ParentNode): node is Element {
  return "getAttribute" in node;
}

// --- Declared requests -------------------------------------------------

function bindRequest(el: Element): void {
  if (BOUND.has(el)) return;
  BOUND.add(el);

  const trigger = parseTrigger(attr(el, "trigger"), el);
  const fire = (event: Event) => {
    if (trigger.changed && !valueChanged(el)) return;

    const spec = specFor(el, event);
    if (spec) void perform(spec);
  };

  // `delay:` is a debounce, as in htmx: a new event restarts the wait, and
  // only the last one fires. The request, and `changed`, are read when the
  // wait ends, so a form sends the fields it holds then, once.
  let pending: ReturnType<typeof setTimeout> | undefined;
  const listener = throttled(trigger.throttle, (event: Event) => {
    if (isNavigational(el)) event.preventDefault();

    if (trigger.delay <= 0) {
      fire(event);
      return;
    }
    clearTimeout(pending);
    pending = setTimeout(() => {
      pending = undefined;
      fire(event);
    }, trigger.delay);
  });

  if (trigger.event === "load") {
    listener(new Event("load"));
    return;
  }

  if (trigger.event === "revealed") {
    observe(el, listener);
    return;
  }

  const source = trigger.from
    ? (el.ownerDocument.querySelector(trigger.from) ?? el)
    : el;

  source.addEventListener(trigger.event, listener, { once: trigger.once });
}

function specFor(el: Element, event?: Event): RequestSpec | null {
  const url = requestUrl(el, event);
  if (!url) return null;

  const target = resolveTarget(el, inherited(el, "target"));
  if (!target) return null;

  const push = inherited(el, "push-url");

  return {
    source: el,
    url,
    target,
    swap: parseSwap(inherited(el, "swap")),
    select: inherited(el, "select"),
    pushUrl: push === "true" ? url : push === "false" || push === null ? null : push,
    indicator: resolveTarget(el, inherited(el, "indicator")),
    boosted: false,
    // A declared request fetches what it names. `dp-fragment` opts into the
    // prerendered-fragment mapping for the case where a static page wants
    // another page's content without hard-coding the suffix.
    fragment: inherited(el, "fragment") !== null,
  };
}

/**
 * The URL a declared request fetches. On a `<form>` it is the URL the form
 * would load with no script: the fields replace the query of `dp-get` (or of
 * the form's `action`, or of the current page when both are empty), the hash
 * stays, and the button that submitted it adds its own name and value.
 */
function requestUrl(el: Element, event?: Event): string | null {
  const declared = attr(el, "get");
  if (!isForm(el)) return declared || null;

  const here = el.ownerDocument.defaultView?.location?.href ?? "http://localhost/";
  const parsed = new URL(declared || el.getAttribute("action") || here, here);
  parsed.search = formQuery(el, submitterOf(event));
  // Same origin: a path, as the attribute usually is.
  return parsed.origin === new URL(here).origin
    ? parsed.pathname + parsed.search + parsed.hash
    : parsed.href;
}

function isForm(el: Element): boolean {
  return el.tagName.toLowerCase() === "form";
}

function submitterOf(event?: Event): Element | null {
  const submitter = (event as SubmitEvent | undefined)?.submitter;
  return submitter && typeof submitter === "object" ? submitter : null;
}

const UNSENT_TYPES = new Set(["file", "submit", "button", "reset", "image"]);

/**
 * The form's fields as a query string, in document order, as a browser
 * builds them for a GET: named, enabled fields only; a box or a radio only
 * when checked; each selected option of a select; no file. A submit button
 * counts only when it is the one that submitted the form.
 *
 * Collected by hand rather than through `FormData`, which needs a form the
 * platform built and is absent from some DOMs.
 */
export function formQuery(form: Element, submitter: Element | null = null): string {
  const params = new URLSearchParams();
  // `elements` also holds the fields outside the form that name it with
  // `form=`. A DOM without it gets the descendants.
  const owned = (form as HTMLFormElement).elements;
  const fields = owned
    ? Array.from(owned)
    : Array.from(form.querySelectorAll("input, select, textarea, button"));

  for (const field of fields as HTMLInputElement[]) {
    const name = field.getAttribute("name");
    if (!name || field.hasAttribute("disabled") || field.closest("fieldset[disabled]")) continue;

    const tag = field.tagName.toLowerCase();
    const type = (field.getAttribute("type") ?? (tag === "button" ? "submit" : "text")).toLowerCase();

    if (tag === "button" || (tag === "input" && UNSENT_TYPES.has(type))) {
      if (field === submitter) params.append(name, field.getAttribute("value") ?? "");
      continue;
    }
    if (tag === "select") {
      for (const option of Array.from(field.querySelectorAll("option")) as HTMLOptionElement[]) {
        if (option.selected ?? option.hasAttribute("selected")) params.append(name, option.value);
      }
      continue;
    }
    if (type === "checkbox" || type === "radio") {
      if (field.checked ?? field.hasAttribute("checked")) params.append(name, field.getAttribute("value") ?? "on");
      continue;
    }
    params.append(name, field.value ?? "");
  }
  return params.toString();
}

// --- Boosted navigation ------------------------------------------------

/**
 * Turns ordinary links inside the element into partial navigations. The link
 * keeps its href, so without JavaScript - and for a crawler - it is still a
 * plain link to a complete page.
 */
function bindBoost(el: Element): void {
  if (BOUND.has(el)) return;
  BOUND.add(el);

  bindPrefetch(el);

  el.addEventListener("click", (event) => {
    const link = boostableLink(event);
    if (!link) return;

    event.preventDefault();

    const targetSelector = inherited(link, "target") ?? config.defaultBoostTarget;
    const target = resolveTarget(link, targetSelector);
    if (!target) return;

    const select = inherited(link, "select");
    const url = link.getAttribute("href") ?? "";

    history.push(link.ownerDocument, url, { target: targetSelector, select });

    void perform({
      source: link,
      url,
      target,
      swap: parseSwap(inherited(link, "swap") ?? "innerHTML"),
      select,
      pushUrl: url,
      indicator: resolveTarget(link, inherited(link, "indicator")),
      boosted: true,
      fragment: true,
    });
  });
}

/**
 * The link a click should boost, or null to let the browser handle it.
 *
 * The event is inspected by shape rather than by `instanceof MouseEvent`, so
 * the library does not depend on constructors that a given DOM implementation
 * may not expose.
 */
function boostableLink(event: Event): HTMLAnchorElement | null {
  if (event.defaultPrevented) return null;

  const mouse = event as MouseEvent;
  if (typeof mouse.button === "number" && mouse.button !== 0) return null;
  if (mouse.metaKey || mouse.ctrlKey || mouse.shiftKey || mouse.altKey) return null;

  const link = (event.target as Element | null)?.closest("a");
  if (!link || link.tagName.toLowerCase() !== "a") return null;

  const href = link.getAttribute("href");
  if (!href || href.startsWith("#")) return null;
  if (link.hasAttribute("download")) return null;

  const linkTarget = link.getAttribute("target");
  if (linkTarget && linkTarget !== "_self") return null;
  if (attr(link, "boost") === "false") return null;

  const view = link.ownerDocument.defaultView;
  if (view && new URL(href, view.location.href).origin !== view.location.origin) return null;

  return link;
}

/**
 * Starts fetching a page while the pointer is still on its way to the click.
 * The intent is usually a good few hundred milliseconds ahead of the event,
 * which is long enough for a static fragment to have arrived.
 *
 * Opt in with `dp-prefetch` on the boosted container or a single link;
 * `dp-prefetch="false"` opts a link back out.
 */
function bindPrefetch(el: Element): void {
  const start = (event: Event) => {
    const link = boostableLink(event) ?? closestLink(event);
    if (!link) return;
    // Presence is the opt-in, so `dp-prefetch` alone enables it. `inherited`
    // returns the nearest declaration, which lets a link opt back out of a
    // container that opted in.
    const setting = inherited(link, "prefetch");
    if (setting === null || setting === "false") return;

    const href = link.getAttribute("href");
    if (!href) return;
    const doc = link.ownerDocument;
    prefetch(href, doc.defaultView?.location?.href, sharedLayerDepth(doc, href));
  };

  el.addEventListener("pointerenter", start, { capture: true });
  el.addEventListener("focusin", start);
  el.addEventListener("touchstart", start, { passive: true });
}

/** The link under an event, whether or not the event is a boostable click. */
function closestLink(event: Event): HTMLAnchorElement | null {
  const link = (event.target as Element | null)?.closest("a");
  if (!link || link.tagName.toLowerCase() !== "a") return null;

  const href = link.getAttribute("href");
  if (!href || href.startsWith("#") || href.includes("://")) return null;

  return link as HTMLAnchorElement;
}

/** Restores a swap when the user navigates back or forward. */
export function bindHistory(doc: Document): void {
  const view = doc.defaultView;
  if (!view) return;

  // The entry the page loaded on carries no state, because nothing pushed it.
  // Going back to it therefore found nothing to replay and left the previous
  // page's content on screen under the restored URL. Stamping it on bind gives
  // the first page somewhere to return to.
  if (!history.read(view.history?.state)) {
    history.replace(doc, view.location.pathname + view.location.search, {
      target: defaultBoostTarget(doc),
      select: null,
    });
  }

  view.addEventListener("popstate", (event) => {
    const entry = history.read((event as PopStateEvent).state);
    if (!entry) return;

    const target = doc.querySelector(entry.target);
    if (!target) return;

    void perform({
      source: doc.documentElement,
      url: view.location.pathname + view.location.search,
      target,
      swap: { style: "innerHTML", scroll: "top", delay: 0 },
      select: entry.select,
      pushUrl: null,
      indicator: null,
      boosted: true,
      fragment: true,
    });
  });
}

// --- Helpers -----------------------------------------------------------

function isNavigational(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  return tag === "a" || tag === "form" || tag === "button";
}

const LAST_VALUE = new WeakMap<Element, string>();

function valueChanged(el: Element): boolean {
  // A form has no value of its own: what it would send stands for one.
  const value = isForm(el) ? formQuery(el) : ((el as HTMLInputElement).value ?? "");
  if (LAST_VALUE.get(el) === value) return false;

  LAST_VALUE.set(el, value);
  return true;
}

function throttled(ms: number, fn: (event: Event) => void): (event: Event) => void {
  if (ms <= 0) return fn;

  let last = 0;
  return (event: Event) => {
    const now = Date.now();
    if (now - last < ms) return;

    last = now;
    fn(event);
  };
}

function observe(el: Element, listener: (event: Event) => void): void {
  const view = el.ownerDocument.defaultView;
  if (!view || typeof view.IntersectionObserver !== "function") {
    listener(new Event("revealed"));
    return;
  }

  const observer = new view.IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;

      observer.disconnect();
      listener(new Event("revealed"));
    }
  });
  observer.observe(el);
}
