import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test } from "@playwright/test"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import type { Address } from "viem"
import { mineBlocks, warpChainBy } from "../support/chain"
import {
  addVirtualAuthenticator,
  forwardBrowserProblems,
  raceErrorModal,
  FLOW_TIMEOUT,
  walletKey,
} from "../support/browser"
import { onboard } from "../support/onboarding"
import { fundWalletBalance } from "../support/l1"
import { liveSwapSandbox } from "../../../sdk/test/utils/liveSwapSandbox"

// One onboarded creator; the visitor is a fresh context with no account, paying with the link's
// voucher. The running relayer must finalize the burn AND execute the advertised swap.
test("visitor with no account withdraws a direct paylink as USDC through the relayer", async ({
  browser,
  context,
  page,
}) => {
  test.setTimeout(2 * FLOW_TIMEOUT)
  const sandbox = await liveSwapSandbox()
  const payout = privateKeyToAccount(generatePrivateKey()).address
  const balanceBefore = await sandbox.balance(sandbox.usdc, payout)
  await addVirtualAuthenticator(context, page)
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  forwardBrowserProblems(page, "creator")
  const handle = suiteHandle("pv")
  const creatorAddress = await onboard(page, handle, FLOW_TIMEOUT)
  await fundWalletBalance(page, creatorAddress, 50n * 10n ** 18n)
  await page.getByRole("button", { name: "Create payment link" }).click()
  await page.getByLabel("Amount", { exact: true }).fill("20")
  await page.getByLabel("Add note (optional)").fill("for the tickets")
  await page.getByRole("button", { name: "Next" }).click()
  await page.getByRole("button", { name: "Confirm", exact: true }).click()
  await expect(page.getByTestId("paylink-create")).toBeEnabled({ timeout: 180_000 })
  await page.getByTestId("paylink-create").click()
  await raceErrorModal(page, "Date created")
  await page.getByRole("button", { name: "Copy paylink" }).click()
  const link = await page.evaluate(() => navigator.clipboard.readText())
  expect(link).toContain("/link#")
  await mineBlocks(2)
  await warpChainBy(605)

  const visitorContext = await browser.newContext()
  try {
    const visitor = await visitorContext.newPage()
    forwardBrowserProblems(visitor, "visitor")
    await visitor.goto(link)
    // The memo rides the funding transfer; a browser with no account still reads it.
    await expect(visitor.getByText("for the tickets")).toBeVisible({ timeout: 120_000 })
    await visitor
      .getByRole("button", { name: "Claim to an Ethereum wallet" })
      .click({ timeout: 120_000 })
    await visitor.getByPlaceholder("Paste an address").fill(payout)
    await visitor.getByRole("button", { name: "Token" }).click()
    await visitor.getByRole("option", { name: /USDC/ }).click()
    await expect(visitor.locator('[data-quote-state="ready"]')).toContainText("USDC", {
      timeout: 60_000,
    })
    await visitor.getByRole("button", { name: "Claim", exact: true }).click()
    await visitor.getByRole("button", { name: /^Confirm and claim/ }).click({ timeout: 180_000 })

    const readSwap = async () =>
      visitor.evaluate(
        ({ address, prefix }) => {
          const key = Object.keys(localStorage).find(
            (k) => k.startsWith(prefix) && k.endsWith("@obsidion/withdrawals/records"),
          )
          const records = Object.values(
            JSON.parse(key ? localStorage.getItem(key) ?? "{}" : "{}"),
          ) as {
            recipient: string
            phase: string
            swapOutput?: string
            swapEscrow?: string
            swapEstimatedOut?: string
            l2TxHash?: string
            error?: string
          }[]
          return records.find((r) => r.recipient.toLowerCase() === address.toLowerCase()) ?? null
        },
        { address: payout, prefix: await walletKey("") },
      )
    const waitForSubmittedSwap = async () => {
      const deadline = Date.now() + 300_000
      while (Date.now() < deadline) {
        const record = await readSwap()
        if (record?.phase === "failed") {
          throw new Error(record.error ?? "Visitor withdrawal failed before submission")
        }
        if (record?.l2TxHash) return record
        await visitor.waitForTimeout(1_000)
      }
      throw new Error("Visitor withdrawal was not submitted within 300 seconds")
    }
    const swap = await waitForSubmittedSwap()
    expect(swap).toMatchObject({ swapOutput: "USDC" })
    expect(swap.l2TxHash).toMatch(/^0x/)
    expect(swap.swapEscrow).toMatch(/^0x[0-9a-fA-F]{40}$/)
    const expectedOutput = BigInt(swap.swapEstimatedOut!)
    await expect
      .poll(
        async () => {
          await mineBlocks(1)
          return (await sandbox.balance(sandbox.usdc, payout)) - balanceBefore
        },
        { timeout: 240_000, intervals: [10_000] },
      )
      .toBe(expectedOutput)
    expect(await sandbox.balance(sandbox.token, swap.swapEscrow as Address)).toBe(0n)
    await expect.poll(readSwap, { timeout: 60_000 }).toMatchObject({ phase: "done" })
    // Reopened, the link reports this browser's own withdrawal rather than "someone claimed it".
    await visitor.reload()
    await expect(visitor.getByText("You withdrew")).toBeVisible({ timeout: 60_000 })
  } finally {
    await visitorContext.close()
  }
})
