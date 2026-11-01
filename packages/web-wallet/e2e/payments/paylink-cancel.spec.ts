import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test } from "@playwright/test"
import { mineBlocks } from "../support/chain"
import {
  addVirtualAuthenticator,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  raceErrorModal,
} from "../support/browser"
import { fundWalletBalance } from "../support/l1"
import { hasCachedNameClaim, onboard } from "../support/onboarding"

// The creator side of the paylink rail on the REAL (oxide/asserted) token: the creator onboards →
// funds via the bridge's stored-unclaimed-deposit rail → creates a DIRECT link (ClaimFPC-sponsored,
// TEE-attested deposit on a counterfactual escrow, in-browser proof) → CANCELS it (sponsored,
// sender-authorized refund). The creator may cancel for the whole claim window, so the spec moves
// no chain time. Requires the mock enclave registered (--with-enclave).
// The browser PXE reads a note only once the chain tip is this many blocks past the block that
// carries it; under --no-ticker nothing else mines, so the spec drives the tip itself.
const PXE_NOTE_LAG_BLOCKS = 2
const FUND_AMOUNT = 100n * 10n ** 18n

test("paylink: sponsored create → sponsored cancel", async ({ context, page }) => {
  test.setTimeout(FLOW_TIMEOUT)
  forwardBrowserProblems(page, "creator")
  await addVirtualAuthenticator(context, page)
  const address = await onboard(page, suiteHandle("pc"), FLOW_TIMEOUT)
  await fundWalletBalance(page, address, FUND_AMOUNT)

  // Create: payment-link card → amount → confirm → sponsored deposit (one passkey signature covers
  // the escrow's funding pull). First batch on the sponsored rail, so it carries that rail's
  // subscribe and the account setup beside the deposit.
  await page.getByRole("button", { name: "Create payment link" }).click()
  await page.getByLabel("Amount", { exact: true }).fill("5")
  await page.getByRole("button", { name: "Next" }).click()
  await page.getByRole("button", { name: "Confirm" }).click()
  await expect(page.getByText("Recipient", { exact: true })).toBeVisible()
  // The CTA reads "Connecting…" until the background TEE signer connect lands; a bricked connect
  // fails here in minutes, not on the click below.
  await expect(page.getByTestId("paylink-create")).toBeEnabled({ timeout: 180_000 })
  await page.getByTestId("paylink-create").click()
  // The link's own detail sheet opens as soon as the passkey ceremony ends; the deposit proves
  // behind it and lands as a notification.
  await raceErrorModal(page, "Date created")
  await raceErrorModal(page, "Paylink created")
  // `sponsor` reverts without a subscription note, so the sponsored create landing proves the
  // subscribe. The NameClaim artifacts are deliberately KEPT: subscription nullifiers are siloed
  // per FPC instance, so the broadcast rail's subscribe is minted again on the next one.
  expect(await hasCachedNameClaim(page, address)).toBe(true)

  // Cancel from the link's detail sheet. Its status refresh reads the escrow note, so let the PXE
  // catch up first. The feed row behind the sheet offers the same button, so each click is scoped
  // to its dialog.
  await mineBlocks(PXE_NOTE_LAG_BLOCKS)
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Cancel link", exact: true })
    .click({ timeout: 120_000 })
  const cancelSheet = page.getByRole("dialog", { name: "Cancel link", exact: true })
  await cancelSheet.getByRole("button", { name: "Cancel link", exact: true }).click()
  // The modal hands the refund to the bell as the passkey ceremony ends; the refund's outcome is
  // the "Paylink recovered" entry there.
  await expect(cancelSheet).toBeHidden({ timeout: 300_000 })
  await page.getByRole("button", { name: "Notifications" }).click()
  await raceErrorModal(page, "Paylink recovered")
})
