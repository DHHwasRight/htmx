/**
 * The response's `<head>`, merged into the live one.
 *
 * A swap replaces part of the body and keeps the `<head>`. A page whose
 * response names a stylesheet or a script the current page does not load
 * would then render without its styles and run without its code, although
 * a full load of the same URL has both. So when a response is a whole
 * document, the assets of its `<head>` that the live document lacks are
 * added, and its `<title>` is taken.
 *
 * Only files are added: `<link rel="stylesheet" href>` and
 * `<script src>`. Inline `<script>` and `<style>` are never copied. Code
 * that the browser did not see in the first response would need its own
 * entry in a Content-Security-Policy, and a policy that allows it by hash
 * or nonce was computed for the first page, not for this one.
 *
 * Nothing is removed. A script cannot be unloaded, and a stylesheet another
 * script added must not disappear because a swap did not name it. This is
 * what Turbo does with a page's assets.
 */

/**
 * The `<head>` of `html` when it is a whole document, or null for a
 * fragment. A fragment has no head to merge, and parsing one as a document
 * would invent an empty head that says nothing.
 */
export function responseHead(doc: Document, html: string): HTMLHeadElement | null {
  if (!/<head[\s>]/i.test(html)) return null;
  const Parser = doc.defaultView?.DOMParser ?? globalThis.DOMParser;
  if (typeof Parser !== "function") return null;
  return new Parser().parseFromString(html, "text/html").head;
}

/**
 * Adds the stylesheets of `head` that `doc` does not link yet, in order.
 *
 * Run before the swap, so the new content does not render unstyled.
 */
export function mergeStyles(doc: Document, head: HTMLHeadElement): void {
  const present = urls(doc, 'link[rel~="stylesheet"][href]', "href");
  for (const link of Array.from(head.querySelectorAll('link[rel~="stylesheet"][href]'))) {
    const url = absolute(doc, link.getAttribute("href"));
    if (!url || present.has(url)) continue;
    present.add(url);
    doc.head.appendChild(copy(doc, link, "link"));
  }
}

/**
 * Adds the scripts of `head` that `doc` does not load yet, in order, and
 * takes the response's `<title>`.
 *
 * Run after the swap, so a script that looks for its markup finds it. A
 * script element made with `createElement` runs when it is inserted; one
 * parsed out of the response would not. `async = false` keeps the order
 * the response gave them, as `defer` does on a full load.
 */
export function mergeScripts(doc: Document, head: HTMLHeadElement): void {
  const present = urls(doc, "script[src]", "src");
  for (const script of Array.from(head.querySelectorAll("script[src]"))) {
    const url = absolute(doc, script.getAttribute("src"));
    if (!url || present.has(url)) continue;
    present.add(url);
    const fresh = copy(doc, script, "script") as HTMLScriptElement;
    fresh.async = false;
    doc.head.appendChild(fresh);
  }

  const title = head.querySelector("title")?.textContent;
  if (title) doc.title = title;
}

/** The absolute URLs `attribute` names on every element matching `selector`. */
function urls(doc: Document, selector: string, attribute: string): Set<string> {
  const found = new Set<string>();
  for (const el of Array.from(doc.querySelectorAll(selector))) {
    const url = absolute(doc, el.getAttribute(attribute));
    if (url) found.add(url);
  }
  return found;
}

/**
 * `value` resolved against the document, so `/a.js` and
 * `https://host/a.js` are one file. `location` is absent in a test DOM.
 */
function absolute(doc: Document, value: string | null): string | null {
  if (!value) return null;
  try {
    return new URL(value, doc.defaultView?.location?.href ?? "http://localhost").href;
  } catch {
    return null;
  }
}

/** A new element of the live document with every attribute of `source`. */
function copy(doc: Document, source: Element, tag: string): Element {
  const el = doc.createElement(tag);
  for (const { name, value } of Array.from(source.attributes)) {
    el.setAttribute(name, value);
  }
  return el;
}
