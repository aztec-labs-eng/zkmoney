import { expect, test, type Page } from "@playwright/test"
import { mineBlocks, warpChainBy } from "../support/chain"
import {
  addVirtualAuthenticator,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  raceErrorModal,
} from "../support/browser"
import { fundWalletBalance } from "../support/l1"
import { hasCachedNameClaim, onboard } from "../support/onboarding"

// The paylink rail on the REAL (oxide/asserted) token, end to end:
// onboard (ClaimFPC subscription) → fund via the bridge's stored-unclaimed-
// deposit rail (L1 portal deposit; the browser PXE stores the hint and the
// first spend claims it lazily IN the same tx) → create a DIRECT link
// (ClaimFPC-sponsored, TEE-attested deposit on a counterfactual escrow,
// single sim, in-browser proof) → claim it (sponsored claim(recipient),
// recipient-authorized) → create an EMAIL-locked link on the same rail
// (escrow bound to the recipient email's hash; web is create-only — claiming
// an email link is app-side, so the link view shows the lock and no claim
// CTA) → wait out the e2e-shortened email claim window and RECLAIM the
// escrow (sponsored, sender-authorized refund). Requires the mock enclave
// registered (--with-enclave). Reaching "Claimed" proves both sponsored TEE
// txs mined and the escrow paid.
// Mirror VITE_E2E_EMAIL_CLAIM_WINDOW_SECONDS / VITE_E2E_PAYLINK_GRACE_SECONDS in
// playwright.config.ts — the windows the e2e build bakes in so the creator's grace cancel and
// post-expiry reclaim are both reachable inside a test.
const EMAIL_CLAIM_WINDOW_SECONDS = 1200
const GRACE_SECONDS = 600
// The browser PXE reads a note only once the chain tip is this many blocks past the block that
// carries it; under --no-ticker nothing else mines, so the spec drives the tip itself.
const PXE_NOTE_LAG_BLOCKS = 2
const FUND_AMOUNT = 100n * 10n ** 18n

test("paylink: sponsored create → sponsored claim", async ({ context, page }) => {
  test.setTimeout(FLOW_TIMEOUT)
  const handle = `pl${Date.now().toString(36)}`
  forwardBrowserProblems(page)
  await addVirtualAuthenticator(context, page)
  await context.grantPermissions(["clipboard-read", "clipboard-write"])

  const address = await onboard(page, handle, FLOW_TIMEOUT)

  await fundWalletBalance(page, address, FUND_AMOUNT)

  // Create: payment-link card → amount → confirm → sponsored deposit (one
  // passkey signature covers the escrow's funding pull; the proof runs
  // in-browser). The ClaimFPC subscribe (+ account setup) landed with the
  // registration broadcast during onboarding, so this tx rides `sponsor`.
  await page.getByRole("button", { name: "Create payment link" }).click()
  await page.getByLabel("Amount", { exact: true }).fill("5")
  await page.getByRole("button", { name: "Next" }).click()
  await page.getByRole("button", { name: "Confirm" }).click()
  await expect(page.getByText("Charged amount")).toBeVisible()
  // The CTA reads "Connecting…" until the background TEE signer connect lands.
  // Assert it flips within a bounded window — a bricked connect should fail
  // here in minutes, not eat the whole test timeout on the click below.
  await expect(page.getByTestId("paylink-create")).toBeEnabled({
    timeout: 180_000,
  })
  await page.getByTestId("paylink-create").click()
  // Success is the created link's own detail sheet over Activity.
  await raceErrorModal(page, "Additional information")
  // `sponsor` reverts without a subscription note, so the sponsored create + claim landing is what
  // proves the subscribe. The NameClaim artifacts are deliberately KEPT: the subscription
  // nullifier is siloed per FPC instance, so they subscribe again on the next one.
  expect(await hasCachedNameClaim(page, address)).toBe(true)

  // ── Grace: the creator's own detail sheet offers Cancel while `from_claimable` is ahead of
  // chain time. The sheet's status refresh reads the escrow note, so let the PXE catch up first.
  // Then cancel — a ClaimFPC-sponsored, sender-authorized refund inside the refund window.
  await mineBlocks(PXE_NOTE_LAG_BLOCKS)
  await page.getByRole("button", { name: "Cancel paylink" }).click({ timeout: 120_000 })
  await page.getByRole("button", { name: "Cancel link" }).click()
  await raceErrorModal(page, "Link cancelled")
  await page.getByRole("button", { name: "Done" }).click()
  await goHome(page)

  // ── A second direct link, this time claimed. This browser is the creator, so during grace the
  // link view offers it Cancel (never Claim); once the chain clock crosses `from_claimable` the
  // creator can no longer cancel and, like any holder of the link, may claim it.
  await page.getByRole("button", { name: "Create payment link" }).click()
  await page.getByLabel("Amount", { exact: true }).fill("5")
  await page.getByRole("button", { name: "Next" }).click()
  await page.getByRole("button", { name: "Confirm" }).click()
  await expect(page.getByTestId("paylink-create")).toBeEnabled({ timeout: 180_000 })
  await page.getByTestId("paylink-create").click()
  await raceErrorModal(page, "Additional information")

  // View: the link is self-contained in the fragment. Amounts render at the
  // token's real decimals (formatUnits), so 5 tokens display as "$5".
  await openCopiedLink(page)
  await expect(page.getByText("$5", { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText("Unclaimed")).toBeVisible({ timeout: 60_000 })
  await expect(page.getByText("not claimable yet")).toBeVisible({ timeout: 60_000 })
  await expect(page.getByRole("button", { name: "Cancel link" })).toBeVisible()
  await expect(page.getByTestId("link-claim")).toHaveCount(0)

  // Warp the chain past the grace window; the 1s chain-time poll flips the CTA without a reload.
  await warpChainBy(GRACE_SECONDS + 5)
  // Claim: sponsored, payout to the active account.
  await page.getByTestId("link-claim").click({ timeout: 60_000 })
  await raceErrorModal(page, "Claimed to your account")

  // ── Email-locked create on the same sponsored rail. The escrow binds the
  // recipient email's hash + the zkJWT vkey + the OidcKeyRegistry; web is
  // create-only, so the link view must show the lock and offer NO claim CTA.
  await page.getByRole("button", { name: "Go to wallet" }).click()
  await page.getByRole("button", { name: "Create payment link" }).click()
  await page.getByLabel("Amount", { exact: true }).fill("3")
  await page.getByRole("button", { name: "Next" }).click()
  await page.getByRole("switch").click()
  await page.getByPlaceholder("recipient@example.com").fill("friend@example.com")
  await page.getByRole("button", { name: "Confirm" }).click()
  await expect(page.getByText("Validation")).toBeVisible()
  await expect(page.getByText("friend@example.com")).toBeVisible()
  await expect(page.getByTestId("paylink-create")).toBeEnabled({
    timeout: 180_000,
  })
  await page.getByTestId("paylink-create").click()
  await raceErrorModal(page, "Additional information")

  // View: flavor + email hint decode from the fragment alone; claiming is handed off to the app.
  // Nothing has advanced the chain clock since the link was created, so the window is still open.
  await openCopiedLink(page)
  await expect(page.getByText("locked to friend@example.com")).toBeVisible({ timeout: 60_000 })
  await expect(page.getByText("Unclaimed", { exact: true })).toBeVisible({ timeout: 60_000 })
  await expect(page.getByRole("button", { name: "Claim privately" })).toHaveCount(0)
  await expect(page.getByTestId("link-copy")).toBeVisible()

  // ── Drive the expiry by warping the chain exactly past the window, rather than mining blocks
  // and depending on how much clock each one happens to carry.
  await warpChainBy(EMAIL_CLAIM_WINDOW_SECONDS * 2)
  // ── Reclaim: reload (the MSK is memory-lost, so the creator re-unlocks with the passkey) and
  // reclaim the escrow — a ClaimFPC-sponsored, sender-authorized expired-branch refund.
  await page.reload()
  await expect(page.getByText("expired unclaimed")).toBeVisible({ timeout: 60_000 })
  await page.getByRole("button", { name: "Sign in with passkey" }).click()
  await expect(page.getByRole("button", { name: "Reclaim funds" })).toBeVisible({
    timeout: 120_000,
  })
  await page.getByRole("button", { name: "Reclaim funds" }).click()
  await raceErrorModal(page, "Refunded to your account")
})

/** In-app return to Home (no reload — a reload would memory-lose the MSK). */
async function goHome(page: Page) {
  await page.evaluate(() => {
    history.pushState(null, "", "/")
    dispatchEvent(new PopStateEvent("popstate"))
  })
  await expect(page.getByRole("button", { name: "Create payment link" })).toBeVisible({
    timeout: 30_000,
  })
}

/**
 * From the created link's detail sheet: copy the claim URL and open it in-app. An in-app push (not
 * `page.goto`) keeps the unlocked session — a reload would memory-lose the MSK.
 */
async function openCopiedLink(page: Page) {
  await page.getByRole("button", { name: "Copy paylink" }).click()
  const url = await page.evaluate(() => navigator.clipboard.readText())
  expect(url).toContain("/link#")
  await page.evaluate((href) => {
    history.pushState(null, "", href)
    dispatchEvent(new PopStateEvent("popstate"))
  }, url)
}
