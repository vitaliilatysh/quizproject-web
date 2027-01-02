import { type APIResponse, type Page } from "@playwright/test";

/** Let the real API answer, but deliver that answer only after the test changes context. */
export async function holdNextResponse(page: Page, path: string, status?: number) {
  let release!: () => void;
  const released = new Promise<void>(resolve => {
    release = resolve;
  });
  let arrived!: (response: APIResponse) => void;
  const started = new Promise<APIResponse>(resolve => {
    arrived = resolve;
  });
  let delivered!: () => void;
  const finished = new Promise<void>(resolve => {
    delivered = resolve;
  });
  await page.route(
    url => url.pathname === path,
    async route => {
      const response = await route.fetch();
      arrived(response);
      await released;
      await route.fulfill(
        status === undefined
          ? { response }
          : {
              response,
              status,
              json: { status, message: "An obsolete request was refused", path }
            }
      );
      delivered();
    },
    { times: 1 }
  );
  return { started, release, finished };
}

/** Flush rendering after a deliberately released response, without a fixed sleep. */
export async function settleReleasedResponse(page: Page): Promise<void> {
  await page.evaluate(
    () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  );
}
