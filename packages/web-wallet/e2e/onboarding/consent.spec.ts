import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test } from "../support/test"
import { addVirtualAuthenticator, FLOW_TIMEOUT } from "../support/browser"
import { onboard } from "../support/onboarding"
import { interceptEvents } from "../support/telemetry"
import { homeScreen } from "../support/wallet"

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

  await page.goto("/?invite=k7mv2xq&utm_source=x-post")
  await page.waitForFunction(() => localStorage.getItem("webwallet.attribution") !== null)
  await onboard(page, suiteHandle("ag"), FLOW_TIMEOUT, { consent: "grant" })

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
  const response = await attribution
  expect(response.status()).toBe(404)
  expect(await response.json()).toEqual({ error: "invite_code_unknown" })
  expect(events.find((e) => e.event === "wallet_entered")).not.toHaveProperty("session_id")
  await page.reload()
  await expect
    .poll(() => events.find((e) => e.event === "pxe_boot_completed"), { timeout: FLOW_TIMEOUT })
    .toMatchObject({ platform: "web", session_id: expect.any(String) })
})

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
  const share = page.getByRole("button", { name: "Share usage data" })
  await expect(share).toHaveCount(0)
  await expect.poll(() => posts.length).toBeGreaterThan(0)
  expect(identified()).toEqual([])

  await page.reload()
  await expect(homeScreen(page)).toBeVisible({ timeout: FLOW_TIMEOUT })
  await expect(share).toHaveCount(0)
  expect(identified()).toEqual([])
})
