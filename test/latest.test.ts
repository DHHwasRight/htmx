import assert from "node:assert/strict";
import { test } from "node:test";
import { configure } from "../src/config.ts";
import { perform } from "../src/request.ts";
import { parseSwap } from "../src/attrs.ts";
import type { RequestSpec } from "../src/types.ts";
import { flush, harness } from "./helpers.ts";

/** A fetch whose answers the test releases by hand, and which honours aborts. */
function manualFetch() {
  const pending = new Map<string, { release: (body: string) => void; signal: AbortSignal | undefined }>();
  const aborted: string[] = [];
  configure({
    fetch: (input, init) =>
      new Promise<Response>((resolve, reject) => {
        const url = String(input);
        const signal = init?.signal ?? undefined;
        signal?.addEventListener("abort", () => {
          aborted.push(url);
          reject(signal.reason);
        });
        pending.set(url, { release: (body) => resolve(new Response(body)), signal });
      }),
  });
  return { pending, aborted };
}

function spec(doc: Document, url: string, extra: Partial<RequestSpec> = {}): RequestSpec {
  const target = doc.querySelector("#t")!;
  return {
    source: target,
    url,
    target,
    swap: parseSwap(null),
    select: null,
    pushUrl: null,
    indicator: null,
    boosted: false,
    fragment: false,
    ...extra,
  };
}

function events(doc: Document, names: string[]): string[] {
  const seen: string[] = [];
  for (const name of names) doc.addEventListener(name, () => seen.push(name));
  return seen;
}

test("a second request to a target aborts the first, and only the second swaps", async () => {
  const { doc } = harness(`<div id="t">old</div>`);
  const { pending, aborted } = manualFetch();
  const seen = events(doc, ["dp:sendError", "dp:responseError", "dp:afterRequest"]);

  const first = perform(spec(doc, "/a"));
  await flush();
  const second = perform(spec(doc, "/b"));
  await flush();

  assert.deepEqual(aborted, ["/a"]);
  pending.get("/b")!.release("b");
  await Promise.all([first, second]);

  assert.equal(doc.querySelector("#t")!.innerHTML, "b");
  assert.deepEqual(seen, ["dp:afterRequest", "dp:afterRequest"], "no error for the superseded one");
});

test("an older answer that arrives anyway is not swapped", async () => {
  const { doc } = harness(`<div id="t">old</div>`);
  // A fetch that ignores the signal, as a cached answer might.
  const releases: Array<(body: string) => void> = [];
  configure({
    fetch: () => new Promise<Response>((resolve) => releases.push((body) => resolve(new Response(body)))),
  });

  const first = perform(spec(doc, "/a"));
  await flush();
  const second = perform(spec(doc, "/b"));
  await flush();
  releases[1]!("b");
  await second;
  releases[0]!("a");
  await first;

  assert.equal(doc.querySelector("#t")!.innerHTML, "b");
});

test("a superseded boosted navigation does not fall back to a page load", async () => {
  const h = harness(`<div id="t">old</div>`);
  const { pending } = manualFetch();

  const first = perform(spec(h.doc, "/a", { boosted: true }));
  await flush();
  const second = perform(spec(h.doc, "/b", { boosted: true }));
  await flush();
  pending.get("/b")!.release("b");
  await Promise.all([first, second]);

  assert.deepEqual(h.navigated, []);
});

test("requests to different targets do not cancel each other", async () => {
  const { doc } = harness(`<div id="t">t</div><div id="u">u</div>`);
  const { pending, aborted } = manualFetch();

  const one = perform(spec(doc, "/a"));
  const u = doc.querySelector("#u")!;
  const two = perform({ ...spec(doc, "/b"), source: u, target: u });
  await flush();
  pending.get("/a")!.release("A");
  pending.get("/b")!.release("B");
  await Promise.all([one, two]);

  assert.deepEqual(aborted, []);
  assert.equal(doc.querySelector("#t")!.innerHTML, "A");
  assert.equal(doc.querySelector("#u")!.innerHTML, "B");
});

test("a timeout is still a send error", async () => {
  const { doc } = harness(`<div id="t">old</div>`);
  manualFetch();
  configure({ timeout: 5 });
  const seen = events(doc, ["dp:sendError"]);
  try {
    await perform(spec(doc, "/slow"));
  } finally {
    configure({ timeout: 10_000 });
  }
  assert.deepEqual(seen, ["dp:sendError"]);
});
