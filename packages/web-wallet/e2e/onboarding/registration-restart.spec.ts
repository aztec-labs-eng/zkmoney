import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import type { CDPSession } from "@playwright/test"
import { expect, test } from "../support/test"
import {
  addVirtualAuthenticator,
  afterApprovingAgain,
  continueSignIn,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  wipeBrowserData,
} from "../support/browser"
import { nodeUrl } from "../support/chain"
import { pendingRegistrationRecord, signUpToBroadcast } from "../support/onboarding"

async function answering(cdp: CDPSession, on: string, off: string): Promise<void> {
  await cdp.send("WebAuthn.setAutomaticPresenceSimulation", {
    authenticatorId: off,
    enabled: false,
  })
  await cdp.send("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId: on, enabled: true })
}

test("a sign-in to a registration with no record restarts it, and its existing backup keeps the first account", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT)
  const handle = suiteHandle("rxb")
  const signUp = await addVirtualAuthenticator(context, page)
  const { authenticatorId: backup } = await addVirtualAuthenticator(context, page)
  const { cdp } = signUp
  await answering(cdp, signUp.authenticatorId, backup)
  forwardBrowserProblems(page, "sign-up device")
  await context.route(
    (url) => url.origin === new URL(nodeUrl()).origin,
    (route) =>
      /"method":"\w*sendTx"/.test(route.request().postData() ?? "")
        ? route.abort()
        : route.fallback(),
  )
  const first = await signUpToBroadcast(page, handle, {
    broadcast: false,
    afterPasskey: async (p) => {
      await p.getByTestId("signup-ready-backup").click({ timeout: 180_000 })
      await answering(cdp, backup, signUp.authenticatorId)
      await p.getByTestId("signup-backup-add").click()
      const proceed = p.getByTestId("signup-account-ready-continue")
      await expect(proceed).toBeVisible({ timeout: 180_000 })
      await answering(cdp, signUp.authenticatorId, backup)
      await proceed.click()
    },
  })
  expect(first.broadcast).toBe(false)
  for (const authenticatorId of [signUp.authenticatorId, backup]) {
    const { credentials } = await cdp.send("WebAuthn.getCredentials", { authenticatorId })
    expect(credentials, "each authenticator holds one of the two passkeys").toHaveLength(1)
  }

  await wipeBrowserData(context, page)
  forwardBrowserProblems(page, "new device")
  await page.goto("/")
  await expect(page.getByTestId("create-wallet")).toBeVisible({ timeout: 180_000 })
  await page.goto(`/enter?handle=${handle}`)
  await continueSignIn(page, 180_000)

  const existing = page.getByTestId("signup-ready-existing-backup")
  const coinStep = page
    .getByRole("dialog")
    .filter({ has: page.getByTestId("deposit-coin-continue") })
  const home = page.getByTestId("activation-deposit")
  await afterApprovingAgain(page, existing.or(coinStep).or(home).first(), 180_000)
  expect(
    await existing.isVisible(),
    "the sign-in skipped the backup into a one-passkey account",
  ).toBe(true)
  const resumed = new URL(page.url())
  expect(resumed.pathname).toBe(`/claim/${handle}`)
  expect(resumed.searchParams.get("restart")).toBe("1")

  await answering(cdp, backup, signUp.authenticatorId)
  await existing.click()
  const proceed = page.getByTestId("signup-account-ready-continue")
  await expect(proceed).toBeVisible({ timeout: 180_000 })
  await answering(cdp, signUp.authenticatorId, backup)
  await proceed.click()

  await coinStep.getByTestId("deposit-coin-continue").click({ timeout: 180_000 })
  const address = page.getByTestId("deposit-address")
  await expect(address).toBeVisible({ timeout: 60_000 })
  expect((await address.getAttribute("title"))!.toLowerCase()).toBe(first.sipaAddress.toLowerCase())
  const restarted = (await pendingRegistrationRecord(page))!
  expect(restarted.l2Address.toLowerCase()).toBe(first.l2Address.toLowerCase())
  expect(restarted.sipaAddress.toLowerCase()).toBe(first.sipaAddress.toLowerCase())
})
