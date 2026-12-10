// The other half of main.test.ts, in a file of its own because main.tsx runs
// once per process and node --test gives each file a fresh one.
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { closeBrowser, openBrowser } from "./support/dom.js";

after(() => closeBrowser());

test("main.tsx refuses to start when index.html has no #root container", async () => {
  openBrowser({ url: "http://localhost:4173/" });

  await assert.rejects(import("../src/main.js"), {
    message: "index.html is missing the #root container."
  });
});
