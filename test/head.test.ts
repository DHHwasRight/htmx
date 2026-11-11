import assert from "node:assert/strict";
import { test } from "node:test";
import { configure } from "../src/config.ts";
import { process } from "../src/process.ts";
import { click, flush, harness } from "./helpers.ts";

/** A whole document, as a server-rendered page answers a swap. */
function page(head: string, body: string): string {
  return `<!DOCTYPE html><html><head>${head}</head><body>${body}</body></html>`;
}

const LIVE = `<div dp-boost><a id="go" href="/invoices">Invoices</a></div>
  <main dp-layout="admin"><p>home</p></main>`;

function live(responses: Record<string, string>) {
  configure({ fragmentMode: "header" });
  const h = harness(LIVE, responses);
  // The live page's own head: one sheet and one script it already loads.
  h.doc.head.innerHTML = `<title>Home</title>
    <link rel="stylesheet" href="/theme.css">
    <script src="/everywhere.js" defer></script>`;
  process(h.doc);
  return h;
}

function heads(doc: Document, selector: string, attribute: string): string[] {
  return Array.from(doc.head.querySelectorAll(selector)).map((el) => el.getAttribute(attribute) ?? "");
}

test("a whole document adds the stylesheets and scripts the live head lacks", async () => {
  const { doc } = live({
    "/invoices": page(
      `<title>Invoices</title>
       <link rel="stylesheet" href="/theme.css">
       <link rel="stylesheet" href="/invoices.css">
       <script src="/everywhere.js" defer></script>
       <script src="/invoices.js" defer></script>`,
      `<main dp-layout="admin"><h1>Invoices</h1></main>`,
    ),
  });

  click(doc.querySelector("#go")!);
  await flush();

  assert.equal(doc.querySelector("main")!.innerHTML, "<h1>Invoices</h1>");
  // Each file once, the new ones after the old ones.
  assert.deepEqual(heads(doc, 'link[rel="stylesheet"]', "href"), ["/theme.css", "/invoices.css"]);
  assert.deepEqual(heads(doc, "script[src]", "src"), ["/everywhere.js", "/invoices.js"]);
  assert.equal(doc.title, "Invoices");
});

test("a second swap to the same page adds nothing twice", async () => {
  const response = page(
    `<link rel="stylesheet" href="http://test.local/invoices.css"><script src="/invoices.js"></script>`,
    `<main dp-layout="admin"><h1>Invoices</h1></main>`,
  );
  const { doc } = live({ "/invoices": response });

  click(doc.querySelector("#go")!);
  await flush();
  // The swapped page has no link of its own; boost the first one again.
  click(doc.querySelector("#go")!);
  await flush();

  // `/invoices.css` and its absolute spelling are one file.
  assert.deepEqual(heads(doc, 'link[rel="stylesheet"]', "href"), [
    "/theme.css",
    "http://test.local/invoices.css",
  ]);
  assert.deepEqual(heads(doc, "script[src]", "src"), ["/everywhere.js", "/invoices.js"]);
});

test("inline code and inline styles are never copied", async () => {
  const { doc } = live({
    "/invoices": page(
      `<style>body { color: red }</style>
       <script>window.injected = true</script>
       <script type="module" src="/invoices.mjs"></script>`,
      `<main dp-layout="admin"><h1>Invoices</h1></main>`,
    ),
  });

  click(doc.querySelector("#go")!);
  await flush();

  assert.equal(doc.head.querySelectorAll("style").length, 0);
  const scripts = Array.from(doc.head.querySelectorAll("script"));
  assert.ok(scripts.every((s) => s.hasAttribute("src")), "only files");
  // Every attribute rides along: a module stays a module.
  const added = doc.head.querySelector('script[src="/invoices.mjs"]')!;
  assert.equal(added.getAttribute("type"), "module");
});

test("a script is added after the swap, so it finds its markup", async () => {
  const { doc } = live({
    "/invoices": page(`<script src="/invoices.js"></script>`, `<main dp-layout="admin"><h1 id="new">Invoices</h1></main>`),
  });
  const seen: boolean[] = [];
  const append = doc.head.appendChild.bind(doc.head);
  doc.head.appendChild = ((node: Node) => {
    seen.push(doc.querySelector("#new") !== null);
    return append(node);
  }) as typeof doc.head.appendChild;

  click(doc.querySelector("#go")!);
  await flush();

  assert.deepEqual(seen, [true]);
});

test("a fragment leaves the head alone", async () => {
  const { doc } = live({ "/invoices": `<main dp-layout="admin"><h1>Invoices</h1></main>` });

  click(doc.querySelector("#go")!);
  await flush();

  assert.equal(doc.querySelector("main")!.innerHTML, "<h1>Invoices</h1>");
  assert.deepEqual(heads(doc, "script[src]", "src"), ["/everywhere.js"]);
  assert.equal(doc.title, "Home");
});
