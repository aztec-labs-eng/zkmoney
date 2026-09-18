import { suiteHandle } from "../../../../scripts/e2e/suite-client"
import { expect, test, type Page } from "@playwright/test"
import { addVirtualAuthenticator, FLOW_TIMEOUT } from "../support/browser"
import { onboard } from "../support/onboarding"

// The consent gate end to end, through the REAL modal → config → fireEvent
// transport. The prompt is the last step of signup ("Let's go!" on the carousel),
// so these specs drive onboard() and intercept the ingest baked by
// playwright.config.ts — nothing listens on it.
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

test("consent granted: the funnel entry posts to the ingest API", async ({ context, page }) => {
  test.setTimeout(FLOW_TIMEOUT)
  const events: Record<string, unknown>[] = []
  await interceptEvents(page, (method, body) => {
    if (method === "POST") events.push(body as Record<string, unknown>)
  })
  await addVirtualAuthenticator(context, page)

  await onboard(page, suiteHandle("ag"), FLOW_TIMEOUT, { consent: "grant" })

  // The funnel starts at the decision: onboarding_started fires once the prompt is answered.
  await expect.poll(() => events.map((e) => e.event)).toContain("onboarding_started")
  expect(events.find((e) => e.event === "onboarding_started")).toMatchObject({
    platform: "web",
    session_id: expect.any(String),
    props: { has_claim_link: true },
  })
})

test("consent declined: nothing is ever sent and the decline persists", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT)
  const attempts: string[] = []
  await interceptEvents(page, (method) => attempts.push(method))
  await addVirtualAuthenticator(context, page)

  await onboard(page, suiteHandle("ad"), FLOW_TIMEOUT, { consent: "decline" })
  const share = page.getByRole("button", { name: "Share anonymous data" })
  await expect(share).toHaveCount(0)
  expect(attempts).toEqual([])

  // Decline persisted: /claim with asked=true does not re-prompt, and the closed gate
  // still sends nothing. The invitation page itself does not wait on a PXE reboot.
  await page.goto("/claim")
  await expect(page.getByRole("heading", { name: "You're in!" })).toBeVisible({ timeout: 30_000 })
  await expect(share).toHaveCount(0)
  expect(attempts).toEqual([])
})
