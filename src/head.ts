import { config } from "./config.ts";
import { dispatch } from "./events.ts";

/**
 * The response's `<head>`, merged into the live one on a navigation.
 *
 * A swap replaces part of the body and keeps the `<head>`. A page whose
 * response names a stylesheet or a script the current page does not load
 * would then render without its styles and run without its code, although
 * a full load of the same URL has both. So when a navigation's response is
 * a whole document, the files of its `<head>` that the live document lacks
 * are added, and its `<title>` is taken.
 *
 * Only a navigation does this: a boosted link, a history step, or a
 * request that pushes its URL. A widget that fetches a page and selects a
 * part of it, or appends to a list, did not go to that page.
 *
 * Only files are added: `<link rel="stylesheet" href>` and `<script src>`,
 * from the live page's origin or from `config.headOrigins`. Inline
 * `<script>` and `<style>` are never copied, nor is an attribute that
 * carries code (`onload`) or the response's `nonce`. Code that the browser
 * did not see in the first response would need its own entry in a
 * Content-Security-Policy, and a policy that allows it by hash or nonce was
 * computed for the first page, not for this one. A copy carries the live
 * page's nonce, which is the one the live policy holds.
 *
 * Nothing is removed. A script cannot be unloaded, and a stylesheet another
 * script added must not disappear because a swap did not name it. A file
 * marked `data-dp-track="reload"` that changed forces a full load instead,
 * so a new version of the application never runs next to the old one. This
 * is what Turbo does with a page's assets.
 */

const SHEET = 'link[rel~="stylesheet"][href]';
const SCRIPT = "script[src]";
const TRACKED = '[data-dp-track="reload"]';

/** Attributes a copy keeps. None of them carries code. */
const SHEET_ATTRIBUTES = [
  "rel",
  "media",
  "type",
  "title",
  "crossorigin",
  "integrity",
  "referrerpolicy",
  "fetchpriority",
  "blocking",
  "data-dp-track",
];
const SCRIPT_ATTRIBUTES = [
  "type",
  "nomodule",
  "crossorigin",
  "integrity",
  "referrerpolicy",
  "fetchpriority",
  "blocking",
  "data-dp-track",
];

/**
 * The nonce of the script that loaded this library, read while it runs.
 * A browser hides a nonce from `getAttribute` once the page has loaded, and
 * `currentScript` is only set during that first run.
 */
const BOOT_NONCE = (globalThis.document?.currentScript as HTMLScriptElement | null)?.nonce || null;

/**
 * `html` parsed as a document when it is one, or null for a fragment.
 *
 * A document is told by how it starts: a doctype, `<html>` or `<head>`,
 * after any comments. A `<head>` further in is text inside a script, a
 * template or a comment of a fragment, and says nothing.
 */
export function wholeDocument(doc: Document, html: string): Document | null {
  const start = html.replace(/^(?:\s|﻿|<!--[\s\S]*?-->)*/, "");
  if (!/^(?:<!doctype\s|<html[\s>]|<head[\s>])/i.test(start)) return null;
  const Parser = doc.defaultView?.DOMParser ?? globalThis.DOMParser;
  if (typeof Parser !== "function") return null;
  return new Parser().parseFromString(html, "text/html");
}

/** The `<head>` of `html` when it is a whole document, or null. */
export function responseHead(doc: Document, html: string): HTMLHeadElement | null {
  return wholeDocument(doc, html)?.head ?? null;
}

/**
 * The URL relative URLs of `head` resolve against: its `<base href>`,
 * itself resolved against `url`, the URL the response came from.
 */
export function responseBase(head: HTMLHeadElement, url: string): string {
  const base = head.querySelector("base[href]")?.getAttribute("href");
  return resolve(base ?? null, url) ?? url;
}

/**
 * True when the files marked `data-dp-track="reload"` differ between the
 * live head and `head`. The caller then loads the page in full.
 */
export function tracksChanged(doc: Document, head: HTMLHeadElement, base: string): boolean {
  const live = tracked(doc.head, liveBase(doc));
  const next = tracked(head, base);
  return live.size !== next.size || [...next].some((url) => !live.has(url));
}

/**
 * Adds the stylesheets of `head` that `doc` does not link yet, and resolves
 * once each has loaded or failed, or after `config.styleTimeout`.
 *
 * Run before the swap, and wait for it, so the new content does not render
 * unstyled. A new sheet goes before the next sheet of the response that the
 * live page already links, which is where a full load puts it.
 */
export function mergeStyles(doc: Document, head: HTMLHeadElement, base: string): Promise<void> {
  const present = live(doc, SHEET, "href");
  const sheets = files(doc, head, SHEET, "href", base);
  const added: Element[] = [];

  sheets.forEach(({ source, url }, i) => {
    if (present.has(url)) return;
    const fresh = copy(doc, source, "link", "href", url, SHEET_ATTRIBUTES);
    const next = sheets.slice(i + 1).find((later) => present.has(later.url));
    const anchor = next ? present.get(next.url)! : null;
    doc.head.insertBefore(fresh, anchor?.parentNode === doc.head ? anchor : null);
    present.set(url, fresh);
    added.push(fresh);
  });

  if (added.length === 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, config.styleTimeout);
    void Promise.all(added.map((el) => settled(doc, el, url(el, "href")))).then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/**
 * Adds the scripts of `head` that `doc` does not load yet, in order, and
 * takes the response's `<title>`. Resolves once each script has loaded or
 * failed.
 *
 * Run after the swap, so a script that looks for its markup finds it. A
 * script element made with `createElement` runs when it is inserted; one
 * parsed out of the response would not. `async = false` keeps the order
 * the response gave them, as `defer` does on a full load, unless the
 * response asked for `async`.
 */
export function mergeScripts(doc: Document, head: HTMLHeadElement, base: string): Promise<void> {
  const present = live(doc, SCRIPT, "src");
  const added: Element[] = [];

  for (const { source, url } of files(doc, head, SCRIPT, "src", base)) {
    if (present.has(url)) continue;
    const fresh = copy(doc, source, "script", "src", url, SCRIPT_ATTRIBUTES) as HTMLScriptElement;
    fresh.async = source.hasAttribute("async");
    doc.head.appendChild(fresh);
    present.set(url, fresh);
    added.push(fresh);
  }

  const title = head.querySelector("title");
  if (title) doc.title = title.textContent ?? "";

  return Promise.all(added.map((el) => settled(doc, el, url(el, "src")))).then(() => undefined);
}

// --- Helpers -----------------------------------------------------------

interface File {
  source: Element;
  url: string;
}

/**
 * The files of `head` matching `selector` that may be merged: resolved
 * against the response's base, from an allowed origin.
 */
function files(doc: Document, head: HTMLHeadElement, selector: string, attribute: string, base: string): File[] {
  const allowed = new Set([origin(liveBase(doc)), ...config.headOrigins]);
  const found: File[] = [];
  for (const source of Array.from(head.querySelectorAll(selector))) {
    const url = resolve(source.getAttribute(attribute), base);
    if (url && allowed.has(origin(url))) found.push({ source, url });
  }
  return found;
}

/** The elements of the live document matching `selector`, by absolute URL. */
function live(doc: Document, selector: string, attribute: string): Map<string, Element> {
  const base = liveBase(doc);
  const found = new Map<string, Element>();
  for (const el of Array.from(doc.querySelectorAll(selector))) {
    const url = resolve(el.getAttribute(attribute), base);
    if (url && !found.has(url)) found.set(url, el);
  }
  return found;
}

function tracked(root: ParentNode, base: string): Set<string> {
  const found = new Set<string>();
  for (const el of Array.from(root.querySelectorAll(TRACKED))) {
    const url = resolve(el.getAttribute("src") ?? el.getAttribute("href"), base);
    if (url) found.add(url);
  }
  return found;
}

/**
 * The live document's base: `baseURI` honours its `<base>`. `location` is
 * absent in a test DOM.
 */
function liveBase(doc: Document): string {
  return doc.baseURI || doc.defaultView?.location?.href || "http://localhost/";
}

function resolve(value: string | null, base: string): string | null {
  if (!value) return null;
  try {
    return new URL(value, base).href;
  } catch {
    return null;
  }
}

function origin(url: string): string {
  return new URL(url).origin;
}

function url(el: Element, attribute: string): string {
  return el.getAttribute(attribute) ?? "";
}

/**
 * A new element of the live document: the allowed attributes of `source`,
 * the URL written absolute, and the live page's nonce.
 */
function copy(
  doc: Document,
  source: Element,
  tag: string,
  attribute: string,
  url: string,
  allowed: readonly string[],
): Element {
  const el = doc.createElement(tag);
  for (const name of allowed) {
    const value = source.getAttribute(name);
    if (value !== null) el.setAttribute(name, value);
  }
  el.setAttribute(attribute, url);
  const nonce = liveNonce(doc);
  if (nonce) el.setAttribute("nonce", nonce);
  return el;
}

/**
 * The nonce the live page's policy holds: the one this library ran with,
 * or the one an element of the live page carries. Never the response's,
 * which belongs to a policy the browser is not enforcing.
 */
function liveNonce(doc: Document): string | null {
  if (BOOT_NONCE) return BOOT_NONCE;
  const el = doc.querySelector("script[nonce], link[nonce], style[nonce]") as HTMLElement | null;
  return el ? el.nonce || el.getAttribute("nonce") || null : null;
}

/**
 * Resolves when `el` loads or fails. A failed file is removed, so the next
 * navigation that names it tries again, and `dp:headError` reports it.
 */
function settled(doc: Document, el: Element, url: string): Promise<void> {
  return new Promise((resolve) => {
    el.addEventListener("load", () => resolve(), { once: true });
    el.addEventListener(
      "error",
      () => {
        el.remove();
        dispatch(doc.documentElement, "dp:headError", { url, element: el });
        resolve();
      },
      { once: true },
    );
  });
}
