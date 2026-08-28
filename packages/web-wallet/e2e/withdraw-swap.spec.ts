import { execSync } from "node:child_process"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { expect, test } from "@playwright/test"
import {
  addVirtualAuthenticator,
  forwardBrowserProblems,
  onboard,
} from "./helpers"

// The wallet-side swap withdrawal rail: fund a real sandbox account, select a swap output,
// submit the sponsored burn, and wait for the sandbox oxide-relayer to release the output on L1.
// Oxide's router/pool math and route coverage belong to its upstream Forge tests; this spec only
// verifies that the browser wires the quote, escrow broadcast, burn, and finalization together.
const FLOW_TIMEOUT = Number(process.env.E2E_TIMEOUT_MS ?? 2_400_000)
const BACKEND_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../backend")
const FUND_AMOUNT = (100n * 10n ** 18n).toString()
// The second deterministic Anvil account is a valid, distinct L1 withdrawal recipient.
const RECIPIENT = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"

test("withdrawal swap: sandbox quote → sponsored burn → L1 release", async ({ context, page }) => {
  test.setTimeout(FLOW_TIMEOUT + 420_000)
  forwardBrowserProblems(page)
  await addVirtualAuthenticator(context, page)

  const handle = `ws${Date.now().toString(36)}`
  const address = await onboard(page, handle, FLOW_TIMEOUT)

  // Put asserted DAI in the account through the same stored-unclaimed deposit rail used by the
  // other browser integration tests. The first withdrawal then claims the deposit lazily in-tx.
  const fundOut = execSync(
    `pnpm exec tsx scripts/fundSandboxAssertedDeposit.ts ${address} ${FUND_AMOUNT}`,
    { cwd: BACKEND_DIR, stdio: "pipe", timeout: 400_000 },
  ).toString()
  const paramsMatch = fundOut.match(/DEPOSIT_PARAMS: (\{.*\})/)
  if (!paramsMatch) {
    throw new Error(`funding script produced no DEPOSIT_PARAMS:\n${fundOut.slice(-800)}`)
  }
  await page.evaluate(
    (params) => localStorage.setItem("webwallet.pendingDeposits", JSON.stringify([params])),
    JSON.parse(paramsMatch[1]!),
  )

  await page.getByRole("navigation").getByRole("button", { name: "Withdraw" }).click()
  await page.getByPlaceholder("Enter or paste address").fill(RECIPIENT)
  await expect(page.getByRole("button", { name: "Continue" })).toBeEnabled({ timeout: 30_000 })

  const receiveAs = page.getByRole("button", { name: /DAI/ }).first()
  await receiveAs.click()
  await page.getByRole("option", { name: /USDC/ }).click()
  await page.getByRole("button", { name: "Continue" }).click()

  // WithdrawToWalletModal predates the shared Modal component and is a plain modal div.
  const amountDialog = page.locator(".ww-modal.ww-deposit-warning")
  await amountDialog.getByLabel("Amount", { exact: true }).fill("2")
  await expect(amountDialog.locator('[data-quote-state="ready"]')).toBeVisible({ timeout: 60_000 })
  await expect(amountDialog.locator('[data-quote-state="ready"]')).toContainText("USDC")

  await amountDialog.getByRole("button", { name: "Withdraw money" }).click()
  const confirm = amountDialog.getByRole("button", { name: "Confirm Withdrawal" })
  await expect(confirm).toBeEnabled({ timeout: 180_000 })
  await confirm.click()

  // The detail sheet is fed by WithdrawalTrackingService and changes to Paid only after the
  // relayer's real L1 transaction, so this is deliberately stronger than a UI success toast.
  await expect(page.getByText("Paid", { exact: true })).toBeVisible({ timeout: 600_000 })
})
