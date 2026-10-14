import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test, type Page } from "@playwright/test"
import { addVirtualAuthenticator, FLOW_TIMEOUT } from "../support/browser"
import { onboard } from "../support/onboarding"

// The consent gate end to end, through the REAL modal → config → fireEvent transport. The prompt
// is the last step of signup (after "All set!"), so these specs drive onboard() and
// intercept the ingest baked by playwright.config.ts — nothing listens on it. The gate covers
// everything except a passkey step the signup flow opened, which carries no identifier and is sent
// whatever the answer.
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

  // A first signup is first seen as it enters the wallet with consent. Its start fired before the
  // answer, behind the closed gate, and is never sent after it.
  await expect.poll(() => events.map((e) => e.event)).toContain("wallet_entered")
  expect(events.find((e) => e.event === "wallet_entered")).toMatchObject({
    platform: "web",
    session_id: expect.any(String),
    props: { has_claim_link: true, entry: "link" },
  })
  expect(events.map((e) => e.event)).not.toContain("onboarding_started")
})

/**
 * A declined browser still reports the passkey steps of its own signup, because those carry no
 * identifier of ours — the accepted cost of deciding by the attempt's flow rather than by the
 * consent answer. What the decline still guarantees is that nothing naming this browser leaves.
 */
test("consent declined: only the identifier-free signup ping is sent, and the decline persists", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT)
  const posts: Record<string, unknown>[] = []
  await interceptEvents(page, (method, body) => {
    if (method === "POST") posts.push(body as Record<string, unknown>)
  })
  await addVirtualAuthenticator(context, page)

  /** Anything that is not a signup passkey result, or that names this browser. */
  const identified = () =>
    posts.filter((body) => {
      const props = (body.props ?? {}) as Record<string, unknown>
      return (
        body.event !== "passkey_ceremony" ||
        body.platform !== "web-signup" ||
        body.session_id !== undefined ||
        props.viewport !== undefined
      )
    })

  await onboard(page, suiteHandle("ad"), FLOW_TIMEOUT, { consent: "decline" })
  const share = page.getByRole("button", { name: "Share anonymous data" })
  await expect(share).toHaveCount(0)
  // The signup's own creation reports, and nothing else does.
  await expect.poll(() => posts.length).toBeGreaterThan(0)
  expect(identified()).toEqual([])

  // Decline persisted: /claim with asked=true does not re-prompt, and the closed gate still sends
  // nothing of its own. The invitation page itself does not wait on a PXE reboot.
  const beforeReturn = posts.length
  await page.goto("/claim")
  await expect(page.getByRole("heading", { name: "Create your wallet" })).toBeVisible({
    timeout: 30_000,
  })
  await expect(share).toHaveCount(0)
  expect(posts.length).toBe(beforeReturn)
  expect(identified()).toEqual([])
})
