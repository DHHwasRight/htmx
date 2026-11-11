import assert from "node:assert/strict";
import { test } from "node:test";
import { configure } from "../src/config.ts";
import { responseHead } from "../src/head.ts";
import { swapping } from "../src/index.ts";
import { process } from "../src/process.ts";
import { click, flush, harness } from "./helpers.ts";

/** A whole document, as a server-rendered page answers a swap. */
function page(head: string, body: string): string {
  return `<!DOCTYPE html><html><head>${head}</head><body>${body}</body></html>`;
}

const LIVE = `<div dp-boost><a id="go" href="/invoices">Invoices</a></div>
  <main dp-layout="admin"><p>home</p></main>`;

const LIVE_HEAD = `<title>Home</title>
    <link rel="stylesheet" href="/theme.css">
    <script src="/everywhere.js" defer></script>`;

const DEFAULTS = { headOrigins: [] as string[], styleTimeout: 20 };

function live(responses: Record<string, string>, body = LIVE, head = LIVE_HEAD) {
  configure({ fragmentMode: "header", ...DEFAULTS });
  const h = harness(body, responses);
  // The live page's own head: one sheet and one script it already loads.
  h.doc.head.innerHTML = head;
  process(h.doc);
  return h;
}

function heads(doc: Document, selector: string, attribute: string): string[] {
  return Array.from(doc.head.querySelectorAll(selector)).map((el) => el.getAttribute(attribute) ?? "");
}

/** Clicks `selector` and waits for the swap to settle, or gives up. */
function go(doc: Document, selector = "#go", limit = 300): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      doc.removeEventListener("dp:afterSettle", done);
      resolve();
    };
    const timer = setTimeout(done, limit);
    doc.addEventListener("dp:afterSettle", done);
    click(doc.querySelector(selector)!);
  });
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function fire(el: Element, name: "load" | "error"): void {
  el.dispatchEvent(new (el.ownerDocument.defaultView!.Event)(name));
}

const ABS = "http://test.local";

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

  await go(doc);

  assert.equal(doc.querySelector("main")!.innerHTML, "<h1>Invoices</h1>");
  // Each file once, the new ones after the old ones, written absolute.
  assert.deepEqual(heads(doc, 'link[rel="stylesheet"]', "href"), ["/theme.css", `${ABS}/invoices.css`]);
  assert.deepEqual(heads(doc, "script[src]", "src"), ["/everywhere.js", `${ABS}/invoices.js`]);
  assert.equal(doc.title, "Invoices");
});

test("a file spelled relative on one side and absolute on the other is one file", async () => {
  // The live head says `/theme.css` and `/everywhere.js`; the response
  // spells the same files absolute, and `/invoices.js` relative.
  const response = page(
    `<link rel="stylesheet" href="${ABS}/theme.css">
     <script src="${ABS}/everywhere.js"></script>
     <script src="invoices.js"></script>`,
    `<main dp-layout="admin"><h1>Invoices</h1></main>`,
  );
  const { doc } = live({ "/invoices": response });

  await go(doc);
  // Twice: the second response names what the first added, spelled
  // relative where the copy is absolute.
  await go(doc);

  assert.deepEqual(heads(doc, 'link[rel="stylesheet"]', "href"), ["/theme.css"]);
  assert.deepEqual(heads(doc, "script[src]", "src"), ["/everywhere.js", `${ABS}/invoices.js`]);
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

  await go(doc);

  assert.equal(doc.head.querySelectorAll("style").length, 0);
  const scripts = Array.from(doc.head.querySelectorAll("script"));
  assert.ok(scripts.every((s) => s.hasAttribute("src")), "only files");
  // A module stays a module.
  const added = doc.head.querySelector(`script[src$="/invoices.mjs"]`)!;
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

  await go(doc);
  await flush();

  assert.deepEqual(seen, [true]);
});

test("a fragment leaves the head alone", async () => {
  const { doc } = live({ "/invoices": `<main dp-layout="admin"><h1>Invoices</h1></main>` });

  await go(doc);

  assert.equal(doc.querySelector("main")!.innerHTML, "<h1>Invoices</h1>");
  assert.deepEqual(heads(doc, "script[src]", "src"), ["/everywhere.js"]);
  assert.equal(doc.title, "Home");
});

// --- The response's head never lands in the body ------------------------

test("the response's head stays out of the body, and its script still runs", async () => {
  // No layout markers: the whole body is the target, and the response's
  // body is what replaces it.
  const { doc } = live(
    {
      "/invoices": page(
        `<title>Invoices</title><link rel="stylesheet" href="/invoices.css"><script src="/invoices.js"></script>`,
        `<main><h1>Invoices</h1></main>`,
      ),
    },
    `<div dp-boost><a id="go" href="/invoices">Invoices</a></div><main><p>home</p></main>`,
  );

  await go(doc);

  assert.equal(doc.body.querySelectorAll("title, link, script, head").length, 0);
  assert.equal(doc.body.querySelector("main")!.innerHTML, "<h1>Invoices</h1>");
  assert.deepEqual(heads(doc, "script[src]", "src"), ["/everywhere.js", `${ABS}/invoices.js`]);
});

// --- Only a navigation merges the head ------------------------------------

test("a request that is not a navigation leaves the head alone", async () => {
  const widget = page(
    `<title>Widget</title><link rel="stylesheet" href="/widget.css"><script src="/widget.js"></script>`,
    `<div id="w">fresh</div>`,
  );
  const { doc } = live(
    { "/widget": widget, "/feed": widget },
    `<button id="one" dp-get="/widget" dp-select="#w" dp-target="#slot">one</button>
     <button id="two" dp-get="/feed" dp-swap="beforeend" dp-target="#list">two</button>
     <div id="slot"></div><div id="list"></div>`,
  );

  await go(doc, "#one");
  await go(doc, "#two");

  assert.equal(doc.querySelector("#slot")!.textContent, "fresh");
  assert.deepEqual(heads(doc, 'link[rel="stylesheet"]', "href"), ["/theme.css"]);
  assert.deepEqual(heads(doc, "script[src]", "src"), ["/everywhere.js"]);
  assert.equal(doc.title, "Home");
});

// --- What a copy carries --------------------------------------------------

test("a copy carries no event handler, and the live page's nonce", async () => {
  const { doc } = live(
    {
      "/invoices": page(
        `<link rel="stylesheet" href="/invoices.css" onload="steal()" nonce="theirs" media="print">
         <script src="/invoices.js" onload="steal()" onerror="steal()" nonce="theirs" integrity="sha384-x" crossorigin="anonymous"></script>`,
        `<main dp-layout="admin"><h1>Invoices</h1></main>`,
      ),
    },
    LIVE,
    `<title>Home</title><script nonce="mine" src="/everywhere.js"></script>`,
  );

  await go(doc);

  const script = doc.head.querySelector(`script[src$="/invoices.js"]`)!;
  const link = doc.head.querySelector(`link[href$="/invoices.css"]`)!;
  for (const el of [script, link]) {
    assert.equal(el.hasAttribute("onload"), false);
    assert.equal(el.hasAttribute("onerror"), false);
    assert.equal(el.getAttribute("nonce"), "mine");
  }
  assert.equal(script.getAttribute("integrity"), "sha384-x");
  assert.equal(script.getAttribute("crossorigin"), "anonymous");
  assert.equal(link.getAttribute("media"), "print");
});

test("a copy has no nonce when the live page has none", async () => {
  const { doc } = live({
    "/invoices": page(`<script src="/invoices.js" nonce="theirs"></script>`, `<main dp-layout="admin"></main>`),
  });

  await go(doc);

  assert.equal(doc.head.querySelector(`script[src$="/invoices.js"]`)!.hasAttribute("nonce"), false);
});

test("a script keeps the response's order, unless the response says async", async () => {
  const { doc } = live({
    "/invoices": page(
      `<script src="/ordered.js"></script><script src="/whenever.js" async></script>`,
      `<main dp-layout="admin"></main>`,
    ),
  });

  await go(doc);

  const ordered = doc.head.querySelector(`script[src$="/ordered.js"]`) as HTMLScriptElement;
  const whenever = doc.head.querySelector(`script[src$="/whenever.js"]`) as HTMLScriptElement;
  assert.equal(ordered.async, false);
  assert.equal(whenever.async, true);
});

// --- Where a file may come from -------------------------------------------

test("a file from another origin is not merged unless that origin is allowed", async () => {
  const response = page(
    `<link rel="stylesheet" href="https://cdn.example.com/a.css">
     <script src="https://evil.example/x.js"></script>
     <script src="https://cdn.example.com/y.js"></script>
     <script src="/mine.js"></script>`,
    `<main dp-layout="admin"></main>`,
  );
  const { doc } = live({ "/invoices": response });

  await go(doc);
  assert.deepEqual(heads(doc, 'link[rel="stylesheet"]', "href"), ["/theme.css"]);
  assert.deepEqual(heads(doc, "script[src]", "src"), ["/everywhere.js", `${ABS}/mine.js`]);

  configure({ headOrigins: ["https://cdn.example.com"] });
  await go(doc);
  assert.deepEqual(heads(doc, 'link[rel="stylesheet"]', "href"), ["/theme.css", "https://cdn.example.com/a.css"]);
  assert.deepEqual(heads(doc, "script[src]", "src"), [
    "/everywhere.js",
    `${ABS}/mine.js`,
    "https://cdn.example.com/y.js",
  ]);
  configure({ headOrigins: [] });
});

test("relative URLs resolve against the response's URL and its <base>", async () => {
  const { doc } = live(
    {
      "/admin/invoices": page(`<link rel="stylesheet" href="invoices.css">`, `<main dp-layout="admin"></main>`),
      "/admin/users": page(
        `<base href="/static/"><link rel="stylesheet" href="users.css"><script src="../js/users.js"></script>`,
        `<main dp-layout="admin"></main>`,
      ),
    },
    `<div dp-boost><a id="go" href="/admin/invoices">i</a><a id="users" href="/admin/users">u</a></div>
     <main dp-layout="admin"></main>`,
  );

  await go(doc);
  await go(doc, "#users");

  assert.deepEqual(heads(doc, 'link[rel="stylesheet"]', "href"), [
    "/theme.css",
    `${ABS}/admin/invoices.css`,
    `${ABS}/static/users.css`,
  ]);
  assert.deepEqual(heads(doc, "script[src]", "src"), ["/everywhere.js", `${ABS}/js/users.js`]);
});

// --- Order of sheets ------------------------------------------------------

test("a new sheet goes where a full load puts it, before the next sheet it shares", async () => {
  const { doc } = live({
    "/invoices": page(
      `<link rel="stylesheet" href="/reset.css"><link rel="stylesheet" href="/theme.css"><link rel="stylesheet" href="/invoices.css">`,
      `<main dp-layout="admin"></main>`,
    ),
  });

  await go(doc);

  assert.deepEqual(heads(doc, 'link[rel="stylesheet"]', "href"), [
    `${ABS}/reset.css`,
    "/theme.css",
    `${ABS}/invoices.css`,
  ]);
});

// --- Waiting for sheets ---------------------------------------------------

test("the swap waits for a new sheet to load", async () => {
  const { doc } = live({
    "/invoices": page(`<link rel="stylesheet" href="/invoices.css">`, `<main dp-layout="admin"><h1>Invoices</h1></main>`),
  });
  configure({ styleTimeout: 5_000 });

  click(doc.querySelector("#go")!);
  await wait(20);
  assert.equal(doc.querySelector("main")!.innerHTML, "<p>home</p>", "not before the sheet");

  fire(doc.head.querySelector(`link[href$="/invoices.css"]`)!, "load");
  await wait(5);
  assert.equal(doc.querySelector("main")!.innerHTML, "<h1>Invoices</h1>");
  configure(DEFAULTS);
});

test("a sheet that never loads delays the swap by the timeout only", async () => {
  const { doc } = live({
    "/invoices": page(`<link rel="stylesheet" href="/slow.css">`, `<main dp-layout="admin"><h1>Invoices</h1></main>`),
  });

  click(doc.querySelector("#go")!);
  await wait(80);

  assert.equal(doc.querySelector("main")!.innerHTML, "<h1>Invoices</h1>");
});

// --- Lifecycle of merged scripts ----------------------------------------

test("dp:headLoaded fires once the merged scripts have loaded", async () => {
  const { doc } = live({
    "/invoices": page(
      `<script src="/a.js"></script><script src="/b.js"></script>`,
      `<main dp-layout="admin"><h1>Invoices</h1></main>`,
    ),
  });
  const fired: string[] = [];
  doc.addEventListener("dp:headLoaded", () => fired.push(doc.querySelector("main")!.innerHTML));

  await go(doc);
  assert.deepEqual(fired, [], "not before the scripts ran");

  fire(doc.head.querySelector(`script[src$="/a.js"]`)!, "load");
  await flush();
  assert.deepEqual(fired, []);

  fire(doc.head.querySelector(`script[src$="/b.js"]`)!, "error");
  await flush();
  assert.deepEqual(fired, ["<h1>Invoices</h1>"]);
});

test("dp:headLoaded fires after a navigation that adds no script", async () => {
  const { doc } = live({ "/invoices": page(`<title>Invoices</title>`, `<main dp-layout="admin"></main>`) });
  let fired = 0;
  doc.addEventListener("dp:headLoaded", () => fired++);

  await go(doc);
  await flush();

  assert.equal(fired, 1);
});

test("a script that fails is removed, reported, and added again on the next navigation", async () => {
  const response = page(`<script src="/flaky.js"></script>`, `<main dp-layout="admin"></main>`);
  const { doc } = live({ "/invoices": response });
  const failed: string[] = [];
  doc.addEventListener("dp:headError", (event) => failed.push((event as CustomEvent).detail.url));

  await go(doc);
  fire(doc.head.querySelector(`script[src$="/flaky.js"]`)!, "error");
  await flush();

  assert.deepEqual(failed, [`${ABS}/flaky.js`]);
  assert.deepEqual(heads(doc, "script[src]", "src"), ["/everywhere.js"]);

  await go(doc);
  assert.deepEqual(heads(doc, "script[src]", "src"), ["/everywhere.js", `${ABS}/flaky.js`]);
});

// --- Title ----------------------------------------------------------------

test("an empty <title> empties the title", async () => {
  const { doc } = live({ "/invoices": page(`<title></title>`, `<main dp-layout="admin"></main>`) });

  await go(doc);

  assert.equal(doc.title, "");
});

// --- Tracked assets -------------------------------------------------------

test("a tracked file that changed forces a full load", async () => {
  const { doc, navigated } = live(
    {
      "/invoices": page(`<script src="/app-v2.js" data-dp-track="reload"></script>`, `<main dp-layout="admin"><h1>Invoices</h1></main>`),
    },
    LIVE,
    `<title>Home</title><script src="/app-v1.js" data-dp-track="reload"></script>`,
  );

  await go(doc, "#go", 50);

  assert.deepEqual(navigated, ["/invoices"]);
  assert.equal(doc.querySelector("main")!.innerHTML, "<p>home</p>");
  assert.deepEqual(heads(doc, "script[src]", "src"), ["/app-v1.js"]);
});

test("a tracked file that did not change swaps as usual", async () => {
  const { doc, navigated } = live(
    {
      "/invoices": page(`<script src="${ABS}/app-v1.js" data-dp-track="reload"></script>`, `<main dp-layout="admin"><h1>Invoices</h1></main>`),
    },
    LIVE,
    `<title>Home</title><script src="/app-v1.js" data-dp-track="reload"></script>`,
  );

  await go(doc);

  assert.deepEqual(navigated, []);
  assert.equal(doc.querySelector("main")!.innerHTML, "<h1>Invoices</h1>");
});

// --- What counts as a whole document ------------------------------------

test("a whole document is told by its start, not by a <head> anywhere", () => {
  const { doc } = harness("");

  for (const html of [
    `<!DOCTYPE html><html><body><p>no head tag</p></body></html>`,
    `<!-- built --> <html><body></body></html>`,
    `\n  <!doctype html><title>x</title>`,
    `<head><title>x</title></head><p>`,
  ]) {
    assert.notEqual(responseHead(doc, html), null, html);
  }
  for (const html of [
    `<p>a fragment</p><template><head></head></template>`,
    `<script>const tag = "<head>";</script><p>x</p>`,
    `<!-- <head> --><p>x</p>`,
  ]) {
    assert.equal(responseHead(doc, html), null, html);
  }
});

// --- dp-mutate and other callers ----------------------------------------

test("the merge is exported for another library's swaps", () => {
  for (const name of ["wholeDocument", "parseFragment", "mergeStyles", "mergeScripts", "tracksChanged"]) {
    assert.equal(typeof (swapping as Record<string, unknown>)[name], "function", name);
  }
});

