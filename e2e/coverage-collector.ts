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

  private capture(page: Page): Promise<void> {
    if (!this.captures.has(page)) {
      const number = this.captures.size;
      this.captures.set(
        page,
        (async () => {
          try {
            await this.start(page);
            const entries = (await page.coverage.stopJSCoverage()).filter(entry => {
              try {
                return /\/src\/.*\.tsx?$/.test(new URL(entry.url).pathname);
              } catch {
                return false;
              }
            });
            this.scripts += entries.length;
            await mkdir(this.directory, { recursive: true });
            await writeFile(join(this.directory, `page-${number}.json`), JSON.stringify(entries));
            this.finished.add(page);
          } catch (error) {
            this.errors.push(String(error));
            throw error;
          }
        })()
      );
    }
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
        navigations: this.navigations,
        errors: this.errors
      };
      await writeFile(join(this.directory, "manifest.json"), JSON.stringify(manifest, null, 2));
      if (!manifest.complete) throw new Error("Incomplete browser coverage; inspect the collection manifest");
    }
  }
}
