import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test } from "../support/test"
import { addVirtualAuthenticator, FLOW_TIMEOUT } from "../support/browser"
import { onboard } from "../support/onboarding"
import { interceptEvents } from "../support/telemetry"
import { homeScreen } from "../support/wallet"

// The consent gate end to end, through the REAL modal → config → fireEvent transport. The wallet
// asks once the tag is confirmed, so these specs drive onboard() and intercept the ingest baked by
// playwright.config.ts — nothing listens on it. The gate covers usage events; the onboarding
// stream and the signup's passkey steps carry no identifier and are sent whatever the answer.

test("consent granted: usage events post to the ingest API", async ({ context, page }) => {
  test.setTimeout(FLOW_TIMEOUT)
  const events: Record<string, unknown>[] = []
  await interceptEvents(page, (method, body) => {
    if (method === "POST") events.push(body as Record<string, unknown>)
  })
  await addVirtualAuthenticator(context, page)
  const attribution = page.waitForResponse((r) => r.url().includes("/domain/invite/attribute"), {
    timeout: FLOW_TIMEOUT,
  })

  // An invite link from an X post; the signup then opens on its own page load.
  await page.goto("/?invite=k7mv2xq&utm_source=x-post")
  // `load` fires before the dynamically imported entry saves the landing's attribution.
  await page.waitForFunction(() => localStorage.getItem("webwallet.attribution") !== null)
  await onboard(page, suiteHandle("ag"), FLOW_TIMEOUT, { consent: "grant" })

  // The signup's steps went on the onboarding stream, attributed to the landing; the next boot is
  // a usage event.
  const attributed = { channel: "invite", source: "x-post" }
  for (const event of ["onboarding_started", "onboarding_account_created", "wallet_entered"]) {
    expect(
      events.find((e) => e.event === event),
      event,
    ).toMatchObject({
      platform: "web-signup",
      props: attributed,
    })
  }
  expect(events.find((e) => e.event === "wallet_entered")).toMatchObject({
    props: { entry: "link" },
  })
  // The invite reached account-service before the tag registered: an unknown code, not a 409.
  const response = await attribution
  expect(response.status()).toBe(404)
  expect(await response.json()).toEqual({ error: "invite_code_unknown" })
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
  await expect(homeScreen(page)).toBeVisible({ timeout: FLOW_TIMEOUT })
  await expect(share).toHaveCount(0)
  expect(identified()).toEqual([])
})
