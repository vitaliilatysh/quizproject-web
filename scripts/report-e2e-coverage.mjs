import assert from "node:assert/strict";
import { mkdir, readFile, readdir, writeFile, appendFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { transform } from "esbuild";
import { MCR } from "../.coverage-tools/node_modules/monocart-coverage-reports/lib/index.js";

export async function generateReport({
  projectRoot = process.cwd(),
  inputDir = "coverage-e2e/raw",
  outputDir = "coverage-e2e/report",
  run = null
} = {}) {
  const root = path.resolve(projectRoot);
  const raw = path.resolve(root, inputDir);
  const output = path.resolve(root, outputDir);
  const manifests = [];
  const inputs = [];
  for (const worker of await readdir(raw, { withFileTypes: true })) {
    if (!worker.isDirectory()) continue;
    const directory = path.join(raw, worker.name);
    const manifest = JSON.parse(await readFile(path.join(directory, "manifest.json"), "utf8"));
    assert.equal(manifest.complete, true, `Incomplete worker ${worker.name}`);
    assert.equal(manifest.pages, manifest.capturedPages, "Some pages were not collected");
    manifests.push(manifest);
    for (const file of await readdir(directory)) {
      if (file.startsWith("page-") && file.endsWith(".json")) inputs.push(path.join(directory, file));
    }
  }
  assert.ok(manifests.length && inputs.length, "No browser coverage was collected");
  const sourceFiles = (await readdir(path.join(root, "src"), { recursive: true }))
    .filter(file => /\.tsx?$/.test(file) && !file.endsWith(".d.ts"))
    .map(file => "src/" + file.replaceAll("\\", "/"));
  const runtimeFiles = [];
  for (const file of sourceFiles) {
    const transformed = await transform(await readFile(path.join(root, file), "utf8"), {
      loader: file.endsWith(".tsx") ? "tsx" : "ts",
      jsx: "automatic",
      format: "esm",
      target: "es2023"
    });
    if (transformed.code.replace(/export\s*\{\s*\};?/g, "").trim()) runtimeFiles.push(file);
  }
  const normalize = file => {
    file = file.replaceAll("\\", "/").split(/[?#]/)[0];
    if (file.includes("node_modules/")) return file;
    const prefix = root.replaceAll("\\", "/") + "/";
    if (file.startsWith(prefix)) return file.slice(prefix.length);
    const index = file.lastIndexOf("/src/");
    return index >= 0 ? file.slice(index + 1) : file;
  };
  const seenSources = new Set();
  let rawDiagnosticPrinted = false;
  const report = MCR({
    name: "Playwright frontend code coverage",
    baseDir: root,
    outputDir: output,
    reports: ["html", "v8-json", "json", "json-summary", "lcovonly", "text-summary"],
    v8Ignore: false,
    sourcePath: (file, info) => {
      const normalized = normalize(file);
      if (normalized.startsWith("src/") || !info?.distFile) return normalized;
      const generated = normalize(info.distFile);
      // Vite uses basename-only source-map sources, relative to the generated module URL.
      if (generated.startsWith("src/") && !path.posix.isAbsolute(normalized) && !normalized.includes(":"))
        return path.posix.normalize(path.posix.join(path.posix.dirname(generated), normalized));
      return normalized;
    },
    sourceFilter: source => {
      const normalized = normalize(source);
      if (!seenSources.has(source)) {
        seenSources.add(source);
        console.log("COVERAGE_SOURCE_PATH=" + JSON.stringify({ source, normalized }));
      }
      return normalized.startsWith("src/") && /\.tsx?$/.test(normalized) && !normalized.endsWith(".d.ts");
    },
    all: {
      dir: [path.join(root, "src")],
      filter: file => /\.tsx?$/.test(file) && !file.endsWith(".d.ts"),
      transformer: async entry => {
        const filename = fileURLToPath(entry.url);
        const transformed = await transform(entry.source, {
          loader: filename.endsWith(".tsx") ? "tsx" : "ts",
          jsx: "automatic",
          format: "esm",
          target: "es2023",
          sourcefile: filename,
          sourcemap: "external"
        });
        entry.source = transformed.code;
        entry.sourceMap = JSON.parse(transformed.map);
      }
    }
  });
  await report.cleanCache();
  for (const file of inputs) {
    const entries = JSON.parse(await readFile(file, "utf8"));
    if (entries.length) {
      if (!rawDiagnosticPrinted) {
        rawDiagnosticPrinted = true;
        for (const entry of entries.slice(0, 3)) {
          const encoded = entry.source.match(
            /sourceMappingURL=data:application\/json(?:;charset=[^;,]+)?;base64,([^\s]+)/
          )?.[1];
          const map = encoded ? JSON.parse(Buffer.from(encoded, "base64").toString("utf8")) : null;
          console.log(
            "COVERAGE_RAW_SAMPLE=" +
              JSON.stringify({
                url: entry.url,
                keys: Object.keys(entry),
                sourceTail: entry.source.slice(-150),
                sourceMap: map && { sources: map.sources, sourceRoot: map.sourceRoot },
                functions: entry.functions.slice(0, 2)
              })
          );
        }
      }
      await report.add(entries);
    }
  }
  const result = await report.generate();
  assert.ok(result, "Coverage report was not generated");
  const measured = new Set(result.files.map(file => file.sourcePath));
  for (const file of runtimeFiles)
    assert.ok(measured.has(file), `Runtime source missing from denominator: ${file}`);
  const istanbul = JSON.parse(await readFile(path.join(output, "coverage-summary.json"), "utf8"));
  const files = Object.entries(istanbul)
    .filter(([name]) => name !== "total")
    .map(([file, metrics]) => ({ file: normalize(file), ...metrics }));
  const summary = {
    method: "Chromium V8 collection; source-mapped Istanbul metrics for all frontend TS/TSX runtime sources",
    frontendSha: process.env["BASELINE_FRONTEND_SHA"] ?? null,
    backendSha: process.env["BASELINE_BACKEND_SHA"] ?? null,
    measurementSha: process.env["GITHUB_SHA"] ?? null,
    runId: process.env["GITHUB_RUN_ID"] ?? null,
    run,
    runtimeSourceFiles: runtimeFiles.length,
    collection: manifests.reduce(
      (sum, item) => {
        for (const key of ["contexts", "pages", "capturedPages", "scripts", "navigations"])
          sum[key] += item[key];
        return sum;
      },
      { contexts: 0, pages: 0, capturedPages: 0, scripts: 0, navigations: 0 }
    ),
    total: istanbul.total,
    files: files.sort((a, b) => a.lines.pct - b.lines.pct)
  };
  await mkdir(output, { recursive: true });
  await writeFile(path.join(output, "measurement-summary.json"), JSON.stringify(summary, null, 2) + "\n");
  const lines = [
    "### Playwright code coverage",
    "",
    "| Metric | Covered / total | Percent |",
    "| --- | ---: | ---: |"
  ];
  for (const metric of ["lines", "statements", "functions", "branches"]) {
    const value = summary.total[metric];
    lines.push(`| ${metric} | ${value.covered} / ${value.total} | ${value.pct}% |`);
  }
  lines.push(
    "",
    `Runtime sources: ${runtimeFiles.length}. All contexts collected: ${summary.collection.contexts}; pages: ${summary.collection.pages}.`,
    ""
  );
  await writeFile(path.join(output, "summary.md"), lines.join("\n"));
  if (process.env["GITHUB_STEP_SUMMARY"])
    await appendFile(process.env["GITHUB_STEP_SUMMARY"], lines.join("\n"));
  console.log("E2E_COVERAGE_MEASUREMENT=" + JSON.stringify(summary));
  return { result, summary };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const run = JSON.parse(await readFile("playwright-results/results.json", "utf8"));
  assert.equal(run.stats.expected, 97, "The entire Chromium scenario set must pass");
  for (const key of ["flaky", "unexpected", "skipped"])
    assert.equal(run.stats[key], 0, `Non-clean browser run: ${key}`);
  const { summary } = await generateReport({ run: run.stats });
  const details = JSON.parse(await readFile("coverage-e2e/report/coverage-final.json", "utf8"));
  const knownBranches = [
    { file: "src/App.tsx", line: 216, type: "IfStatement", arm: 0 },
    { file: "src/features/auth/use-auth-actions.ts", line: 129, type: "ConditionalExpression", arm: 0 }
  ];
  for (const known of knownBranches) {
    const entry = Object.values(details).find(
      item => item.path === known.file || item.path.endsWith("/" + known.file)
    );
    assert.ok(entry, `Missing known exercised file: ${known.file}`);
    const id = Object.keys(entry.branchMap).find(id => {
      const branch = entry.branchMap[id];
      return branch.loc.start.line === known.line && branch.type === known.type;
    });
    assert.ok(id !== undefined, `Known exercised branch not mapped: ${known.file}:${known.line}`);
    const count = entry.b[id][known.arm];
    assert.ok(count > 0, `Executed E2E branch incorrectly marked uncovered: ${known.file}:${known.line}`);
    console.log("KNOWN_COVERED_BRANCH_VERIFIED=" + JSON.stringify({ ...known, count }));
  }
  for (const file of ["src/App.tsx", "src/main.tsx", "src/features/admin/admin-page.tsx"]) {
    assert.ok(
      summary.files.some(item => item.file === file && item.lines.covered > 0),
      `Executed source was not mapped: ${file}`
    );
  }
}
