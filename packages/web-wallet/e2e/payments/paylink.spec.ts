import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test, type Page } from "@playwright/test"
import { mineBlocks, warpChainBy } from "../support/chain"
import {
  addVirtualAuthenticator,
  unlockIfLocked,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  raceErrorModal,
} from "../support/browser"
import { fundWalletBalance } from "../support/l1"
import { hasCachedNameClaim, onboard } from "../support/onboarding"

// The paylink rail on the REAL (oxide/asserted) token, end to end, between two onboarded
// browsers: the creator onboards (the broadcast rail's subscribe alone) → funds via the bridge's
// stored-unclaimed-deposit rail (L1 portal deposit; the browser PXE stores the hint and the first
// spend claims it lazily IN the same tx) → creates a DIRECT link (ClaimFPC-sponsored, TEE-attested
// deposit on a counterfactual escrow, single sim, in-browser proof) and CANCELS it inside its
// grace window (sponsored, sender-authorized refund) → creates a second direct link, which the
// creator and a separately onboarded recipient both open into Home's claim modal; the recipient
// waits out the grace and claims (sponsored claim(recipient), recipient-authorized) → creates an
// EMAIL-locked link on the same rail (escrow bound to the recipient email's hash; the modal offers
// the Google claim, which the e2e build cannot run) → waits out the e2e-shortened email claim
// window and RECLAIMS the escrow from its detail sheet (sponsored, sender-authorized refund).
// Requires the mock enclave
// registered (--with-enclave). Reaching "Claimed" proves both sponsored TEE txs mined and the
// escrow paid.
// Mirror VITE_E2E_EMAIL_CLAIM_WINDOW_SECONDS / VITE_E2E_PAYLINK_GRACE_SECONDS in
// playwright.config.ts — the windows the e2e build bakes in so the creator's grace cancel and
// post-expiry reclaim are both reachable inside a test.
const EMAIL_CLAIM_WINDOW_SECONDS = 1200
const GRACE_SECONDS = 600
// The wallet holds Accept back this long past the grace so a PXE trailing the tip cannot prove early.
const CLAIM_MARGIN_SECONDS = 30
// The browser PXE reads a note only once the chain tip is this many blocks past the block that
// carries it; under --no-ticker nothing else mines, so the spec drives the tip itself.
const PXE_NOTE_LAG_BLOCKS = 2
const FUND_AMOUNT = 100n * 10n ** 18n

test("paylink: sponsored create → sponsored claim", async ({ browser, context, page }) => {
  // Two onboardings (creator + recipient), each a full registration round trip.
  test.setTimeout(2 * FLOW_TIMEOUT)
  const handle = suiteHandle("pl")
  forwardBrowserProblems(page, "creator")
  await addVirtualAuthenticator(context, page)
  await context.grantPermissions(["clipboard-read", "clipboard-write"])

  const address = await onboard(page, handle, FLOW_TIMEOUT)

  // Recipient: a second browser with its own passkey, account and PXE. Onboarded up front because
  // it mines blocks (a slot of chain time each), which must not eat into a link's grace window.
  const recipientContext = await browser.newContext()
  const recipient = await recipientContext.newPage()
  forwardBrowserProblems(recipient, "recipient")
  await addVirtualAuthenticator(recipientContext, recipient)
  await onboard(recipient, `${handle}r`, FLOW_TIMEOUT)

  await fundWalletBalance(page, address, FUND_AMOUNT)

  // Create: payment-link card → amount → confirm → sponsored deposit (one
  // passkey signature covers the escrow's funding pull; the proof runs
  // in-browser). First batch on the sponsored rail, so it carries that rail's
  // subscribe and the account setup beside the deposit.
  await page.getByRole("button", { name: "Create payment link" }).click()
  await page.getByLabel("Amount", { exact: true }).fill("5")
  await page.getByRole("button", { name: "Next" }).click()
  await page.getByRole("button", { name: "Confirm" }).click()
  await expect(page.getByText("Recipient", { exact: true })).toBeVisible()
  // The CTA reads "Connecting…" until the background TEE signer connect lands.
  // Assert it flips within a bounded window — a bricked connect should fail
  // here in minutes, not eat the whole test timeout on the click below.
  await expect(page.getByTestId("paylink-create")).toBeEnabled({
    timeout: 180_000,
  })
  await page.getByTestId("paylink-create").click()
  // The link's own detail sheet opens over Activity as soon as the passkey ceremony ends; the
  // deposit proves behind it and lands as a notification.
  await raceErrorModal(page, "Date created")
  await raceErrorModal(page, "Paylink created")
  // `sponsor` reverts without a subscription note, so the sponsored create + claim landing is what
  // proves the subscribe. The NameClaim artifacts are deliberately KEPT: subscription nullifiers are
  // siloed per FPC instance, so the broadcast rail's subscribe is minted again on the next one.
  expect(await hasCachedNameClaim(page, address)).toBe(true)

  // ── Grace: the creator's own detail sheet offers Cancel while `from_claimable` is ahead of
  // chain time. The sheet's status refresh reads the escrow note, so let the PXE catch up first.
  // Then cancel — a ClaimFPC-sponsored, sender-authorized refund inside the refund window.
  await mineBlocks(PXE_NOTE_LAG_BLOCKS)
  await page.getByRole("button", { name: "Cancel paylink" }).click({ timeout: 120_000 })
  await page.getByRole("button", { name: "Cancel link" }).click()
  // The modal hands the refund to the bell as the passkey ceremony ends; the refund's outcome is
  // the "Paylink recovered" entry there.
  await expect(page.getByRole("dialog", { name: "Recover payment" })).toBeHidden({
    timeout: 300_000,
  })
  await page.getByRole("button", { name: "Notifications" }).click()
  await raceErrorModal(page, "Paylink recovered")
  await page.getByRole("button", { name: "Notifications" }).click()
  await goHome(page)

  // ── A second direct link, this time claimed by someone else. /link hands every signed-in
  // browser to Home's claim modal, the creator included: both see a countdown during grace and
  // Accept once the chain clock crosses `from_claimable`.
  await page.getByRole("button", { name: "Create payment link" }).click()
  await page.getByLabel("Amount", { exact: true }).fill("5")
  await page.getByRole("button", { name: "Next" }).click()
  await page.getByRole("button", { name: "Confirm" }).click()
  await expect(page.getByTestId("paylink-create")).toBeEnabled({ timeout: 180_000 })
  await page.getByTestId("paylink-create").click()
  await raceErrorModal(page, "Date created")
  await raceErrorModal(page, "Paylink created")
  const linkUrl = await copyLink(page)
  // The recipient has no local row, so its view reads `from_claimable` off the escrow note.
  await mineBlocks(PXE_NOTE_LAG_BLOCKS)

  // Creator's view: the link is self-contained in the fragment. Amounts render at the token's real
  // decimals (formatUnits), so 5 tokens display as "$5". The countdown state offers Close only.
  await openLink(page, linkUrl)
  const creatorModal = claimModal(page)
  await expect(creatorModal.getByText("$5", { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(creatorModal.getByText("Unclaimed")).toBeVisible({ timeout: 60_000 })
  await expect(creatorModal.getByText("Ready to claim in")).toBeVisible({ timeout: 60_000 })
  await expect(creatorModal.getByRole("button", { name: "Accept" })).toHaveCount(0)
  await creatorModal.getByRole("button", { name: "Close" }).last().click()
  await expect(creatorModal).toHaveCount(0)

  // Recipient: the same modal. Its PXE reads the note when it catches up; the status check
  // retries until then.
  await openLink(recipient, linkUrl)
  const recipientModal = claimModal(recipient)
  await expect(recipientModal.getByText("$5", { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(recipientModal.getByText("Ready to claim in")).toBeVisible({ timeout: 180_000 })
  await expect(recipientModal.getByRole("button", { name: "Accept" })).toHaveCount(0)

  // Warp the chain past the grace window; the 1s chain-time poll flips the modal without a reload.
  await warpChainBy(GRACE_SECONDS + CLAIM_MARGIN_SECONDS + 5)
  // Claim: sponsored, payout to the recipient's account. The sheet hands off to the notifications
  // panel at the passkey ceremony, so success is the row settling there.
  await recipientModal.getByRole("button", { name: "Accept" }).click({ timeout: 60_000 })
  await raceErrorModal(recipient, "Received")
  await recipientContext.close()

  // ── Email-locked create on the same sponsored rail. The escrow binds the
  // recipient email's hash + the zkJWT vkey + the OidcKeyRegistry.
  await goHome(page)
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
  await raceErrorModal(page, "Date created")
  await raceErrorModal(page, "Paylink created")

  const emailLinkUrl = await copyLink(page)
  await mineBlocks(PXE_NOTE_LAG_BLOCKS)

  // View: the creator lands on Home's email claim modal; flavor decodes from the fragment alone.
  // Past the grace it offers the Google claim, which the e2e build (no Google client) cannot run.
  await warpChainBy(GRACE_SECONDS + CLAIM_MARGIN_SECONDS + 5)
  await openLink(page, emailLinkUrl)
  const emailModal = claimModal(page)
  await expect(emailModal.getByText("$3", { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(emailModal.getByText("Unclaimed", { exact: true })).toBeVisible({ timeout: 60_000 })
  await expect(emailModal.getByRole("button", { name: "Claim with Google" })).toBeVisible({
    timeout: 60_000,
  })
  await emailModal.getByRole("button", { name: "Close" }).click()
  await expect(emailModal).toHaveCount(0)

  // ── Drive the expiry by warping the chain exactly past the window, rather than mining blocks
  // and depending on how much clock each one happens to carry.
  await warpChainBy(EMAIL_CLAIM_WINDOW_SECONDS * 2)
  // ── Reclaim from the link's own detail sheet: reload (the cached key reopens the wallet), open
  // the newest feed row, and reclaim the escrow — a ClaimFPC-sponsored, sender-authorized
  // expired-branch refund.
  await page.reload()
  const details = page.getByRole("button", { name: "Open transaction details" }).first()
  await unlockIfLocked(page, details)
  await details.click({ timeout: 120_000 })
  await page.getByRole("button", { name: "Reclaim funds" }).click({ timeout: 120_000 })
  await expect(page.getByText("Reclaim these funds")).toBeVisible()
  await page.getByRole("button", { name: "Reclaim funds" }).click()
  // As with the cancel above: the modal leaves at the passkey, the bell reports the refund.
  await expect(page.getByRole("dialog", { name: "Recover payment" })).toBeHidden({
    timeout: 300_000,
  })
  await page.getByRole("button", { name: "Notifications" }).click()
  await raceErrorModal(page, "Paylink recovered")
})

/** Home's claim prompt; the feed behind it carries the same badges, so assertions scope here. */
function claimModal(page: Page) {
  return page.getByRole("dialog", { name: "Claim your payment" })
}

/** In-app return to Home (no reload — in-app routing keeps the PXE warm). */
async function goHome(page: Page) {
  await page.evaluate(() => {
    history.pushState(null, "", "/")
    dispatchEvent(new PopStateEvent("popstate"))
  })
  await expect(page.getByRole("button", { name: "Create payment link" })).toBeVisible({
    timeout: 30_000,
  })
}

/** From the created link's detail sheet: copy the claim URL and return it. */
async function copyLink(page: Page): Promise<string> {
  await page.getByRole("button", { name: "Copy paylink" }).click()
  const url = await page.evaluate(() => navigator.clipboard.readText())
  expect(url).toContain("/link#")
  return url
}

/** Open a link URL in-app. An in-app push (not `page.goto`) keeps the PXE warm. */
async function openLink(page: Page, url: string) {
  await page.evaluate((href) => {
    history.pushState(null, "", href)
    dispatchEvent(new PopStateEvent("popstate"))
  }, url)
}
