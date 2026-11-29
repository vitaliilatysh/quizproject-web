// The entry point, run the way index.html runs it.
//
// main.tsx is two statements, which is why it is easy to leave out of coverage
// and why it should not be: it is the one place that decides where the app
// mounts, and a regression there ships an empty page that every other test in
// this suite would still pass. Importing it is the only way to run it, and a
// module runs once per process, so the missing-container case lives in
// main-missing-root.test.ts — node --test gives each file its own process.
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { stubApi } from "./support/api-stub.js";
import { act, closeBrowser, openBrowser, settleUntil } from "./support/dom.js";

const realFetch = globalThis.fetch;

after(() => {
  closeBrowser();
  globalThis.fetch = realFetch;
});

test("main.tsx mounts the app into index.html's #root container", async () => {
  openBrowser({ url: "http://localhost:4173/" });
  stubApi({});
  const container = document.createElement("div");
  container.id = "root";
  document.body.appendChild(container);

  await act(async () => {
    await import("../src/main.js");
  });
  await settleUntil(() => container.childElementCount > 0);

  // The site header is the first thing App renders for a signed-out reader.
  assert.ok(container.querySelector("header.site-header"), "App rendered into #root");
  assert.equal(document.body.childElementCount, 1, "and nowhere else");
});
