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
  await page.getByRole("navigation").getByRole("button", { name: label, exact: true }).click()
}

/**
 * Wait through the registration gate and the upgrade check, dismiss the optional first-deposit
 * introduction, then open the address sheet for the one coin the sandbox lists. Returns the address
 * element with the sheet still open; the sheet is modal, so nothing behind it is clickable until it
 * closes.
 */
export async function openDepositSheet(page: Page, addressTimeout = 60_000): Promise<Locator> {
  const coin = page.locator(".ww-deposit__coin").first()
  await expect(coin).toBeVisible({ timeout: 60_000 })
  // The coin list and disclaimer mount together. Include the closed dialog while its passive
  // effect is still pending; click waits for showModal instead of skipping it as invisible.
  const disclaimer = page.getByRole("dialog", {
    name: "How do private deposits work?",
    includeHidden: true,
  })
  if (await disclaimer.count()) {
    await disclaimer.getByRole("button", { name: "Got it!" }).click({ timeout: 15_000 })
    await expect(disclaimer).toHaveCount(0)
  }
  await coin.click()
  const address = page.getByTestId("deposit-address")
  await expect(address).toBeVisible({ timeout: addressTimeout })
  return address
}

/** The deposit address, read off the sheet and the sheet closed again so navigation stays live. */
export async function waitForDepositAddress(page: Page): Promise<string> {
  const address = await openDepositSheet(page)
  const sipa = (await address.getAttribute("title"))!
  const sheet = page.getByRole("dialog", { name: "Deposit address" })
  await sheet.getByRole("button", { name: "Close" }).click()
  await expect(sheet).toHaveCount(0)
  return sipa
}

/** Take the existing-address branch of the withdraw flow and return its address sheet. */
export async function startExistingWithdrawal(page: Page): Promise<Locator> {
  await expect(page.getByText("Select withdrawal method")).toBeVisible({ timeout: 60_000 })
  await page.getByRole("button", { name: /Withdraw to an existing address/ }).click()
  const sheet = page.getByRole("dialog", { name: "Withdraw", exact: true })
  await expect(sheet).toBeVisible({ timeout: 60_000 })
  return sheet
}

/**
 * Leave the address sheet for the amount by the typed address's row, which leaves once the address
 * clears screening and has its history read; an address with history passes the privacy step first.
 */
export async function continueToAmount(page: Page, sheet: Locator): Promise<void> {
  await sheet.getByRole("button", { name: "Use this address" }).click({ timeout: 60_000 })
  const amount = page.getByRole("textbox", { name: "Amount" })
  const anyway = page.getByRole("button", { name: "Continue without privacy" })
  await expect(amount.or(anyway).first()).toBeVisible({ timeout: 60_000 })
  if (await anyway.isVisible()) await anyway.click()
  await expect(amount).toBeVisible({ timeout: 60_000 })
}

/** The home screen's balance, in whole dollars. Home is where it renders, so go there first. */
export async function walletBalance(page: Page): Promise<number> {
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
      if ((await page.getByTestId("wallet-balance").count()) === 0) return Number.NaN
      return walletBalance(page)
    },
    { timeout, intervals: [1_000] },
  )
}

/**
 * The depth the background refill fills the SIPA pool to before stopping. Mirrors
 * `SIPA_POOL_TARGET` in src/features/deposit/sipaAddresses.ts, which the e2e cannot import (it would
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
  await expect(page.getByText("Crediting", { exact: true }).filter({ visible: true })).toHaveCount(
    0,
    { timeout: 300_000 },
  )
  return sipa
}

/** Pay `tag` by @tag from the top-bar search: resolve, add as a contact, send `amount`. */
export async function sendToTag(page: Page, tag: string, amount: number) {
  // The row is a live Registry resolution the first time ("Not a contact" — picking it saves the
  // contact) and a saved contact after that: a wiped browser re-adopts past recipients from its own
  // Transfer events on rescan. Either row opens their chat.
  await page.getByPlaceholder("Search @tag").fill(tag)
  await page
    .getByRole("region", { name: "Contact search results" })
    .getByText(`@${tag}`, { exact: true })
    .click({ timeout: 60_000 })
  await expect(page.getByText(`@${tag}`).first()).toBeVisible({ timeout: 30_000 })

  // Send: amount → confirm. The screen hands off at the passkey ceremony, so the proof and the
  // mine happen with no UI attached and the assertions that follow are on state, not on a spinner.
  await page.getByRole("main").getByRole("button", { name: "Send", exact: true }).click()
  await page.getByLabel("Amount", { exact: true }).fill(String(amount))
  await page.getByLabel("Add note (optional)").fill("e2e dinner")
  await page.getByRole("button", { name: "Send funds" }).click()
  const confirm = page.getByRole("button", { name: "Confirm & send" })
  await expect(confirm).toBeEnabled({ timeout: 120_000 })
  await confirm.click()
}

/** Sends Settings' Recover a Deposit form for `sipa` and `token`. */
export async function recoverFromSettings(
  page: Page,
  sipa: string,
  token: string,
  opts?: { previousVersion: true },
) {
  await navigateTo(page, "Settings")
  await page.getByText("Recover a Deposit", { exact: true }).click()
  const form = page.getByRole("dialog", { name: "Recover a deposit token" })
  await form.getByLabel("Deposit address").fill(sipa)
  await form.getByLabel("Token address").fill(token)
  if (opts?.previousVersion) await form.getByRole("switch").click()
  await form.getByRole("button", { name: "Continue" }).click()
}
