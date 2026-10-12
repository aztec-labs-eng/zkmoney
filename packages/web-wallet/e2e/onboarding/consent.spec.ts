import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test, type Page } from "@playwright/test"
import { addVirtualAuthenticator, FLOW_TIMEOUT } from "../support/browser"
import { onboard } from "../support/onboarding"

// The consent gate end to end, through the REAL modal → config → fireEvent transport. The wallet
// asks once the tag is confirmed, so these specs drive onboard() and intercept the ingest baked by
// playwright.config.ts — nothing listens on it. The gate covers usage events; the onboarding
// stream and the signup's passkey steps carry no identifier and are sent whatever the answer.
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

test("consent granted: usage events post to the ingest API", async ({ context, page }) => {
  test.setTimeout(FLOW_TIMEOUT)
  const events: Record<string, unknown>[] = []
  await interceptEvents(page, (method, body) => {
    if (method === "POST") events.push(body as Record<string, unknown>)
  })
  await addVirtualAuthenticator(context, page)

  await onboard(page, suiteHandle("ag"), FLOW_TIMEOUT, { consent: "grant" })

  // The signup's steps went on the onboarding stream; the next boot is a usage event.
  expect(events.find((e) => e.event === "wallet_entered")).toMatchObject({
    platform: "web-signup",
    props: { entry: "link" },
  })
  expect(events.find((e) => e.event === "wallet_entered")).not.toHaveProperty("session_id")
  await page.reload()
  await expect
    .poll(() => events.find((e) => e.event === "pxe_boot_completed"), { timeout: FLOW_TIMEOUT })
    .toMatchObject({ platform: "web", session_id: expect.any(String) })
})

/**
 * A declined browser still reports its signup's steps, because those carry no identifier of ours.
 * What the decline guarantees is that nothing naming this browser leaves.
 */
test("consent declined: only identifier-free signup events are sent, and the decline persists", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT)
  const posts: Record<string, unknown>[] = []
  await interceptEvents(page, (method, body) => {
    if (method === "POST") posts.push(body as Record<string, unknown>)
  })
  await addVirtualAuthenticator(context, page)

  /** Anything not on the signup platform, or that names this browser. */
  const identified = () =>
    posts.filter((body) => {
      const props = (body.props ?? {}) as Record<string, unknown>
      return (
        body.platform !== "web-signup" ||
        body.session_id !== undefined ||
        props.viewport !== undefined
      )
    })

  await onboard(page, suiteHandle("ad"), FLOW_TIMEOUT, { consent: "decline" })
  const share = page.getByRole("button", { name: "Share anonymous data" })
  await expect(share).toHaveCount(0)
  // The signup's own steps report, and nothing else does.
  await expect.poll(() => posts.length).toBeGreaterThan(0)
  expect(identified()).toEqual([])

  // Decline persisted: a reload with asked=true does not re-prompt, and the closed gate still sends
  // nothing that names this browser.
  await page.reload()
  await expect(page.getByText(/^(Balance|Main account)$/i)).toBeVisible({ timeout: FLOW_TIMEOUT })
  await expect(share).toHaveCount(0)
  expect(identified()).toEqual([])
})
