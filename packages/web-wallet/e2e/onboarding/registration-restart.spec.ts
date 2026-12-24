import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import type { CDPSession, Route } from "@playwright/test"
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

/** The one of the two authenticators that answers the next prompt; the other never sees a touch. */
async function answering(cdp: CDPSession, on: string, off: string): Promise<void> {
  await cdp.send("WebAuthn.setAutomaticPresenceSimulation", {
    authenticatorId: off,
    enabled: false,
  })
  await cdp.send("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId: on, enabled: true })
}

/**
 * A sign-up with a backup passkey whose broadcast never lands leaves no account record. A sign-in
 * with the sign-up passkey on a wiped browser restarts that sign-up at its passkey-ready card, where
 * "Use existing backup" picks the backup the first run made. The account is then the first run's:
 * once its broadcast lands, the deposit opens at the registration address the first run predicted,
 * for the same L2 account. Each passkey sits on its own authenticator, so each prompt is answered by
 * the one passkey it names.
 */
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
  // No broadcast reaches the node, so no account record names the passkeys.
  const toNode = (url: URL) => url.origin === new URL(nodeUrl()).origin
  const dropSends = (route: Route) =>
    /"method":"\w*sendTx"/.test(route.request().postData() ?? "") ? route.abort() : route.fallback()
  await context.route(toNode, dropSends)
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
  // The sign-in names the tag, as the claim link's does: account-service's test mode never offers
  // the step that confirms a reservation's tag, so only a tag the attempt names resumes one.
  await page.goto(`/enter?handle=${handle}`)
  await continueSignIn(page, 180_000)

  // No record names the key, so the sign-in approves twice, and account-service's claim records
  // pick the account. It lands on the restarted sign-up's passkey-ready card, rather than Home's
  // deposit for a one-passkey account.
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

  // Home's deposit, as a sign-up's: its coin step's Continue opens the address step. The click waits
  // for the sheet the claim reopens to settle.
  await coinStep.getByTestId("deposit-coin-continue").click({ timeout: 180_000 })
  // The broadcast posts what recovers the address, so the sheet withholds it while none lands.
  await expect(page.getByTestId("broadcast-status")).toHaveAttribute("data-status", "retrying", {
    timeout: 60_000,
  })
  const address = page.getByTestId("deposit-address")
  await expect(address).toHaveCount(0)
  await context.unroute(toNode, dropSends)
  // The wallet may retry by itself first, which takes the button away.
  const publish = page.getByTestId("broadcast-retry")
  await expect(async () => {
    if (await publish.isVisible()) await publish.click({ timeout: 5_000 })
    await expect(address).toBeVisible({ timeout: 30_000 })
  }).toPass({ timeout: 180_000 })
  expect((await address.getAttribute("title"))!.toLowerCase()).toBe(first.sipaAddress.toLowerCase())
  const restarted = (await pendingRegistrationRecord(page))!
  expect(restarted.l2Address.toLowerCase()).toBe(first.l2Address.toLowerCase())
  expect(restarted.sipaAddress.toLowerCase()).toBe(first.sipaAddress.toLowerCase())
})
