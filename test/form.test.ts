import assert from "node:assert/strict";
import { test } from "node:test";
import { formQuery, process } from "../src/process.ts";
import { flush, harness } from "./helpers.ts";

function submit(form: Element, submitter: Element | null = null): void {
  const view = form.ownerDocument.defaultView!;
  const event = new view.Event("submit", { bubbles: true, cancelable: true });
  if (submitter) Object.assign(event, { submitter });
  form.dispatchEvent(event);
}

function input(el: Element): void {
  const view = el.ownerDocument.defaultView!;
  el.dispatchEvent(new view.Event("input", { bubbles: true }));
}

test("dp-get on a form sends its fields as the query, as a plain GET form would", async () => {
  const { doc, requested } = harness(
    `<form id="f" dp-get="/search?stale=1#top" dp-target="#r">
       <input name="q" value="rust">
       <input name="tag" type="checkbox" value="web" checked>
       <input name="tag" type="checkbox" value="db">
       <select name="sort"><option value="new">new</option><option value="old" selected>old</option></select>
       <input name="off" value="x" disabled>
       <input name="upload" type="file">
       <textarea name="note">hi there</textarea>
       <button name="go" value="1">Go</button>
     </form>
     <div id="r"></div>`,
    { "/search?q=rust&tag=web&sort=old&note=hi+there#top": "<p>found</p>" },
  );
  process(doc);

  submit(doc.querySelector("#f")!);
  await flush();

  assert.deepEqual(requested, ["/search?q=rust&tag=web&sort=old&note=hi+there#top"]);
  assert.equal(doc.querySelector("#r")!.innerHTML, "<p>found</p>");
});

test("the button that submitted the form adds its name and value", () => {
  const { doc } = harness(
    `<form id="f"><input name="q" value="a"><button id="b" name="page" value="2">Next</button><button name="x" value="y">Other</button></form>`,
  );
  const form = doc.querySelector("#f")!;
  assert.equal(formQuery(form), "q=a");
  assert.equal(formQuery(form, doc.querySelector("#b")), "q=a&page=2");
});

test("an empty dp-get on a form takes its action", async () => {
  const { doc, requested } = harness(
    `<form id="f" dp-get action="/posts" dp-target="#r"><input name="status" value="draft"></form><div id="r"></div>`,
    { "/posts?status=draft": "ok" },
  );
  process(doc);

  submit(doc.querySelector("#f")!);
  await flush();

  assert.deepEqual(requested, ["/posts?status=draft"]);
});

test("a form with `input changed` asks again each time what it would send changes", async () => {
  const { doc, requested } = harness(
    `<form id="f" dp-get="/s" dp-trigger="input changed" dp-target="#r"><input id="q" name="q" value="a"></form><div id="r"></div>`,
    { "/s?q=a": "a", "/s?q=ab": "ab" },
  );
  process(doc);
  const q = doc.querySelector("#q")! as HTMLInputElement;

  input(q);
  await flush();
  input(q);
  await flush();
  q.value = "ab";
  input(q);
  await flush();

  assert.deepEqual(requested, ["/s?q=a", "/s?q=ab"]);
});

test("dp-push-url on a form pushes the URL it built, after the swap", async () => {
  const h = harness(
    `<form id="f" dp-get="/s" dp-target="#r" dp-select="#list" dp-push-url="true"><input name="q" value="x"></form><div id="r"></div>`,
    { "/s?q=x": `<ul id="list"><li>x</li></ul>` },
  );
  const pushed: Array<[unknown, string]> = [];
  Object.defineProperty(h.doc.defaultView!, "history", {
    configurable: true,
    value: { state: null, pushState: (s: unknown, _t: string, url: string) => void pushed.push([s, url]) },
  });
  process(h.doc);

  submit(h.doc.querySelector("#f")!);
  await flush();

  assert.deepEqual(pushed, [[{ dpswap: { target: "#r", select: "#list" } }, "/s?q=x"]]);
});

test("a declared request whose swap is cancelled pushes nothing", async () => {
  const h = harness(
    `<button id="b" dp-get="/a" dp-target="#r" dp-push-url="true">a</button><div id="r"></div>`,
    { "/a": "a" },
  );
  const pushed: string[] = [];
  Object.defineProperty(h.doc.defaultView!, "history", {
    configurable: true,
    value: { state: null, pushState: (_s: unknown, _t: string, url: string) => void pushed.push(url) },
  });
  h.doc.addEventListener("dp:beforeSwap", (event) => event.preventDefault());
  process(h.doc);

  const view = h.doc.defaultView!;
  h.doc.querySelector("#b")!.dispatchEvent(new view.Event("click", { bubbles: true, cancelable: true }));
  await flush();

  assert.deepEqual(pushed, []);
  assert.equal(h.doc.querySelector("#r")!.innerHTML, "");
});

test("a pushed target without an id is replayed into the default boost target", async () => {
  const h = harness(
    `<main id="content" dp-boost dp-target="#content"><div class="box"><button id="b" dp-get="/a" dp-target="closest .box" dp-push-url="/page-a">a</button></div></main>`,
    { "/a": "a" },
  );
  const pushed: unknown[] = [];
  Object.defineProperty(h.doc.defaultView!, "history", {
    configurable: true,
    value: { state: null, pushState: (s: unknown) => void pushed.push(s) },
  });
  process(h.doc);

  const view = h.doc.defaultView!;
  h.doc.querySelector("#b")!.dispatchEvent(new view.Event("click", { bubbles: true, cancelable: true }));
  await flush();

  assert.deepEqual(pushed, [{ dpswap: { target: "#content", select: null } }]);
});
