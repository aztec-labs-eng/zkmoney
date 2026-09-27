import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test, type Page } from "@playwright/test"
import { CHAIN_READ_POLL, pacedMiner } from "../support/chain"
import {
  addVirtualAuthenticator,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  readAccountStorage,
} from "../support/browser"
import { erc20Balance, L1_RECIPIENT } from "../support/l1"
import { onboard } from "../support/onboarding"
import {
  depositIntoWallet,
  dismissWithdrawDisclaimer,
  navigateTo,
  pollBalance,
  walletBalance,
} from "../support/wallet"

/**
 * L2→L1 the whole way: a deposited balance is burned to an L1 address over the sponsored rail, and
 * the sandbox relayer finalizes it through the portal. The L1 token balance of a recipient
 * nothing else in the suite touches is the only assertion that cannot be faked by local state.
 *
 * The withdraw modal closes as the passkey ceremony ends and the burn runs on under the bell. The
 * durable record and the L1 balance verify that it completed; its Activity row opens the details.
 */
const DEPOSIT_TOKENS = 40n
const WITHDRAW_AMOUNT = "10"
const WALLET_NAME = "E2E wallet"

// WithdrawalStore key, under the account-scoped namespace.
const WITHDRAWALS_KEY = "@obsidion/withdrawals/records"

interface StoredWithdrawal {
  localId: string
  phase: string
  amount: string
  recipient: string
}

test("withdraw: a sponsored burn is finalized to the L1 recipient", async ({ context, page }) => {
  test.setTimeout(FLOW_TIMEOUT)
  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)

  await onboard(page, suiteHandle("wd"), FLOW_TIMEOUT)
  await depositIntoWallet(page, DEPOSIT_TOKENS)
  const funded = await walletBalance(page)
  const l1Before = await erc20Balance(L1_RECIPIENT)

  await navigateTo(page, "Withdraw")
  await dismissWithdrawDisclaimer(page)
  await page.getByPlaceholder("e.g. Rainbow").fill(WALLET_NAME)
  await page.getByPlaceholder("Enter or paste address").fill(L1_RECIPIENT)
  // Continue stays disabled until the recipient both parses and clears screening.
  const proceed = page.getByRole("button", { name: "Continue" })
  await expect(proceed).toBeEnabled({ timeout: 60_000 })
  await proceed.click()

  // Amount sheet: the typed figure is what lands, and the relayer tip is charged on top.
  await page.getByPlaceholder(/^Minimum/).fill(WITHDRAW_AMOUNT)
  await page.getByRole("button", { name: "Withdraw funds" }).click()
  await expect(page.getByText("To", { exact: true })).toBeVisible()
  const confirm = page.getByRole("button", { name: "Confirm withdrawal" })
  await expect(confirm).toBeEnabled({ timeout: 120_000 })
  await confirm.click()
  // Signed, the sheet leaves and the wallet is home; the bell carries the burn.
  await expect(page.getByRole("dialog", { name: "Withdraw", exact: true })).toBeHidden({
    timeout: 180_000,
  })
  expect(new URL(page.url()).pathname).toBe("/")

  // The record is seeded at Confirm as `submitting` and advances once the burn mines. Both the
  // absence of a record and a record stuck pre-mine have to read as not-yet, or the poll passes on
  // a withdrawal that never happened.
  await expect
    .poll(async () => (await withdrawals(page))[0]?.phase ?? "none", {
      timeout: 300_000,
      intervals: [5_000],
    })
    .toMatch(/l2_mined|awaiting_proven|finalizing_l1|done/)
  expect((await withdrawals(page))[0]!.recipient.toLowerCase()).toBe(L1_RECIPIENT.toLowerCase())

  // Finalization is oxide's relayer calling the portal. It needs the burn proven, which needs
  // blocks — nothing mines on its own under --no-ticker.
  const mine = pacedMiner()
  await expect
    .poll(
      async () => {
        await mine()
        return (await erc20Balance(L1_RECIPIENT)) > l1Before
      },
      { ...CHAIN_READ_POLL, timeout: 600_000 },
    )
    .toBe(true)
  await expect.poll(async () => (await withdrawals(page))[0]?.phase, CHAIN_READ_POLL).toBe("done")

  await navigateTo(page, "Activity")
  await page
    .getByRole("main")
    .getByRole("button", { name: "Open withdrawal details" })
    .filter({ hasText: WALLET_NAME })
    .click()
  const details = page.getByRole("dialog", { name: "Withdrawal details", exact: true })
  await expect(details.getByText("Paid", { exact: true })).toBeVisible()
  await details.getByRole("button", { name: "Close", exact: true }).click()
  await expect(details).toBeHidden()

  // The burn came out of the wallet, not out of thin air.
  await navigateTo(page, "Home")
  await pollBalance(page).toBeLessThan(funded)
})

async function withdrawals(page: Page): Promise<StoredWithdrawal[]> {
  const records = await readAccountStorage<Record<string, StoredWithdrawal>>(page, WITHDRAWALS_KEY)
  return records ? Object.values(records) : []
}
