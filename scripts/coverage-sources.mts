// Which source files the line gate has to account for, loaded or not.
//
// V8 reports on the scripts a process actually loaded. A file in src/ that no
// test imports is therefore not reported as uncovered — it is not reported at
// all, and a percentage computed over what was reported cannot miss what was
// never in it. That is how src/main.tsx sat outside the 100% gate until it got
// tests of its own: nothing failed, because nothing knew it was there.
//
// So the set of files to measure comes from the directory, not from the run.
// Every file the test transform would load is listed, and the ones no process
// reported are added with no ranges, which reads as "nothing in it ran".
//
// No allowlist is needed for type-only files such as src/types.ts or
// src/generated/api.d.ts. esbuild erases them to nothing, the source map puts
// no generated code on any of their lines, and a file with no mapped lines adds
// nothing to either side of the ratio. A type-only file that later gains a
// runtime constant — as src/features/admin/contracts.ts did — starts counting
// the moment it does, which is the case the old Sonar exclusion missed.
import { readdir } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

import { loaderFor } from "../tests/support/jsx.mts";

/** File URLs of every file under `directory` that the test transform loads. */
export async function sourceUrls(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return entries
    .filter(entry => entry.isFile())
    .map(entry => pathToFileURL(join(entry.parentPath, entry.name)).href)
    .filter(url => loaderFor(url) !== null)
    .sort();
}

/**
 * Adds every source file no process loaded to `rangesByUrl`, with no ranges.
 *
 * Returns the URLs it added, so the caller can say which files no test reached
 * rather than leave someone to work it out from a list of line numbers.
 */
export async function addUnloadedSources<T>(
  rangesByUrl: Map<string, T[]>,
  directory: string
): Promise<string[]> {
  const added: string[] = [];
  for (const url of await sourceUrls(directory)) {
    if (rangesByUrl.has(url)) continue;
    rangesByUrl.set(url, []);
    added.push(url);
  }
  return added;
}
