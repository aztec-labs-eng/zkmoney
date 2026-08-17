import { expect, test, type Page } from "@playwright/test"

// The consent gate end to end, through the REAL modal → config → fireEvent
// transport: granting fires the funnel entry to the ingest API; declining
// persists and nothing ever reaches the wire. The ingest is the fake origin
// baked by playwright.config.ts — intercepted here, so no server runs.
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type",
}

/** Intercept every request to the ingest's /events (incl. CORS preflights). */
async function interceptEvents(page: Page, onRequest: (method: string, body?: unknown) => void) {
  await page.route("**/events", async (route) => {
    const req = route.request()
    onRequest(req.method(), req.method() === "POST" ? req.postDataJSON() : undefined)
    await route.fulfill({ status: 204, headers: CORS })
  })
}

test("consent granted: the funnel entry posts to the ingest API", async ({ page }) => {
  const events: Record<string, unknown>[] = []
  await interceptEvents(page, (method, body) => {
    if (method === "POST") events.push(body as Record<string, unknown>)
  })

  await page.goto("/claim/consenttest")
  await page.getByRole("button", { name: "Share anonymous data" }).click()

  // The funnel starts at the decision: onboarding_started fires once asked flips.
  await expect.poll(() => events.map((e) => e.event)).toContain("onboarding_started")
  expect(events.find((e) => e.event === "onboarding_started")).toMatchObject({
    platform: "web",
    session_id: expect.any(String),
    props: { has_claim_link: true },
  })
})

test("consent declined: nothing is ever sent and the decline persists", async ({ page }) => {
  const attempts: string[] = []
  await interceptEvents(page, (method) => attempts.push(method))

  await page.goto("/claim/consenttest")
  const share = page.getByRole("button", { name: "Share anonymous data" })
  await expect(share).toBeVisible()
  await page.getByRole("button", { name: "No thanks" }).click()
  await expect(share).toBeHidden()

  // Decline persisted: reload re-runs the funnel-entry effect with asked=true,
  // no re-prompt — and by the time the landing re-renders, any wrongly fired
  // request would have been intercepted above.
  await page.reload()
  // The landing sits behind AccountGate, so this waits out a full PXE re-boot:
  // ~15s on CI runners (vs ~3s from a fresh context, since the reload interrupts
  // the first boot mid-flight). Budget it like a boot, not like a render.
  await expect(page.getByText("is yours to claim")).toBeVisible({ timeout: 120_000 })
  await expect(share).toBeHidden()
  expect(attempts).toEqual([])
})
