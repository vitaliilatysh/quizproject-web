import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Browser, BrowserContext, Page } from "@playwright/test";

/** Collect every page, including contexts created directly by role fixtures. */
export class BrowserCoverage {
  private browser: Browser;
  private directory: string;
  private originalNewContext: Browser["newContext"];
  private contexts = new Set<BrowserContext>();
  private starts = new Map<Page, Promise<void>>();
  private captures = new Map<Page, Promise<void>>();
  private finished = new Set<Page>();
  private checkpoints = new Map<Page, Promise<void>>();
  private snapshots = 0;
  private errors: string[] = [];
  private scripts = 0;
  private navigations = 0;

  constructor(browser: Browser, directory: string) {
    this.browser = browser;
    this.directory = directory;
    this.originalNewContext = browser.newContext;
    browser.newContext = async options => {
      const context = await this.originalNewContext.call(browser, options);
      this.contexts.add(context);
      const newPage = context.newPage.bind(context);
      const close = context.close.bind(context);
      context.on("page", page => {
        void this.start(page).catch(error => this.errors.push(String(error)));
      });
      context.newPage = async () => {
        const page = await newPage();
        await this.start(page);
        return page;
      };
      context.close = async (...args) => {
        try {
          await Promise.all(context.pages().map(page => this.capture(page)));
        } finally {
          await close(...args);
        }
      };
      return context;
    };
  }

  assertContext(context: BrowserContext): void {
    if (!this.contexts.has(context)) throw new Error("A test context escaped coverage collection");
  }

  private start(page: Page): Promise<void> {
    if (!this.starts.has(page)) {
      this.starts.set(
        page,
        (async () => {
          await page.coverage.startJSCoverage({ resetOnNavigation: false });
          const beforeNavigation = async <T>(operation: () => Promise<T>): Promise<T> => {
            await this.snapshot(page, false);
            return operation();
          };
          const goto = page.goto.bind(page);
          const reload = page.reload.bind(page);
          const goBack = page.goBack.bind(page);
          const goForward = page.goForward.bind(page);
          page.goto = (...args) => beforeNavigation(() => goto(...args));
          page.reload = (...args) => beforeNavigation(() => reload(...args));
          page.goBack = (...args) => beforeNavigation(() => goBack(...args));
          page.goForward = (...args) => beforeNavigation(() => goForward(...args));
          const close = page.close.bind(page);
          page.close = async (...args) => {
            try {
              await this.capture(page);
            } finally {
              await close(...args);
            }
          };
          page.on("framenavigated", frame => {
            if (frame === page.mainFrame()) this.navigations += 1;
          });
          page.on("close", () => {
            if (!this.finished.has(page)) this.errors.push("A page closed before its coverage was saved");
          });
        })()
      );
    }
    return this.starts.get(page)!;
  }

  private snapshot(page: Page, final: boolean): Promise<void> {
    const previous = this.checkpoints.get(page) ?? Promise.resolve();
    const current = previous.then(async () => {
      if (this.finished.has(page)) return;
      try {
        await this.start(page);
        const collected = await page.coverage.stopJSCoverage();
        // Resume before file I/O; the navigation itself starts only afterwards.
        if (!final) await page.coverage.startJSCoverage({ resetOnNavigation: false });
        const entries = collected.filter(entry => {
          try {
            return /\/src\/.*\.tsx?$/.test(new URL(entry.url).pathname);
          } catch {
            return false;
          }
        });
        const number = this.snapshots++;
        this.scripts += entries.length;
        await mkdir(this.directory, { recursive: true });
        await writeFile(join(this.directory, `page-${number}.json`), JSON.stringify(entries));
        if (final) this.finished.add(page);
      } catch (error) {
        this.errors.push(String(error));
        throw error;
      }
    });
    this.checkpoints.set(page, current);
    return current;
  }

  private capture(page: Page): Promise<void> {
    if (!this.captures.has(page)) this.captures.set(page, this.snapshot(page, true));
    return this.captures.get(page)!;
  }

  async finish(): Promise<void> {
    try {
      for (const context of this.browser.contexts()) {
        this.assertContext(context);
        await Promise.all(context.pages().map(page => this.capture(page)));
      }
    } catch (error) {
      this.errors.push(String(error));
    } finally {
      this.browser.newContext = this.originalNewContext;
      await mkdir(this.directory, { recursive: true });
      const manifest = {
        complete: this.errors.length === 0 && this.finished.size === this.starts.size,
        contexts: this.contexts.size,
        pages: this.starts.size,
        capturedPages: this.finished.size,
        scripts: this.scripts,
        snapshots: this.snapshots,
        navigations: this.navigations,
        errors: this.errors
      };
      await writeFile(join(this.directory, "manifest.json"), JSON.stringify(manifest, null, 2));
      if (!manifest.complete) throw new Error("Incomplete browser coverage; inspect the collection manifest");
    }
  }
}
