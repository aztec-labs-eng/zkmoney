import type { Page } from "@playwright/test"

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type",
}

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
