<h1 align="center">dp-swap</h1>

<p align="center">Partial page updates for prerendered sites. An htmx rewrite reduced to the features a static site actually needs, in TypeScript, with no dependencies.</p>

> **Status:** The DHHwasRight org is named after RailsConf 2026. It is an
> attempt to implement DHH's claims (HTML over the wire, no build step, one
> database) to see how far that gets. This project is mostly vibe coded: an
> LLM wrote most of it. It is a thought exercise. We use it for internal
> products where mission criticality is not needed.

The repository is `htmx`. The library is dp-swap. Its attributes start with
`dp-`. The bundle is `dpswap.min.js` (17.5 kB minified); with islands it is
`dpswap.full.min.js` (19.1 kB). It has no runtime dependencies.

## Quick start

dp-swap is not on npm. Build the bundle from this repository and copy it into
your site:

```sh
git clone https://github.com/DHHwasRight/htmx.git
cd htmx
npm ci
npm run build
cp dist/dpswap.min.js /path/to/your/site/public/
```

| File | What it is |
|---|---|
| `dist/dpswap.min.js` | IIFE, global `dpswap`, starts itself. No islands. |
| `dist/dpswap.full.min.js` | The same with islands. |
| `dist/dpswap.js`, `dist/islands.js` | ES modules with no side effects, for a bundler. |

Then load it and mark a container, as [Usage](#usage) shows.

## Why not htmx

htmx assumes a server that returns HTML per request. A static site has no
server, so every navigation is a full document load unless you ship a router.

dp-swap inverts that for navigation: because the site generator prerenders
every route, it can also emit that route's content on its own. A boosted
navigation becomes a static file read that any CDN can serve.

It does not assume that for everything. A declared `dp-get` fetches the URL it
names, so the same library drives a server-backed app as readily as a
prerendered one — which is the point, since these are two different projects.

```
dist/guides/build/index.html      full document, what a crawler and a
                                  no-JavaScript visitor get
dist/guides/build/_fragment.html  the content alone, what a swap fetches
```

Every page keeps working with JavaScript disabled. `dp-boost` enhances real
`<a href>` links; a fragment is never the only representation of a page, and a
failed request falls back to the navigation the browser would have done anyway.

## Usage

```html
<script src="/dpswap.min.js"></script>

<nav dp-boost dp-target="#content">
  <a href="/guides">Guides</a>
  <a href="/guides/build">Build</a>
</nav>
<main id="content">...</main>
```

Links inside the boosted container now swap `#content` and push history.
Back and forward replay the swap.

For a request that is not a navigation:

```html
<button dp-get="/page/2" dp-target="#list" dp-swap="beforeend">More</button>
```

## Attributes

| Attribute | Purpose |
|---|---|
| `dp-boost` | Turn descendant links into partial navigations. `dp-boost="false"` opts a link out. |
| `dp-get` | Request this URL's fragment. On a `<form>`, the fields become the query, as a plain GET form builds it; empty, it takes the form's `action`. |
| `dp-target` | Where the response goes. CSS selector, `this`, `closest <sel>`, `find <sel>`, `next`, `previous`. |
| `dp-swap` | How it goes there, plus `scroll:top`, `scroll:bottom`, `swap:<time>`. |
| `dp-select` | Take only the matching subtree out of the response. |
| `dp-swap-oob` | On a response element: swap it somewhere else. `<style>` or `<style>:<selector>`. |
| `dp-trigger` | Which event fires the request, plus `once`, `changed`, `delay:<time>` (a debounce: a new event restarts the wait), `throttle:<time>`, `from:<sel>`. Also `load` and `revealed`. |
| `dp-push-url` | Push a URL into history: `true` for the requested URL (a form's, with its fields), or a URL. A declared request pushes after its swap. |
| `dp-indicator` | Element to mark with `dp-request` while in flight. |
| `dp-prefetch` | Fetch a link's fragment on pointer intent, before the click. `dp-prefetch="false"` opts a link back out. |
| `dp-fragment` | Make a `dp-get` fetch the prerendered fragment of its URL rather than the URL itself. |

### Which URL gets fetched

A **boosted navigation** fetches the page's prerendered fragment: going to
`/guides` means wanting what is on that page, and on a prerendered site that
content already exists as a file.

A **declared `dp-get`** fetches exactly the URL it names. `dp-get="/api/search"`
requests `/api/search`, not a rendering of it. Add `dp-fragment` when a static
page wants another page's content without hard-coding the suffix.

`dp-target`, `dp-swap`, `dp-select`, `dp-push-url`, `dp-indicator`,
`dp-prefetch` and `dp-fragment` are inherited from the nearest ancestor that declares them, so one
declaration on a container covers every link inside it.

### A form that fetches

```html
<form action="/posts" dp-get dp-trigger="input changed delay:250ms"
      dp-target="#list" dp-select="#list > *" dp-push-url="true">
  <input name="q"> <button>Filter</button>
</form>
```

`dp-get` on a `<form>` sends what a plain GET form sends: each named,
enabled field, a box or a radio only when checked, each selected option,
no file, and the button that submitted it. The fields replace the query of
the URL; the hash stays. So the request, and the URL `dp-push-url="true"`
pushes, are the URL the form loads with no script. With `changed`, a form
fires when what it would send changed.

`delay:` is a debounce, as in htmx: each event restarts the wait, and only
the last one fires. The form above asks once, 250 ms after the user stops
typing, with the fields it holds then, and pushes one URL, not one per
key. `changed` is read when the wait ends, so fields that came back to
what the form last sent ask nothing.

A declared request with `dp-push-url` pushes once its content is on the
page, never for a failed or cancelled one. Back replays it into the same
target, by its id; a target without an id is replayed as a boosted
navigation.

### The last request wins

A new request to a target aborts the one still on its way to the same
target. A filter typed fast, or two clicks in a row, end with the answer
to the last one; a slow older answer never lands on top. The aborted
request swaps nothing, fires no error and never falls back to a full
load; it still fires `dp:afterRequest`. A timeout is still
`dp:sendError`.

### Addressing a fragment by header instead of by URL

The default gives every route a second URL. A server that can route on a
request header does not need one:

```js
dpswap.configure({ fragmentMode: "header" });
```

A boosted navigation then requests the page's own URL with `DP-Partial` set,
and the server decides which representation to return. One URL per route, at
the cost of needing a server that understands the header — and a `Vary` on it,
or a cache will hand a fragment to a browser that asked for a document.

## Layouts

A prerendered site has nested layouts, and most navigations change only the
innermost one. Mark the boundaries and dp-swap will replace the smallest region
that actually changed:

```html
<main id="app" dp-layout="/">
  <div dp-layout="/docs">
    <aside>…sidebar…</aside>
    <div dp-layout="/docs/guides">…page…</div>
  </div>
</main>
```

Moving between two guides matches both markers, so only the innermost subtree
is replaced — the sidebar keeps its scroll position and its open disclosures.
Arriving from outside `/docs` matches neither, so the whole section is replaced.
The old DOM is what makes this possible: the client knows where it is without
being told.

`dp-layout` holds the URL prefix that layer owns. A swap replaces the
**children** of the deepest marker both pages share, so anything a layout
renders beside its children is replaced along with them — put the marker on the
element that wraps exactly the children and the surrounding chrome survives.
Set `layoutAttr: null` to turn matching off.

### Asking for less

In `fragmentMode: "header"` the client counts how many layers it already holds
and sends that count, so the server can skip them:

```
GET /docs/guides/build      DP-Partial: 3
```

Nothing has to be configured for this and no manifest is involved — the markers
in the live document name the prefixes the current page sits under, and a
prefix either covers the destination or it does not. A server that keeps one
prerendered tree per depth answers with just the innermost region; one that
does not can treat any value as "give me the fragment".

### Asking for less without a server

A static host cannot read a header. Set a partial directory and the depth goes
into the path instead:

```js
dpswap.configure({ partialDir: "partials" });
```

```
GET /partials/3/docs/guides/build      no DP-Partial header
```

Each `partials/<depth>/` directory mirrors the site's routes and holds what
sits below that many layers. The host serves the directory and nothing else.
The setting is off (`null`) by default, and when set it takes precedence over
`fragmentMode`. Prefetching asks for the same depth the click will, so a
prefetched partial is still used.

#### Under a base path

A GitHub project page is served under the repository name:
`https://<org>.github.io/<repo>/`. Set `base` to that path. The partial tree
then sits under the base and mirrors the routes without it:

```js
dpswap.configure({ partialDir: "partials", base: "/d3set" });
```

```
page      /d3set/charts/bar
fetches   /d3set/partials/2/charts/bar      → <site>/partials/2/charts/bar/index.html
```

Layout markers may carry the base (`dp-layout="/d3set/charts"`) or not
(`dp-layout="/charts"`); both match. `"/d3set/"` and `"d3set"` mean the same
as `"/d3set"`. A link outside the base keeps its whole path below
`partials/<depth>/`.

### Chrome that is not swapped but still changes

Keeping a tab strip in place is right until you notice it is still highlighting
the tab you left. A response may carry replacements for elements outside the
swapped region:

```html
<nav id="card-tabs" dp-swap-oob="outerHTML">…with the new highlight…</nav>
<div>…the actual swapped content…</div>
```

`dp-swap-oob` elements are lifted out of the response and applied by `id`
before the main swap.

### The response's `<head>`

A swap keeps the live `<head>`. When a **navigation** gets a whole
document back, as a server-rendered page in header mode answers, the files
its `<head>` names and the live page lacks are added, and its `<title>`
replaces the live one. A navigation is a boosted link, a back or forward
step, or a request with `dp-push-url`. Any other request — a `dp-get`
widget, a `dp-select`, a `beforeend` append, a poll — leaves the head
alone: it did not go to that page.

A response is a whole document when it starts with a doctype, `<html>` or
`<head>` (after comments). Its `<head>` never reaches the body: the swap
takes the content of its `<body>`.

**Order of a navigation.**

1. `dp:beforeSwap`. Cancelling it stops here; nothing is added.
2. Each new `<link rel="stylesheet" href>` is added, before the next sheet
   of the response that the live page already links, which is where a full
   load puts it. The swap waits until each new sheet has loaded or failed,
   for `styleTimeout` at most (3 s by default). A slow sheet delays the
   swap; it does not stop it.
3. The swap, `dp:afterSwap`, `dp:afterSettle`.
4. Each new `<script src>` is added, in the response's order, so it finds
   its markup. `async = false` keeps that order, as `defer` does on a full
   load; a script the response marks `async` stays async. The request ends
   here (`dp:afterRequest`); it does not wait for the scripts.
5. `dp:headLoaded` on `document`, once each new script has loaded or
   failed. It fires after every navigation that merged a head, also when
   no script was new. A full load does not fire it.

**A script that a swap adds.** `DOMContentLoaded` and `load` do not fire
again. The script's top level runs once, when it is first added: after the
parse on a full load, after the swap on a navigation. To act on each screen
a navigation shows, start at top level *and* on `dp:headLoaded`, and make
the setup safe to run twice on the same markup:

```js
function setup() {
  for (const el of document.querySelectorAll("[data-chart]:not([data-bound])")) {
    el.dataset.bound = "";
    // ...
  }
}
setup();
document.addEventListener("dp:headLoaded", setup);
```

A script or sheet that fails is removed and reported with `dp:headError`
(`detail.url`), so the next navigation that names it tries again.

**What is copied.**

- Only files: `<link rel="stylesheet" href>` and `<script src>`. Inline
  `<script>` and `<style>` are never copied.
- Each file once. URLs compare absolute: a response's relative URL resolves
  against the response's URL and its `<base href>`, a live one against the
  live document. The copy carries the absolute URL.
- Only attributes that carry no code: `rel`, `media`, `type`, `title`,
  `nomodule`, `crossorigin`, `integrity`, `referrerpolicy`,
  `fetchpriority`, `blocking`, `data-dp-track`. Never `on*` handlers and
  never the response's `nonce`.
- Only from the live page's origin. `headOrigins` names more:
  `dpswap.configure({ headOrigins: ["https://cdn.example.com"] })`.
- Nothing is removed. A script cannot be unloaded, and a sheet that another
  script added stays. So an old version of a file runs next to a new one,
  unless the file is tracked (below).

**Content-Security-Policy.** A policy allows inline code by a hash or a
nonce of the first page; code that only a later response carries would need
its own, so none is copied. A copy gets the live page's nonce — the one
dp-swap's own `<script>` ran with, else the nonce of a script, link or style
of the live page — because the live policy is the one the browser enforces.
Under `'strict-dynamic'`, a script that a trusted script inserts runs
whatever its host, and host allowlists in `script-src` no longer apply.
dp-swap is such a script, so with `'strict-dynamic'` the same-origin rule
and `headOrigins` above are what limits the scripts a response can add.

**Tracked files.** Mark the files that make up a version of the
application:

```html
<script src="/app-3f2a.js" data-dp-track="reload"></script>
```

When the set of tracked URLs in the response differs from the live one, the
navigation loads the page in full instead of swapping, so the new version
never runs next to the old one.

**Another library's swaps.** `dpswap.swapping` holds the parts:
`wholeDocument`, `parseFragment`, `responseBase`, `tracksChanged`,
`mergeStyles` (returns a promise to wait for before the swap) and
`mergeScripts` (call after the swap; its promise resolves when the scripts
have run). A library that runs requests of its own, as dp-mutate does,
calls them for a response it treats as a navigation.

### Prefetching

```html
<nav dp-boost dp-prefetch dp-target="#content"> ... </nav>
```

A pointer entering a link, or focus reaching it, starts fetching that page's
fragment. Intent usually runs a few hundred milliseconds ahead of the click,
which is long enough for a static file to arrive, so the click has nothing left
to wait for. The cache is bounded (`prefetchLimit`, 32 by default) and a failed
prefetch is forgotten so the real request reports the failure itself.

An entry also has an age limit (`prefetchTtl`, 30 s by default): a page
hovered longer ago than that may have changed, so the click fetches it
again, and a new hover replaces it. A script that knows the data changed,
after a write of its own, calls `dpswap.prefetch.clear()` to forget every
entry at once.

### Swap styles

`innerHTML` (default), `outerHTML`, `beforebegin`, `afterbegin`, `beforeend`,
`afterend`, `delete`, `none` — htmx's set, unchanged.

### Events

`dp:beforeRequest`, `dp:beforeSwap`, `dp:afterSwap`, `dp:afterSettle`,
`dp:afterRequest`, `dp:oobSwap`, `dp:headLoaded`, `dp:headError`,
`dp:responseError`, `dp:sendError`, `dp:island`, `dp:islandError`.

Request events fire on the element that triggered the request; swap events fire
on the element that received the content, so a listener can bind what just
arrived. Cancelling `dp:beforeRequest` or `dp:beforeSwap` stops there.
`dp:headLoaded` and `dp:headError` fire on `document`; see "The response's
`<head>`".

`dp:oobSwap` fires on the live destination of each `dp-swap-oob` element,
before its swap, with `{ element, how }`: the incoming element (detached,
its `dp-swap-oob` removed) and the attribute's raw value. Cancel it to do
that swap yourself; dp-swap then skips it. A script beside dp-swap adds a
style this way, for example a merge for `dp-swap-oob="morph"`. Without
such a script, an unknown style swaps as `outerHTML`.

## Islands

A server-rendered placeholder names a module and says when it is worth loading:

```html
<!-- needs dpswap.full.min.js, or `hydrate` passed to start() -->
<div dp-island="/islands/search.js"
     dp-client="visible"
     dp-props='{"placeholder":"Search this page..."}'>
  <input disabled placeholder="Search...">
</div>
```

```js
export default function mount(element, props) { ... }
```

`dp-client` takes `load`, `idle`, `visible`, or `media:(min-width: 40rem)`.
There is no default beyond `load`, because every island spends network and main
thread on part of a page and should say why.

The module is loaded with a dynamic `import()`, so it is any ES module —
preact, effect, whatever the project reaches for. Islands inside content that
arrives through a partial navigation hydrate the same way as islands in the
first response.

If the module fails to load, the markup underneath it stays exactly as the
server rendered it. That is the whole point of rendering it first.

### Paying only for what you use

`dpswap.min.js` has no islands; `dpswap.full.min.js` includes them. With a bundler,
islands are an extension passed to `start`, so a page that does not import them
does not ship them:

```js
import { start } from "@brocanth/dpswap";
import { hydrate } from "@brocanth/dpswap/islands";

start(document, [hydrate]);   // or start() for no islands
```

An extension is any `(root: ParentNode) => void`. It runs on the document at
start and on every subtree swapped in after that.

## What is deliberately missing

- **Mutating verbs.** `dp-post` and friends need a server. The names are
  reserved, and the URL rule above means adding them is additive.
- **The `HX-*` response header protocol.** Same reason: a static file has no
  say in how it is swapped.
- **Extensions, templates, SSE, websockets, morphing.** Out of scope.

## Configuration

```js
dpswap.configure({
  fragmentMode: "suffix",              // or "header"
  fragmentSuffix: "/_fragment.html",   // suffix mode only
  partialHeader: "DP-Partial",         // header mode only
  partialDir: null,                    // "partials": depth goes in the path
  base: "",                            // "/<repo>" on a GitHub project page
  layoutAttr: "dp-layout",             // null turns layout matching off
  defaultBoostTarget: "body",
  requestClass: "dp-request",
  settlingClass: "dp-settling",
  timeout: 10000,
  headOrigins: [],                     // more origins a merged file may come from
  styleTimeout: 3000,                  // longest wait for a navigation's new sheets
  prefetchLimit: 32,
  prefetchTtl: 30000,                  // a prefetched fragment older than this is fetched again
  fetch: globalThis.fetch,             // swappable, which is how the tests run
});
```

A static page can set the same keys without a script, in a `<meta>` element
that `start()` reads first. The value is JSON; `fetch` cannot be set this way,
and a later `configure()` call still wins:

```html
<meta name="dp-config" content='{"partialDir":"partials","base":"/d3set"}'>
```

The prebuilt bundles start themselves on load. Opt out with
`<script src="/dpswap.min.js" data-dp-auto="false">` and call `dpswap.start()`
yourself (`dpswap.start(document, [dpswap.hydrate])` with the full bundle,
to keep islands). The ES
modules never start themselves: call `start` from your own code.

## Seen working

[prerender](https://github.com/DHHwasRight/prerender) is a static site
generator built around this library, and its examples are the shortest way to
see the behaviour rather than read about it.

| File | What it shows |
|---|---|
| [`nested-cards/assets/boot.js`](https://github.com/DHHwasRight/prerender/blob/main/examples/nested-cards/assets/boot.js) | The whole client-side setup: header mode, and marking the swapped region so it can be seen |
| [`nested-cards/src/views/layouts.rsx`](https://github.com/DHHwasRight/prerender/blob/main/examples/nested-cards/src/views/layouts.rsx) | Four nested `dp-layout` markers, and where to put them so chrome survives |
| [`nested-cards/tests/partial.spec.ts`](https://github.com/DHHwasRight/prerender/blob/main/examples/nested-cards/tests/partial.spec.ts) | What each navigation replaces, asserted by marking live elements and checking which marks survived |

In this repository, [`test/layouts.test.ts`](test/layouts.test.ts) covers
narrowing and depth counting, [`test/navigation.test.ts`](test/navigation.test.ts)
covers boosting and history, and [`test/swap.test.ts`](test/swap.test.ts)
covers the swap styles and out-of-band handling.

## How it fits with the sibling projects

- **[prerender](https://github.com/DHHwasRight/prerender)** writes the
  per-depth partial trees that dp-swap fetches. Its examples carry a copy of
  `dpswap.min.js`.
- **[depoth](https://github.com/DHHwasRight/depoth)** builds those partial
  trees through prerender, and names dp-swap as the client side of partial
  navigation. It does not ship the file; a site adds it.
- **[brocanth](https://github.com/DHHwasRight/brocanth)** vendors
  `dpswap.min.js` (built from commit `f80aeeb`) in two places.
  `brocanth create --with rsx,rsx-htmx` writes it into a new project. The
  `brocanth-admin` backoffice inlines it into the pages it renders.

dp-swap has no code dependency on rsx, jt, zod or strata.

## Development

```
npm ci
npm run ci      # typecheck, test, build
```

Tests run on linkedom rather than a browser. The library never reaches for a
global DOM constructor — events, history and location all come from the
document being operated on — which is what makes that possible and what keeps
it usable from a server-side DOM.

## License

`package.json` declares MIT. The repository has no LICENSE file yet.
