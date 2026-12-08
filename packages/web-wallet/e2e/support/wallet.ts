/**
 * Reads and walks over an onboarded wallet: what the home screen says the balance is, and the
 * deposit rail that puts a real one there.
 */
import { expect, type Locator, type Page } from "@playwright/test"
import { CHAIN_MINE_INTERVAL_MS, CHAIN_POLL, mineBlocks } from "./chain"
import { storedRecords, walletEntries } from "./browser"
import { fundSipaAddress } from "./l1"

export interface StoredDepositRecord {
  sipaAddress: string
  phase: string
  /** Set on an address this wallet derived for itself. */
  slot?: { day: number; nonce: number }
  broadcast?: { kind: string; state: string }
}

/** The session store's deposit records (`acct/sipaDeposits`). */
export async function depositRecords(page: Page): Promise<StoredDepositRecord[]> {
  return storedRecords<StoredDepositRecord>(await walletEntries(page), "sipaDeposits")
}

/**
 * Click a wallet sidebar entry. Scoped to the nav because the home quick actions carry the same
 * four labels, and an unscoped "Deposit" matches both.
 */
export async function navigateTo(page: Page, label: string) {
  // A phone has the tab bar and no side navigation: its top bar starts with the account button.
  const phone = await page.locator(".ww-topbar").isVisible()
  // Deposit, Send and Withdraw left the navigation for the Payments page's list, which a phone
  // reaches only through the Wallet page's own actions.
  if (["Deposit", "Send", "Withdraw"].includes(label)) {
    await navigateTo(page, phone ? "Wallet" : "Payments")
    await page
      .getByTestId(phone ? "wallet" : "payments")
      .getByRole("button", { name: new RegExp(`^${label}\\b`) })
      .first()
      .click()
    return
  }
  // On a phone the account button opens Settings, and Send's "All contacts" opens Contacts.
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
  // On a desktop Settings opens from the account menu.
  if (label === "Settings") {
    await page.getByRole("button", { name: /^Account menu/ }).click()
    await page.getByRole("menuitem", { name: label, exact: true }).click()
    return
  }
  // Home is the Wallet page now; Portfolio owns `/`.
  const name = label === "Home" ? "Wallet" : label
  await page.getByRole("navigation").getByRole("button", { name, exact: true }).click()
}

/**
 * Log out and wait for the /claim page it loads: from the account menu under the account pill on a
 * desktop, or from the end of Settings on a phone, then through the confirmation.
 */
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

/** Home's landmark: the Wallet page's balance label, or Portfolio's total, which owns `/`. */
export const homeScreen = (page: Page) =>
  page
    .getByText(/^(Balance|Main account)$/i)
    .or(page.getByTestId("portfolio-total"))
    .first()

/** The signed-in tag in the shell: the desktop account pill shows the bare handle, other places @handle. */
export const shownTag = (page: Page, handle: string) =>
  page
    .getByText(`@${handle}`)
    .or(page.getByText(handle, { exact: true }))
    .first()

/** Opens the payment link sheet from the Payments page's "Send by paylink" card. */
export async function openCreatePaymentLink(page: Page) {
  await navigateTo(page, "Payments")
  await page.getByTestId("payments").getByRole("button", { name: "Create paylink" }).click()
}

/** The balance helpers read the Wallet page, so leave Portfolio for it. */
async function leavePortfolio(page: Page) {
  // Portfolio's Wallet row carries wallet-balance too, so test for Portfolio first.
  if ((await page.getByTestId("portfolio").count()) > 0) await navigateTo(page, "Home")
}

/**
 * Wait through the registration gate and the upgrade check, then open the deposit flow at its coin
 * pick: on the page, Show deposit address opens the picker on Ethereum; over Home the privacy step
 * comes first, then the coin step. Returns the dialog holding the coin pick.
 */
export async function openDepositCoinStep(page: Page): Promise<Locator> {
  const start = page.getByTestId("deposit-show-address")
  const privacy = page.getByTestId("deposit-privacy-continue")
  const select = page.getByTestId("deposit-coin-select")
  const coin = depositCoinOption(page)
  await expect(start.or(privacy).or(select).or(coin).first()).toBeVisible({ timeout: 60_000 })
  // The page may open the flow itself while this looks.
  if (!(await select.or(coin).first().isVisible()) && (await start.isVisible()))
    await start.click({ timeout: 5_000 }).catch(() => {})
  await expect(privacy.or(select).or(coin).first()).toBeVisible({ timeout: 60_000 })
  if (!(await select.or(coin).first().isVisible())) await privacy.click({ timeout: 15_000 })
  await expect(select.or(coin).first()).toBeVisible({ timeout: 60_000 })
  return page.getByRole("dialog").filter({ has: select.or(coin) })
}

/** A coin row in the deposit picker; network rows carry `deposit-chain-<id>` instead. */
const depositCoinOption = (scope: Page | Locator): Locator =>
  scope.locator('[data-testid^="picker-"]:enabled').first()

/**
 * From the coin pick to the address sheet: Continue over Home; on the page, the first coin unless a
 * pick already moved on, the address method where the flow stops there, then the privacy step.
 */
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

/**
 * Leave the status step the sheet shows once the burn is signed, through the step's own button.
 * Closing while the burn builds cancels it, so call this once the record has moved past the burn.
 * The sheet closes onto the withdraw page, and the bell carries the rest. The release can land
 * mid-click, which hides Close and shows Done in another block, so each try finds the button again.
 */
export async function leaveWithdrawalStatus(sheet: Locator, timeout = 60_000): Promise<void> {
  const leave = sheet.getByRole("button", { name: /^(Close|Done)$/ }).last()
  await expect(async () => {
    if (await sheet.isVisible()) await leave.click({ timeout: 5_000 })
    await expect(sheet).toBeHidden({ timeout: 5_000 })
  }).toPass({ timeout })
}

/** The open dialog showing the deposit address. */
export const depositAddressDialog = (page: Page): Locator =>
  page.getByRole("dialog").filter({ has: page.getByTestId("deposit-address") })

/**
 * Open the address sheet for the coin the coin step offers first. Returns the address element with
 * the sheet still open; the sheet is modal, so nothing behind it is clickable until it closes.
 */
export async function openDepositSheet(page: Page, addressTimeout = 60_000): Promise<Locator> {
  const coin = await openDepositCoinStep(page)
  await continueToAddress(page, coin, addressTimeout)
  const address = page.getByTestId("deposit-address")
  await expect(address).toBeVisible({ timeout: addressTimeout })
  return address
}

/** The deposit address, read off the sheet and the sheet closed again so navigation stays live. */
export async function waitForDepositAddress(page: Page): Promise<string> {
  const address = await openDepositSheet(page)
  const sipa = (await address.getAttribute("title"))!
  const sheet = depositAddressDialog(page)
  await sheet.getByRole("button", { name: "Close" }).click()
  await expect(sheet).toHaveCount(0)
  return sipa
}

/**
 * Open the withdrawal sheet on its address step from the `/withdraw` landing and return it: through
 * the fresh-address banner, or the address row the landing shows when no banner opens that step.
 */
export async function startExistingWithdrawal(page: Page): Promise<Locator> {
  const add = page.getByTestId("withdraw-fresh").or(page.getByTestId("withdraw-typed-address"))
  await expect(add.first()).toBeVisible({ timeout: 60_000 })
  await add.first().click()
  const sheet = page.getByRole("dialog", { name: "Withdraw", exact: true })
  await expect(sheet).toBeVisible({ timeout: 60_000 })
  return sheet
}

/** Type the recipient, and optionally its name, on the address step. */
export async function fillWithdrawalAddress(sheet: Locator, address: string, name?: string) {
  await sheet.getByTestId("withdraw-address").fill(address)
  if (name !== undefined) await sheet.getByLabel("Name this address").fill(name)
}

/**
 * Leave the address step for the amount. Continue enables once the address clears screening and
 * its history is read.
 */
export async function continueToAmount(sheet: Locator): Promise<void> {
  const proceed = sheet.getByTestId("withdraw-address-continue")
  await expect(proceed).toBeEnabled({ timeout: 60_000 })
  await proceed.click()
  await expect(sheet.getByTestId("withdraw-amount")).toBeVisible({ timeout: 60_000 })
}

/**
 * From the amount to the review. On Ethereum a gas step may follow the amount; `gas` names the chip
 * to take there ("None" keeps a plain DAI withdrawal on the direct rail). Returns the confirm button.
 */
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

/** The home screen's balance, in whole dollars. Home is where it renders, so go there first. */
export async function walletBalance(page: Page): Promise<number> {
  await leavePortfolio(page)
  const text = await page.getByTestId("wallet-balance").innerText()
  return Number.parseFloat(text.replace(/[^0-9.]/g, "")) || 0
}

/**
 * The home balance as a poll assertion — apply the matcher at the call site, so a failure names the
 * balance it actually saw instead of `expected true, received false`. Mines between reads, because
 * a credit ripens in a block and nothing mines on its own under `--no-ticker`.
 */
export function pollBalance(page: Page, timeout = CHAIN_POLL.timeout) {
  // Mining and reading are paced separately. A block costs chain time, so it keeps CHAIN_POLL's
  // cadence; reading the balance costs nothing, so it runs often enough to notice a credit when
  // it lands rather than up to a full interval later. Same blocks per minute, less waiting.
  const mineEvery = CHAIN_MINE_INTERVAL_MS
  let lastMined = 0
  return expect.poll(
    async () => {
      if (Date.now() - lastMined >= mineEvery) {
        lastMined = Date.now()
        await mineBlocks(1)
      }
      // A fresh-device catch-up deliberately leaves the balance as a skeleton. Do not let the
      // locator's action timeout escape the poll on its first sample; NaN fails the numeric matcher
      // and lets expect.poll keep sampling within the chain-specific timeout.
      await leavePortfolio(page)
      if ((await page.getByTestId("wallet-balance").count()) === 0) return Number.NaN
      return walletBalance(page)
    },
    { timeout, intervals: [1_000] },
  )
}

/**
 * The depth the background refill fills the SIPA pool to before stopping. Mirrors
 * `SIPA_POOL_TARGET` in src/ui/deposit/sipaAddresses.ts, which the e2e cannot import (it would
 * pull the browser module graph into Node).
 */
export const SIPA_POOL_TARGET = 1

/**
 * Wait until the wallet's pool of pre-broadcast deposit addresses is `depth` deep.
 *
 * The pool is the no-proof path: the SIPA sync loop derives and publishes addresses ahead of
 * demand, and opening the deposit screen pops one. Waiting for it is not just faster, it is what
 * keeps a flow to ONE publish at a time — two sponsored txs from one account collide on a nullifier
 * the mempool will not replace at a zero fee, and the refill publishes in the background whenever
 * the pool is short. Pass {@link SIPA_POOL_TARGET} for flows that publish an address of their own
 * (a fresh derivation, which never draws from the pool): at that depth the refill loop has exited,
 * so nothing of its own is in flight.
 */
export async function waitForDepositPool(page: Page, depth = 1) {
  // Mines between reads, on the same split cadence as {@link pollBalance}. A refill publishes on
  // the registered rail, whose gate consumes the NamePortal's L1->L2 message, and that message is
  // consumable only once a block has imported it. Under `--no-ticker` a caller that reaches here
  // without having mined — straight off `onboard()` — has nothing else producing blocks, so the
  // refill keeps failing on a pending registration and the pool never fills.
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

/**
 * Wait for the registration deposit's residual to show up as balance.
 *
 * It is the one credit a freshly onboarded wallet receives on its own, and it lands a while after
 * onboarding hands over to home — so a balance snapshotted before it rises by itself afterwards,
 * and every later comparison against that snapshot is a coin flip. Getting it out of the way first
 * is what makes "the balance went down by what I spent" a fact rather than a race.
 */
async function expectRegistrationCredited(page: Page) {
  await pollBalance(page).toBeGreaterThan(0)
}

/**
 * Fund the wallet the way a user does: take the deposit screen's one-time SIPA address, send the
 * token to it on L1, and wait for the relayer's sweep to land as a spendable balance. Returns the
 * address that was funded.
 */
export async function depositIntoWallet(page: Page, tokens: bigint): Promise<string> {
  await expectRegistrationCredited(page)
  const before = await walletBalance(page)
  await waitForDepositPool(page)
  await navigateTo(page, "Deposit")
  const sipa = await waitForDepositAddress(page)
  expect(sipa).toMatch(/^0x[0-9a-fA-F]{40}$/)

  await fundSipaAddress(sipa, tokens * 10n ** 18n)
  // The screen watches L1 and says when it sees the transfer, but the relayer sweeps the address
  // on a shorter cycle than that poll, so the balance, not the sheet, is the signal to wait on.
  await navigateTo(page, "Home")
  await pollBalance(page).toBeGreaterThan(before)
  // The balance counts a deposit while its claim is still crediting; it is spendable once that ends.
  await expect(
    page.getByText("Updating balance", { exact: true }).filter({ visible: true }),
  ).toHaveCount(0, { timeout: 300_000 })
  return sipa
}

/** Sends Settings' Recover a deposit form for `sipa` and `token`. */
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
