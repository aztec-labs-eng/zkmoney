/**
 * What the page posts to the ingest. playwright.config.ts points the wallet at an origin nothing
 * listens on, so a spec that wants the rows answers for it.
 */
import type { Page } from "@playwright/test"

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type",
}

/** Intercept every request to the ingest's /events (incl. CORS preflights). */
export async function interceptEvents(
  page: Page,
  onRequest: (method: string, body?: unknown) => void,
) {
  await page.route("**/events", async (route) => {
    const req = route.request()
    onRequest(req.method(), req.method() === "POST" ? req.postDataJSON() : undefined)
    await route.fulfill({ status: 204, headers: CORS })
  })
}
