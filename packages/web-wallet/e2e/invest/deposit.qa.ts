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

const SENT = 5n * 10n ** 17n
const CREDITED = "0.4999 ETH"
const USD = /^\$[\d,]+\.\d\d$/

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
  const spotted = page.getByTestId("deposit-spotted")
  await expect(spotted).toBeVisible({ timeout: 120_000 })
  await expect(spotted).toContainText("0.5 WETH")
  await shot(page, "invest-spotted.png")
  await expect(invest.getByTestId("invest-units")).toHaveText(CREDITED, { timeout: 600_000 })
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
  await expect
    .poll(async () => (await bellEntries(page)).map((e) => `${e.title} ${e.description}`), {
      timeout: 60_000,
    })
    .toContainEqual(expect.stringMatching(new RegExp(`^[^$]*${CREDITED} arrived[^$]*$`)))

  await navigateTo(page, "Activity")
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
  expect(await exportedActivity(page)).toContainEqual(
    expect.objectContaining({
      "Received Amount": "0.5",
      "Received Currency": "ETH",
      "Fee Amount": "0.0001",
      "Fee Currency": "ETH",
    }),
  )

  await navigateTo(page, "Accounts")
  await expect(portfolio.getByTestId("invest-balance")).toHaveText(USD, { timeout: 60_000 })
  await expect(portfolio.getByTestId("invest-balance")).not.toHaveText("$0.00")
  await expect(portfolio.getByTestId("portfolio-total")).not.toHaveText(totalBefore)
  await expect(portfolio.getByTestId("wallet-balance")).toHaveText(dollarsBefore)
  await shot(page, "portfolio.png", true)
  const investRow = portfolio
    .getByRole("button")
    .filter({ has: page.getByTestId("invest-balance") })
  await expect(investRow).toContainText("Ether")
  await investRow.click()
  await expect(invest).toBeVisible()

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

  await page.route("**/svc/prices/**", (route) => route.fulfill({ status: 502, json: {} }))
  await page.reload()
  await navigateTo(page, "Invest")
  await expect(invest.getByTestId("invest-units")).toHaveText(CREDITED, { timeout: 600_000 })
  await expect(invest.getByTestId("invest-price-failed")).toBeVisible({ timeout: 120_000 })
  await expect(invest.getByTestId("invest-price")).toHaveCount(0)
  await expect(invest.getByTestId("invest-value")).not.toHaveText("$0.00")
  await shot(page, "invest-unpriced.png", true)
})
