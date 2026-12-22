import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test, type Page } from "../support/test"
import { mineBlocks, warpChainBy } from "../support/chain"
import {
  addVirtualAuthenticator,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  openCreatedPaylink,
  raceErrorModal,
} from "../support/browser"
import { fundWalletBalance } from "../support/l1"
import { hasCachedNameClaim, onboard } from "../support/onboarding"
import { openCreatePaymentLink } from "../support/wallet"

const GRACE_SECONDS = 600
const CLAIM_MARGIN_SECONDS = 30
const PXE_NOTE_LAG_BLOCKS = 2
const FUND_AMOUNT = 100n * 10n ** 18n

test("paylink: sponsored create → sponsored claim", async ({ browser, context, page }) => {
  test.setTimeout(2 * FLOW_TIMEOUT)
  const handle = suiteHandle("pl")
  forwardBrowserProblems(page, "creator")
  await addVirtualAuthenticator(context, page)
  await context.grantPermissions(["clipboard-read", "clipboard-write"])

  const address = await onboard(page, handle, FLOW_TIMEOUT)

  const recipientContext = await browser.newContext()
  const recipient = await recipientContext.newPage()
  forwardBrowserProblems(recipient, "recipient")
  await addVirtualAuthenticator(recipientContext, recipient)
  await onboard(recipient, `${handle}r`, FLOW_TIMEOUT)

  await fundWalletBalance(page, address, FUND_AMOUNT)

  await openCreatePaymentLink(page)
  await page.getByLabel("Amount", { exact: true }).fill("5")
  await page.getByRole("button", { name: "Next" }).click()
  await page.getByRole("button", { name: "Review" }).click()
  await expect(page.getByText("Recipient", { exact: true })).toBeVisible()
  await expect(page.getByTestId("paylink-create")).toBeEnabled({
    timeout: 180_000,
  })
  await page.getByTestId("paylink-create").click()
  await openCreatedPaylink(page)
  await expect(createdSheet(page)).toBeVisible()
  expect(await hasCachedNameClaim(page, address)).toBe(true)

  await mineBlocks(PXE_NOTE_LAG_BLOCKS)
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Cancel link", exact: true })
    .click({ timeout: 120_000 })
  const cancelSheet = page.getByRole("dialog", { name: "Cancel link", exact: true })
  await cancelSheet.getByRole("button", { name: "Cancel link", exact: true }).click()
  await expect(cancelSheet).toBeHidden({
    timeout: 300_000,
  })
  await page.getByRole("button", { name: "Notifications" }).click()
  await raceErrorModal(page, "Paylink recovered")
  await page.getByRole("button", { name: "Notifications" }).click()
  await goHome(page)

  await openCreatePaymentLink(page)
  await page.getByLabel("Amount", { exact: true }).fill("5")
  await page.getByRole("button", { name: "Next" }).click()
  await page.getByRole("button", { name: "Review" }).click()
  await expect(page.getByTestId("paylink-create")).toBeEnabled({ timeout: 180_000 })
  await page.getByTestId("paylink-create").click()
  await openCreatedPaylink(page)
  await expect(createdSheet(page)).toBeVisible()
  const linkUrl = await copyLink(page)
  await mineBlocks(PXE_NOTE_LAG_BLOCKS)

  await openLink(page, linkUrl)
  const creatorModal = claimModal(page)
  await expect(creatorModal.getByText("$5", { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(creatorModal.getByText("Unclaimed")).toBeVisible({ timeout: 60_000 })
  await expect(creatorModal.getByText("Ready to claim in")).toBeVisible({ timeout: 60_000 })
  await expect(creatorModal.getByRole("button", { name: "Accept" })).toHaveCount(0)
  await creatorModal.getByRole("button", { name: "Close" }).last().click()
  await expect(creatorModal).toHaveCount(0)

  await openLink(recipient, linkUrl)
  const recipientModal = claimModal(recipient)
  await expect(recipientModal.getByText("$5", { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(recipientModal.getByText("Ready to claim in")).toBeVisible({ timeout: 180_000 })
  await expect(recipientModal.getByRole("button", { name: "Accept" })).toHaveCount(0)

  await warpChainBy(GRACE_SECONDS + CLAIM_MARGIN_SECONDS + 5)
  await recipientModal.getByRole("button", { name: "Accept" }).click({ timeout: 60_000 })
  await expect(recipientModal).toHaveCount(0, { timeout: 120_000 })
  await goHome(recipient)
  await raceErrorModal(recipient, /^Paylink$/)
  await recipientContext.close()
})

function createdSheet(page: Page) {
  return page.getByRole("dialog", { name: /^Send via paylink / })
}

function claimModal(page: Page) {
  return page.getByRole("dialog", { name: "Claim your payment" })
}

async function goHome(page: Page) {
  await page.evaluate(() => {
    history.pushState(null, "", "/wallet")
    dispatchEvent(new PopStateEvent("popstate"))
  })
  await expect(page.getByTestId("wallet-balance")).toBeVisible({ timeout: 30_000 })
}

async function copyLink(page: Page): Promise<string> {
  await page.getByRole("button", { name: "Copy paylink" }).click()
  const url = await page.evaluate(() => navigator.clipboard.readText())
  expect(url).toContain("/link#")
  return url
}

async function openLink(page: Page, url: string) {
  await page.evaluate((href) => {
    history.pushState(null, "", href)
    dispatchEvent(new PopStateEvent("popstate"))
  }, url)
}
