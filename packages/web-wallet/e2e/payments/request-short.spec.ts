import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test } from "../support/test"
import { addVirtualAuthenticator, FLOW_TIMEOUT, forwardBrowserProblems } from "../support/browser"
import { onboard } from "../support/onboarding"
import {
  depositIntoWallet,
  navigateTo,
  pollBalance,
  SIPA_POOL_TARGET,
  waitForDepositPool,
  walletBalance,
} from "../support/wallet"

/**
 * A published request link paid end to end. Copying New request's link publishes it as a split with
 * one open share, under its seed; the payer's wallet finds it on chain from the seed alone and pays
 * it. The payment carries the share's request id, so the request reads paid in the requester's
 * Requests.
 */
const REQUEST_AMOUNT = 25
const DEPOSIT_TOKENS = 40n

test("published request link: a split on Copy, paid by another wallet, the request turns paid", async ({
  browser,
  baseURL,
  context,
  page,
}) => {
  test.setTimeout(2 * FLOW_TIMEOUT)
  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page, "requester")
  await context.grantPermissions(["clipboard-read", "clipboard-write"])

  const tag = suiteHandle("sq")
  await onboard(page, tag, FLOW_TIMEOUT)
  await waitForDepositPool(page, SIPA_POOL_TARGET)

  await navigateTo(page, "Requests")
  await page.getByRole("button", { name: "New request" }).click()
  await page.getByLabel("Amount", { exact: true }).fill(String(REQUEST_AMOUNT))
  // The full-screen card quotes the amount once the code holds it.
  await page.getByRole("button", { name: "Fill the screen with your code" }).click()
  await expect(page.getByText(`$${REQUEST_AMOUNT}.00`, { exact: true })).toBeVisible({
    timeout: 60_000,
  })
  await page.getByRole("button", { name: "Close full screen" }).click()

  // Copy hands out the split's link at once and publishes the split in the background. The QR stays
  // on the long link.
  const copy = page.getByRole("button", { name: "Copy link" })
  await expect(copy).toBeEnabled({ timeout: 120_000 })
  await copy.click()
  const url = await page.evaluate(() => navigator.clipboard.readText())
  const minted = new URL(url)
  expect(minted.pathname).toBe("/split")
  await expect(page.locator(`svg[data-uri="${url}"]`)).toHaveCount(0)
  // The published link lists in Requests as a request link.
  await navigateTo(page, "Requests")
  const row = page.getByRole("button", { name: "Open request link details" })
  await expect(row).toHaveCount(1, { timeout: 60_000 })

  // The payer: its own browser, passkey, account and funds.
  const payerContext = await browser.newContext({ baseURL })
  const payer = await payerContext.newPage()
  forwardBrowserProblems(payer, "payer")
  await addVirtualAuthenticator(payerContext, payer)
  await onboard(payer, suiteHandle("sp"), FLOW_TIMEOUT)
  await depositIntoWallet(payer, DEPOSIT_TOKENS)
  const before = await walletBalance(payer)

  // The seed resolves to the split once it is on chain, which opens straight on paying that amount.
  await payer.goto(`${minted.pathname}${minted.hash}`)
  await expect(payer.getByText(`Pay @${tag}`).first()).toBeVisible({ timeout: 300_000 })
  await expect(payer.getByText(`$${REQUEST_AMOUNT}.00`, { exact: true })).toBeVisible()
  const confirm = payer.getByRole("dialog").getByRole("button", { name: "Pay", exact: true })
  await expect(confirm).toBeEnabled({ timeout: 120_000 })
  await confirm.click()
  // The sheet hands off at the passkey, as a send to a tag does, and the payment goes on with no
  // sheet attached.
  await expect(payer.getByRole("dialog")).toBeHidden({ timeout: FLOW_TIMEOUT })

  await navigateTo(payer, "Home")
  await pollBalance(payer).toBeLessThanOrEqual(before - REQUEST_AMOUNT)

  // The payment names the share's request, so it reads paid and leaves Requests, which lists only
  // what is still owed.
  await expect(row).toHaveCount(0, { timeout: 300_000 })
})
