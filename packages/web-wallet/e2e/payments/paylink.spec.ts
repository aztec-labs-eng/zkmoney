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
import { LegacyEmailEscrow, seedLegacyEmailRow } from "../support/legacyEmailEscrow"
import { hasCachedNameClaim, onboard } from "../support/onboarding"

// The paylink rail on the REAL (oxide/asserted) token, end to end, between two onboarded
// browsers: the creator onboards (the broadcast rail's subscribe alone) → funds via the bridge's
// stored-unclaimed-deposit rail (L1 portal deposit; the browser PXE stores the hint and the first
// spend claims it lazily IN the same tx) → creates a DIRECT link (ClaimFPC-sponsored, TEE-attested
// deposit on a counterfactual escrow, single sim, in-browser proof) and CANCELS it inside its
// grace window (sponsored, sender-authorized refund) → creates a second direct link, which the
// creator and a separately onboarded recipient both open into Home's claim modal; the recipient
// waits out the grace and claims (sponsored claim(recipient), recipient-authorized). The link
// options offer no email lock: email paylinks are off in every build. Then a LEGACY email-locked
// escrow, seeded by its own SDK account (`support/legacyEmailEscrow.ts`), stands in for what an
// older build left behind: the signed-in browser and a visitor both get the unavailable page with
// nothing to claim and nothing stashed; the creator's stored row for it keeps its details and
// loses Copy / Share; past the claim window the row offers Reclaim; the sender reclaims through
// the SDK and the row reads claimed on its next open.
// Requires the mock enclave
// registered (--with-enclave). Reaching "Claimed" proves both sponsored TEE txs mined and the
// escrow paid.
// Mirror VITE_E2E_PAYLINK_GRACE_SECONDS in @obsidion/e2e-harness/build-env — the grace the e2e
// build bakes in so the creator's cancel is reachable inside a test.
const GRACE_SECONDS = 600
// The seeded escrow's claim window (legacyEmailEscrow.ts CLAIM_WINDOW_SECONDS); the warp past it
// stays under the coordinator's two-hour ceiling.
const LEGACY_EMAIL_CLAIM_WINDOW_SECONDS = 1200
// The wallet's copy, as `features/paylink/paylinkUiPolicy.ts` ships it.
const EMAIL_UNAVAILABLE =
  "Email paylinks are unavailable. This link cannot be claimed in this wallet. Contact the sender."
const EMAIL_SENDER_NOTICE = "Email sharing and claims are unavailable in this wallet."
// The wallet holds Accept back this long past the grace so a PXE trailing the tip cannot prove early.
const CLAIM_MARGIN_SECONDS = 30
// The browser PXE reads a note only once the chain tip is this many blocks past the block that
// carries it; under --no-ticker nothing else mines, so the spec drives the tip itself.
const PXE_NOTE_LAG_BLOCKS = 2
const FUND_AMOUNT = 100n * 10n ** 18n

test("paylink: sponsored create → sponsored claim", async ({ browser, context, page }) => {
  // Two onboardings (creator + recipient), each a full registration round trip, then the seeded
  // legacy escrow. Stays under the shared-stack runner's per-suite kill (22 minutes), which would
  // otherwise end the run with no report of the slow step.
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
  await raceErrorModal(page, "Link cancelled")
  await page.getByRole("button", { name: "Done" }).click()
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

  // ── The link options carry no email lock: expiry is the only choice past the amount.
  await goHome(page)
  await page.getByRole("button", { name: "Create payment link" }).click()
  await page.getByLabel("Amount", { exact: true }).fill("3")
  await page.getByRole("button", { name: "Next" }).click()
  await expect(page.getByText("Link expiry")).toBeVisible()
  await expect(page.getByRole("switch")).toHaveCount(0)
  await expect(page.getByText("Protect payment")).toHaveCount(0)
  await goHome(page)

  // ── A legacy email-locked escrow, seeded by its own SDK account: what an older build left on
  // chain. The wallet only reads it.
  const seeded = await LegacyEmailEscrow.seed()
  try {
    const { escrow } = seeded
    const emailUrl = `${new URL(page.url()).origin}/link#${escrow.fragment}`
    // The browser reads the escrow note only once the tip is past the deposit's block.
    await mineBlocks(PXE_NOTE_LAG_BLOCKS)

    // Signed-in browser: the link page keeps it, offers no claim, stashes nothing for Home.
    await openLink(page, emailUrl)
    await expect(page.getByText(EMAIL_UNAVAILABLE)).toBeVisible({ timeout: 60_000 })
    await expect(page.getByText(`$${escrow.amount}`, { exact: true })).toBeVisible({
      timeout: 120_000,
    })
    await expect(page.getByRole("button", { name: "Claim with Google" })).toHaveCount(0)
    await expect(claimModal(page)).toHaveCount(0)
    expect(await page.evaluate(() => sessionStorage.getItem("obsidion.pending-claim"))).toBeNull()
    await page.getByRole("button", { name: "Go to wallet" }).click()
    await expect(page.getByRole("button", { name: "Create payment link" })).toBeVisible({
      timeout: 30_000,
    })
    await expect(claimModal(page)).toHaveCount(0)

    // Visitor: the same page, signup and cash-out withheld.
    const visitorContext = await browser.newContext()
    const visitor = await visitorContext.newPage()
    forwardBrowserProblems(visitor, "visitor")
    await visitor.goto(emailUrl)
    await expect(visitor.getByText(EMAIL_UNAVAILABLE)).toBeVisible({ timeout: 120_000 })
    await expect(visitor.getByRole("button", { name: "Receive to zk.money" })).toHaveCount(0)
    await expect(visitor.getByRole("button", { name: "Claim to an Ethereum wallet" })).toHaveCount(
      0,
    )
    await expect(visitor.getByRole("button", { name: "Log in" })).toBeVisible()
    await visitorContext.close()

    // History: the row an older build stored for this escrow keeps its details, loses sharing.
    await seedLegacyEmailRow(page, escrow)
    await page.reload()
    const details = page.getByRole("button", { name: "Open transaction details" }).first()
    await unlockIfLocked(page, details)
    await details.click({ timeout: 120_000 })
    const sheet = page.getByRole("dialog", { name: /Send via paylink/ })
    await expect(sheet.getByText(EMAIL_SENDER_NOTICE)).toBeVisible()
    await expect(sheet.getByText(escrow.email)).toBeVisible()
    await expect(sheet.getByRole("button", { name: "Copy paylink" })).toHaveCount(0)
    await expect(sheet.getByRole("button", { name: "Share" })).toHaveCount(0)
    await expect(sheet.getByRole("button", { name: "Reclaim funds" })).toHaveCount(0)
    await page.keyboard.press("Escape")
    await expect(sheet).toHaveCount(0)

    // Past the claim window the row offers the sender's reclaim. This wallet is not the escrow's
    // sender, so the offer is as far as the row can take it; the sender reclaims below.
    await warpChainBy(LEGACY_EMAIL_CLAIM_WINDOW_SECONDS * 2)
    await details.click({ timeout: 120_000 })
    await expect(sheet.getByText("Expired", { exact: true }).first()).toBeVisible({
      timeout: 120_000,
    })
    await expect(sheet.getByRole("button", { name: "Reclaim funds" })).toBeVisible({
      timeout: 120_000,
    })
    await expect(sheet.getByRole("button", { name: "Copy paylink" })).toHaveCount(0)
    await page.keyboard.press("Escape")
    await expect(sheet).toHaveCount(0)

    // The sender's post-expiry reclaim through the SDK; the row's on-open recheck sees the spent
    // escrow and the reclaim offer goes with it.
    await seeded.refund()
    await details.click({ timeout: 120_000 })
    await expect(
      page.getByRole("dialog").getByText("Claimed", { exact: true }).first(),
    ).toBeVisible({
      timeout: 120_000,
    })
    await expect(
      page.getByRole("dialog").getByRole("button", { name: "Reclaim funds" }),
    ).toHaveCount(0)
  } finally {
    await seeded.close()
  }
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
