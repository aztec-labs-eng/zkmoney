import { expect, type Locator, type Page } from "@playwright/test"
import { CHAIN_MINE_INTERVAL_MS, CHAIN_POLL, mineBlocks } from "./chain"
import { storedRecords, walletEntries } from "./browser"
import { fundSipaAddress } from "./l1"

export interface StoredDepositRecord {
  sipaAddress: string
  phase: string
  slot?: { day: number; nonce: number }
  broadcast?: { kind: string; state: string }
}

export async function depositRecords(page: Page): Promise<StoredDepositRecord[]> {
  return storedRecords<StoredDepositRecord>(await walletEntries(page), "sipaDeposits")
}

export async function navigateTo(page: Page, label: string) {
  const phone = await page.locator(".ww-topbar").isVisible()
  if (["Deposit", "Send", "Withdraw"].includes(label)) {
    await navigateTo(page, phone ? "Wallet" : "Payments")
    await page
      .getByTestId(phone ? "wallet" : "payments")
      .getByRole("button", { name: new RegExp(`^${label}\\b`) })
      .first()
      .click()
    return
  }
  if (phone && label === "Settings") {
    await page
      .locator(".ww-topbar")
      .getByRole("button", { name: /^Settings/ })
      .click()
    return
  }
  if (phone && label === "Contacts") {
    await navigateTo(page, "Send")
    await page.getByRole("button", { name: "All contacts", exact: true }).click()
    return
  }
  if (label === "Settings") {
    await page.getByRole("button", { name: /^Account menu/ }).click()
    await page.getByRole("menuitem", { name: label, exact: true }).click()
    return
  }
  const name = label === "Home" ? "Wallet" : label
  await page.getByRole("navigation").getByRole("button", { name, exact: true }).click()
}

export async function logOut(page: Page) {
  if (await page.locator(".ww-topbar").isVisible()) {
    await navigateTo(page, "Settings")
    await page.getByTestId("settings").getByRole("button", { name: "Log out", exact: true }).click()
  } else {
    await page.getByRole("button", { name: /^Account menu/ }).click()
    await page.getByRole("menuitem", { name: "Log out", exact: true }).click()
  }
  await page.getByRole("button", { name: "Log out" }).last().click()
  await expect(page).toHaveURL(/\/claim$/, { timeout: 60_000 })
}

export const homeScreen = (page: Page) =>
  page
    .getByText(/^(Balance|Main account)$/i)
    .or(page.getByTestId("portfolio-total"))
    .first()

export const shownTag = (page: Page, handle: string) =>
  page
    .getByText(`@${handle}`)
    .or(page.getByText(handle, { exact: true }))
    .first()

export async function openCreatePaymentLink(page: Page) {
  await navigateTo(page, "Payments")
  await page.getByTestId("payments").getByRole("button", { name: "Create paylink" }).click()
}

async function leavePortfolio(page: Page) {
  if ((await page.getByTestId("portfolio").count()) > 0) await navigateTo(page, "Home")
}

export async function openDepositCoinStep(page: Page): Promise<Locator> {
  const privacy = page.getByTestId("deposit-privacy-continue")
  const select = page.getByTestId("deposit-coin-select")
  const coin = depositCoinOption(page)
  await expect(privacy.or(select).or(coin).first()).toBeVisible({ timeout: 60_000 })
  if (!(await select.or(coin).first().isVisible())) await privacy.click({ timeout: 15_000 })
  await expect(select.or(coin).first()).toBeVisible({ timeout: 60_000 })
  return page.getByRole("dialog").filter({ has: select.or(coin) })
}

const depositCoinOption = (scope: Page | Locator): Locator =>
  scope.locator('[data-testid^="picker-"]:enabled').first()

export async function continueToAddress(page: Page, coinStep: Locator, timeout = 60_000) {
  const direct = coinStep.getByTestId("deposit-coin-continue")
  if (await direct.isVisible()) return direct.click({ timeout })
  const privacy = page.getByTestId("deposit-privacy-continue")
  const method = page.getByRole("dialog").getByRole("button", { name: /^Show deposit address/ })
  if (!(await privacy.or(method).first().isVisible())) await depositCoinOption(coinStep).click()
  await expect(privacy.or(method).first()).toBeVisible({ timeout })
  if (await method.isVisible()) await method.click({ timeout })
  await privacy.click({ timeout })
}

export async function leaveWithdrawalStatus(sheet: Locator, timeout = 60_000): Promise<void> {
  const leave = sheet.getByRole("button", { name: /^(Close|Done)$/ }).last()
  await expect(async () => {
    if (await sheet.isVisible()) await leave.click({ timeout: 5_000 })
    await expect(sheet).toBeHidden({ timeout: 5_000 })
  }).toPass({ timeout })
}

export const depositAddressDialog = (page: Page): Locator =>
  page.getByRole("dialog").filter({ has: page.getByTestId("deposit-address") })

export async function openDepositSheet(page: Page, addressTimeout = 60_000): Promise<Locator> {
  const coin = await openDepositCoinStep(page)
  await continueToAddress(page, coin, addressTimeout)
  const address = page.getByTestId("deposit-address")
  await expect(address).toBeVisible({ timeout: addressTimeout })
  return address
}

export async function waitForDepositAddress(page: Page): Promise<string> {
  const address = await openDepositSheet(page)
  const sipa = (await address.getAttribute("title"))!
  const sheet = depositAddressDialog(page)
  await sheet.getByRole("button", { name: "Close" }).click()
  await expect(sheet).toHaveCount(0)
  return sipa
}

export async function startExistingWithdrawal(page: Page): Promise<Locator> {
  const add = page.getByTestId("withdraw-fresh").or(page.getByTestId("withdraw-typed-address"))
  await expect(add.first()).toBeVisible({ timeout: 60_000 })
  await add.first().click()
  const sheet = page.getByRole("dialog", { name: "Withdraw", exact: true })
  await expect(sheet).toBeVisible({ timeout: 60_000 })
  return sheet
}

export async function fillWithdrawalAddress(sheet: Locator, address: string, name?: string) {
  await sheet.getByTestId("withdraw-address").fill(address)
  if (name !== undefined) await sheet.getByLabel("Name this address").fill(name)
}

export async function continueToAmount(sheet: Locator): Promise<void> {
  const proceed = sheet.getByTestId("withdraw-address-continue")
  await expect(proceed).toBeEnabled({ timeout: 60_000 })
  await proceed.click()
  await expect(sheet.getByTestId("withdraw-amount")).toBeVisible({ timeout: 60_000 })
}

export async function continueToReview(
  sheet: Locator,
  { gas = "None", timeout = 60_000 }: { gas?: string; timeout?: number } = {},
): Promise<Locator> {
  const amountContinue = sheet.getByTestId("withdraw-amount-continue")
  await expect(amountContinue).toBeEnabled({ timeout })
  await amountContinue.click()
  const gasContinue = sheet.getByTestId("withdraw-gas-continue")
  const confirm = sheet.getByTestId("withdraw-confirm")
  await expect(gasContinue.or(confirm).first()).toBeVisible({ timeout })
  if (await gasContinue.isVisible()) {
    await sheet
      .getByRole("group", { name: "ETH for network fees" })
      .getByRole("button", { name: gas })
      .click()
    await expect(gasContinue).toBeEnabled({ timeout })
    await gasContinue.click()
  }
  await expect(confirm).toBeVisible({ timeout })
  return confirm
}

export async function walletBalance(page: Page): Promise<number> {
  await leavePortfolio(page)
  const text = await page.getByTestId("wallet-balance").innerText()
  return Number.parseFloat(text.replace(/[^0-9.]/g, "")) || 0
}

export function pollBalance(page: Page, timeout = CHAIN_POLL.timeout) {
  const mineEvery = CHAIN_MINE_INTERVAL_MS
  let lastMined = 0
  return expect.poll(
    async () => {
      if (Date.now() - lastMined >= mineEvery) {
        lastMined = Date.now()
        await mineBlocks(1)
      }
      await leavePortfolio(page)
      if ((await page.getByTestId("wallet-balance").count()) === 0) return Number.NaN
      return walletBalance(page)
    },
    { timeout, intervals: [1_000] },
  )
}

export const SIPA_POOL_TARGET = 1

export async function waitForDepositPool(page: Page, depth = 1) {
  const mineEvery = CHAIN_MINE_INTERVAL_MS
  let lastMined = 0
  await expect
    .poll(
      async () => {
        if (Date.now() - lastMined >= mineEvery) {
          lastMined = Date.now()
          await mineBlocks(1)
        }
        const pooled = (await depositRecords(page)).filter(
          (r) => r.broadcast?.kind === "pool" && r.broadcast.state === "landed",
        )
        return pooled.length >= depth
      },
      { timeout: 300_000, intervals: [1_000] },
    )
    .toBe(true)
}

async function expectRegistrationCredited(page: Page) {
  await pollBalance(page).toBeGreaterThan(0)
}

export async function depositIntoWallet(page: Page, tokens: bigint): Promise<string> {
  await expectRegistrationCredited(page)
  const before = await walletBalance(page)
  await waitForDepositPool(page)
  await navigateTo(page, "Deposit")
  const sipa = await waitForDepositAddress(page)
  expect(sipa).toMatch(/^0x[0-9a-fA-F]{40}$/)

  await fundSipaAddress(sipa, tokens * 10n ** 18n)
  await navigateTo(page, "Home")
  await pollBalance(page).toBeGreaterThan(before)
  await expect(
    page.getByText("Updating balance", { exact: true }).filter({ visible: true }),
  ).toHaveCount(0, { timeout: 300_000 })
  return sipa
}

export async function recoverFromSettings(
  page: Page,
  sipa: string,
  token: string,
  opts?: { previousVersion: true },
) {
  await navigateTo(page, "Settings")
  await page.getByText("Recover a deposit", { exact: true }).click()
  const form = page.getByRole("dialog", { name: "Recover a deposit token" })
  await form.getByLabel("Deposit address").fill(sipa)
  await form.getByLabel("Token address").fill(token)
  if (opts?.previousVersion) await form.getByRole("switch").click()
  await form.getByRole("button", { name: "Continue" }).click()
}
