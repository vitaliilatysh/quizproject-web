import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";
import { transform } from "esbuild";
import { BrowserCoverage } from "../e2e/coverage-collector.ts";
import { generateReport } from "./report-e2e-coverage.mjs";

const root = path.resolve("work/browser-coverage-probe");
await mkdir(path.join(root, "src"), { recursive: true });
const source =
  "export function choose(flag: boolean): number { if (flag) return 1; return 2; }\nexport function manualOnly(): number { return 3; }\nexport function afterHash(flag: boolean): number { return flag ? 4 : 5; }\nexport async function afterAwait(flag: boolean): Promise<number> { await Promise.resolve(); return flag ? 6 : 7; }\nglobalThis.probeChoice = choose;\nglobalThis.manualOnly = manualOnly;\nglobalThis.afterHash = afterHash;\nglobalThis.afterAwait = afterAwait;\n";
await writeFile(path.join(root, "src/covered.ts"), source);
await writeFile(path.join(root, "src/unloaded.ts"), "export function neverCalled(): number { return 99; }\n");
const transformed = await transform(source, {
  loader: "ts",
  sourcefile: "covered.ts",
  sourcemap: "inline",
  format: "esm"
});
const code = transformed.code + "\n//# sourceURL=http://coverage-probe.local/src/covered.ts\n";
const browser = await chromium.launch();
const collector = new BrowserCoverage(browser, path.join(root, "raw/worker-0"));
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.addScriptTag({ content: code, type: "module" });
  assert.equal(await page.evaluate(() => globalThis.probeChoice(true)), 1);
  await page.goto("about:blank#first");
  assert.equal(await page.evaluate(() => globalThis.afterHash(true)), 4);
  assert.equal(await page.evaluate(() => globalThis.afterAwait(true)), 6);
  await page.goto("about:blank#second");
  assert.equal(await page.evaluate(() => globalThis.afterHash(false)), 5);
  assert.equal(await page.evaluate(() => globalThis.afterAwait(false)), 7);
  await page.goto("about:blank");
  await page.addScriptTag({ content: code, type: "module" });
  assert.equal(await page.evaluate(() => globalThis.probeChoice(false)), 2);
  await context.close();
  const second = await browser.newContext();
  const otherPage = await second.newPage();
  await otherPage.addScriptTag({ content: code, type: "module" });
  assert.equal(await otherPage.evaluate(() => globalThis.probeChoice(false)), 2);
  assert.equal(await otherPage.evaluate(() => globalThis.manualOnly()), 3);
  await otherPage.close();
  await second.close();
  await collector.finish();
} finally {
  await browser.close();
}
const { result, summary } = await generateReport({ projectRoot: root, inputDir: "raw", outputDir: "report" });
assert.equal(summary.runtimeSourceFiles, 2);
assert.equal(summary.collection.contexts, 2);
assert.equal(summary.collection.pages, 2);
const covered = result.files.find(file => file.sourcePath === "src/covered.ts");
const unloaded = result.files.find(file => file.sourcePath === "src/unloaded.ts");
assert.ok(covered && unloaded, "Both loaded and unloaded sources must appear");
assert.equal(
  covered.summary.branches.covered,
  covered.summary.branches.total,
  "Coverage must survive navigation"
);
assert.equal(
  covered.summary.functions.covered,
  covered.summary.functions.total,
  "An explicitly closed secondary page must contribute its unique function"
);
assert.equal(unloaded.summary.lines.covered, 0, "An unloaded file must contribute zero coverage");
assert.ok(unloaded.summary.lines.total > 0);
console.log(
  "Coverage canary passed: multiple contexts, document/hash navigation, async branches, explicit page closure, and unloaded-file denominator."
);
