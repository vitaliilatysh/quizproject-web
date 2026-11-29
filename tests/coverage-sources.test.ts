// The line gate's list of files to measure comes from src/, not from what the
// tests happened to load. These pin that down, because the failure it guards
// against is silent: a file no test imports used to drop out of the total and
// the gate stayed green.
import assert from "node:assert/strict";
import test from "node:test";

import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { addUnloadedSources, sourceUrls } from "../scripts/coverage-sources.mts";

async function withTree(files: Record<string, string>, body: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "coverage-sources-"));
  try {
    for (const [name, content] of Object.entries(files)) {
      await mkdir(join(dir, name, ".."), { recursive: true });
      await writeFile(join(dir, name), content, "utf8");
    }
    await body(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const url = (dir: string, name: string): string => pathToFileURL(join(dir, name)).href;

test("lists every file the test transform loads, nested ones included", async () => {
  await withTree(
    {
      "main.tsx": "export {};",
      "features/admin/contracts.ts": "export const x = 1;",
      "generated/api.d.ts": "export type A = string;",
      "styles.css": "body {}",
      "logo.svg": "<svg/>"
    },
    async dir => {
      assert.deepEqual(await sourceUrls(dir), [
        url(dir, "features/admin/contracts.ts"),
        url(dir, "generated/api.d.ts"),
        url(dir, "main.tsx")
      ]);
    }
  );
});

test("adds the files no process loaded, with no ranges, and leaves the loaded ones alone", async () => {
  await withTree(
    { "loaded.ts": "export const a = 1;", "forgotten.tsx": "export const b = 2;" },
    async dir => {
      const loadedRanges = [[{ startOffset: 0, endOffset: 10, count: 1 }]];
      const rangesByUrl = new Map([[url(dir, "loaded.ts"), loadedRanges]]);

      const added = await addUnloadedSources(rangesByUrl, dir);

      assert.deepEqual(added, [url(dir, "forgotten.tsx")]);
      assert.deepEqual(rangesByUrl.get(url(dir, "forgotten.tsx")), []);
      assert.equal(rangesByUrl.get(url(dir, "loaded.ts")), loadedRanges);
    }
  );
});

test("reads the real src/, including files no test imports", async () => {
  // A smoke check against the repository itself: the gate is only as good as
  // this list, and an empty one would make it vacuous.
  const urls = await sourceUrls("src");
  assert.ok(
    urls.some(found => found.endsWith("/src/main.tsx")),
    "src/main.tsx is not in the list"
  );
  assert.ok(
    urls.some(found => found.endsWith("/src/types.ts")),
    "src/types.ts is not in the list"
  );
});
