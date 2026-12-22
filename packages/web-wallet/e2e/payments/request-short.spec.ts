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
  await page.getByRole("button", { name: "Fill the screen with your code" }).click()
  await expect(page.getByText(`$${REQUEST_AMOUNT}.00`, { exact: true })).toBeVisible({
    timeout: 60_000,
  })
  await page.getByRole("button", { name: "Close full screen" }).click()

  await page.getByRole("button", { name: "Copy link" }).click()
  const url = await page.evaluate(() => navigator.clipboard.readText())
  const minted = new URL(url)
  expect(minted.pathname).toBe("/request")
  expect(minted.hash).toHaveLength(24)
  await expect(page.locator(`svg[data-uri="${url}"]`)).toBeVisible({ timeout: 300_000 })

  const payerContext = await browser.newContext({ baseURL })
  const payer = await payerContext.newPage()
  forwardBrowserProblems(payer, "payer")
  await addVirtualAuthenticator(payerContext, payer)
  await onboard(payer, suiteHandle("sp"), FLOW_TIMEOUT)
  await depositIntoWallet(payer, DEPOSIT_TOKENS)
  const before = await walletBalance(payer)

  await payer.goto(`${minted.pathname}${minted.hash}`)
  await expect(payer.getByText(`Pay @${tag}`).first()).toBeVisible({ timeout: 120_000 })
  await expect(payer.getByText(`$${REQUEST_AMOUNT}.00`, { exact: true })).toBeVisible()
  const confirm = payer.getByRole("dialog").getByRole("button", { name: "Pay", exact: true })
  await expect(confirm).toBeEnabled({ timeout: 120_000 })
  await confirm.click()
  await expect(payer.getByRole("dialog")).toBeHidden({ timeout: FLOW_TIMEOUT })

  await navigateTo(payer, "Home")
  await pollBalance(payer).toBeLessThanOrEqual(before - REQUEST_AMOUNT)

  await expect(page.getByTestId("receive-paid")).toBeVisible({ timeout: 300_000 })
  await expect(page.getByTestId("receive-paid")).toContainText(`$${REQUEST_AMOUNT}.00`)
})
