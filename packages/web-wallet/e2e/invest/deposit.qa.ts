import type { Page } from "@playwright/test"
import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test } from "../support/test"
import {
  addVirtualAuthenticator,
  bellEntries,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
} from "../support/browser"
import { exportedActivity, sendWeth, wethBridge } from "../support/invest"
import { onboard } from "../support/onboarding"
import { depositAddressDialog, navigateTo } from "../support/wallet"

/**
 * Manual QA of Invest on the sandbox, whose profile lists ETH on the WETH bridge. The screen shows
 * the asset's price, its move over a day and its chart, read from DefiLlama through the dev
 * server's `/svc/prices` proxy. WETH sent to the address its Deposit hands out is swept by the
 * relayer and shows as ETH, valued in dollars, in Invest and in the Portfolio total. The sandbox
 * address takes WETH: a deposit address wraps ether on mainnet alone.
 */
/** 0.5 WETH, and what the 0.0001 sweep fee leaves of it. */
const SENT = 5n * 10n ** 17n
const CREDITED = "0.4999 ETH"
const USD = /^\$[\d,]+\.\d\d$/

/** A screenshot of the settled screen: a sheet's fade or a ring's turn is run to its end first. */
const shot = (page: Page, name: string, fullPage = false) =>
  page.screenshot({ path: test.info().outputPath(name), fullPage, animations: "disabled" })

test("Invest shows ETH's price, and WETH sent to its deposit address shows as ETH", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT)
  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)

  await onboard(page, suiteHandle("iv"), FLOW_TIMEOUT)
  // What Accounts counts before any ETH arrives.
  await navigateTo(page, "Accounts")
  const portfolio = page.getByTestId("portfolio")
  await expect(portfolio.getByTestId("portfolio-total")).toHaveText(USD, { timeout: 120_000 })
  const totalBefore = await portfolio.getByTestId("portfolio-total").innerText()
  const dollarsBefore = await portfolio.getByTestId("wallet-balance").innerText()
  await navigateTo(page, "Invest")
  const invest = page.getByTestId("invest")
  await expect(invest.getByTestId("invest-units")).toHaveText("0 ETH", { timeout: 120_000 })
  await expect(invest.getByTestId("invest-value")).toHaveText("$0.00")
  await expect(invest.getByTestId("invest-price")).toHaveText(USD, { timeout: 60_000 })
  await expect(invest.getByTestId("invest-move")).toHaveText(/today$/)
  await expect(invest.getByTestId("invest-chart")).toBeVisible()
  for (const timeframe of ["1H", "1W", "1M", "1Y", "1D"]) {
    await invest.getByRole("tab", { name: timeframe, exact: true }).click()
    await expect(invest.getByTestId("invest-chart")).toBeVisible({ timeout: 30_000 })
  }
  // Buy and sell wait; the Invest nav item is open.
  await expect(invest.getByTestId("invest-soon")).toBeVisible()
  await expect(page.getByRole("navigation").getByText("Coming soon")).toHaveCount(0)
  await shot(page, "invest-empty.png", true)

  await invest.getByRole("button", { name: "Deposit", exact: true }).click()
  const sheet = depositAddressDialog(page)
  const address = sheet.getByTestId("deposit-address")
  await expect(address).toBeVisible({ timeout: 180_000 })
  await expect(sheet.getByText("Send WETH to this address")).toBeVisible()
  await sheet.getByRole("button", { name: /^Limits and fees/ }).click()
  await expect(sheet.getByTestId("invest-deposit-max")).toHaveText("3.0001 ETH")
  await expect(sheet.getByTestId("invest-deposit-fee")).toHaveText("0.0001 ETH")
  await shot(page, "invest-deposit.png")
  const sipa = (await address.getAttribute("title"))!

  sendWeth((await wethBridge()).token, sipa, SENT)
  // The spotted sheet no longer shows the address, and stays up once the sweep empties it.
  const spotted = page.getByTestId("deposit-spotted")
  await expect(spotted).toBeVisible({ timeout: 120_000 })
  await expect(spotted).toContainText("0.5 WETH")
  await shot(page, "invest-spotted.png")
  await expect(invest.getByTestId("invest-units")).toHaveText(CREDITED, { timeout: 600_000 })
  // Every block of the sheet is in the page: the one it shows carries the mark.
  await expect(spotted.locator("[data-arrived]")).toContainText(`${CREDITED} arrived`, {
    timeout: 300_000,
  })
  await shot(page, "invest-arrived.png")
  await page.getByRole("dialog").getByRole("button", { name: "Close" }).first().click()
  await expect(page.getByRole("dialog")).toBeHidden()

  await expect(invest.getByTestId("invest-units")).toHaveText(CREDITED, { timeout: 600_000 })
  await expect(invest.getByTestId("invest-value")).toHaveText(USD)
  await expect(invest.getByTestId("invest-value")).not.toHaveText("$0.00")
  await shot(page, "invest-held.png", true)
  // The bell names what arrived in ETH, never in dollars.
  await expect
    .poll(async () => (await bellEntries(page)).map((e) => `${e.title} ${e.description}`), {
      timeout: 60_000,
    })
    .toContainEqual(expect.stringMatching(new RegExp(`^[^$]*${CREDITED} arrived[^$]*$`)))

  await navigateTo(page, "Activity")
  // The deposit counts in ETH on its row and in its detail, never as dollars.
  const row = page.getByRole("button", { name: "Open deposit details" }).first()
  await expect(row).toContainText(`+${CREDITED}`, { timeout: 60_000 })
  await shot(page, "activity.png", true)
  await row.click()
  const detail = page.getByRole("dialog")
  await expect(detail.getByTestId("deposit-detail-fee")).toHaveText("-0.0001 ETH")
  await expect(detail.getByTestId("deposit-detail-received")).toHaveText(CREDITED)
  await shot(page, "activity-detail.png")
  await detail.getByRole("button", { name: "Close" }).first().click()
  await expect(detail).toBeHidden()
  // The export counts the deposit in ETH, with its fee.
  expect(await exportedActivity(page)).toContainEqual(
    expect.objectContaining({
      "Received Amount": "0.5",
      "Received Currency": "ETH",
      "Fee Amount": "0.0001",
      "Fee Currency": "ETH",
    }),
  )

  // The ETH raises Total value and counts in no dollar balance.
  await navigateTo(page, "Accounts")
  await expect(portfolio.getByTestId("invest-balance")).toHaveText(USD, { timeout: 60_000 })
  await expect(portfolio.getByTestId("invest-balance")).not.toHaveText("$0.00")
  await expect(portfolio.getByTestId("portfolio-total")).not.toHaveText(totalBefore)
  await expect(portfolio.getByTestId("wallet-balance")).toHaveText(dollarsBefore)
  await shot(page, "portfolio.png", true)
  // The Invest row names its asset and opens Invest.
  const investRow = portfolio
    .getByRole("button")
    .filter({ has: page.getByTestId("invest-balance") })
  await expect(investRow).toContainText("Ether")
  await investRow.click()
  await expect(invest).toBeVisible()

  // Savings keeps to the holdings that earn a yield.
  await navigateTo(page, "Savings")
  const savings = page.getByTestId("savings")
  await expect(savings.getByTestId("savings-holdings")).toBeVisible({ timeout: 60_000 })
  await expect(savings).not.toContainText("ETH")
  await shot(page, "savings.png", true)

  await navigateTo(page, "Settings")
  await page.getByTestId("settings").getByText("Limits", { exact: true }).click()
  const limits = page.getByTestId("about-limits-sheet")
  const limitRow = (label: string) =>
    limits.locator(".ww-about-limits__row").filter({ has: page.getByText(label, { exact: true }) })
  await expect(limitRow("Per ETH deposit").locator("dd")).toHaveText("3 ETH")
  await expect(limitRow("Per ETH withdrawal").locator("dd")).toHaveText("3 ETH")
  await limits.getByText("Per ETH deposit").scrollIntoViewIfNeeded()
  await shot(page, "about-limits.png")

  await page.keyboard.press("Escape")

  // With no price read, Invest still shows the ETH held, and never prices it at zero.
  await page.route("**/svc/prices/**", (route) => route.fulfill({ status: 502, json: {} }))
  await page.reload()
  await navigateTo(page, "Invest")
  await expect(invest.getByTestId("invest-units")).toHaveText(CREDITED, { timeout: 600_000 })
  await expect(invest.getByTestId("invest-price-failed")).toBeVisible({ timeout: 120_000 })
  await expect(invest.getByTestId("invest-price")).toHaveCount(0)
  await expect(invest.getByTestId("invest-value")).not.toHaveText("$0.00")
  await shot(page, "invest-unpriced.png", true)
})
