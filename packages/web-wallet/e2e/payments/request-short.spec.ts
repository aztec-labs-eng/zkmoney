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
 * A short request link paid end to end. Copying a Receive code's link publishes the code under a
 * 16-byte seed; the payer's wallet finds it on chain from the seed alone and pays it. The payment
 * carries the request's id, so the requester's code turns paid: the short link has to stand for
 * the very request the code holds, not a copy of it.
 */
const REQUEST_AMOUNT = 25
const DEPOSIT_TOKENS = 40n

test("short request link: published on Copy, paid by another wallet, the request turns paid", async ({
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

  // Copy mints the short link at once and publishes it in the background.
  await page.getByRole("button", { name: "Copy link" }).click()
  const url = await page.evaluate(() => navigator.clipboard.readText())
  const minted = new URL(url)
  expect(minted.pathname).toBe("/request")
  expect(minted.hash).toHaveLength(24)
  // The QR switches to the short link only once its publish is on chain.
  await expect(page.locator(`svg[data-uri="${url}"]`)).toBeVisible({ timeout: 300_000 })

  // The payer: its own browser, passkey, account and funds.
  const payerContext = await browser.newContext({ baseURL })
  const payer = await payerContext.newPage()
  forwardBrowserProblems(payer, "payer")
  await addVirtualAuthenticator(payerContext, payer)
  await onboard(payer, suiteHandle("sp"), FLOW_TIMEOUT)
  await depositIntoWallet(payer, DEPOSIT_TOKENS)
  const before = await walletBalance(payer)

  // The seed resolves to the requester's code, which opens straight on paying them that amount.
  await payer.goto(`${minted.pathname}${minted.hash}`)
  await expect(payer.getByText(`Pay @${tag}`).first()).toBeVisible({ timeout: 120_000 })
  await expect(payer.getByText(`$${REQUEST_AMOUNT}.00`, { exact: true })).toBeVisible()
  const confirm = payer.getByRole("dialog").getByRole("button", { name: "Pay", exact: true })
  await expect(confirm).toBeEnabled({ timeout: 120_000 })
  await confirm.click()
  // The sheet hands off at the passkey, as a send to a tag does, and the payment goes on with no
  // sheet attached.
  await expect(payer.getByRole("dialog")).toBeHidden({ timeout: FLOW_TIMEOUT })

  await navigateTo(payer, "Home")
  await pollBalance(payer).toBeLessThanOrEqual(before - REQUEST_AMOUNT)

  // The payment names the code's request, so the requester's Receive shows it paid.
  await expect(page.getByTestId("receive-paid")).toBeVisible({ timeout: 300_000 })
  await expect(page.getByTestId("receive-paid")).toContainText(`$${REQUEST_AMOUNT}.00`)
})
