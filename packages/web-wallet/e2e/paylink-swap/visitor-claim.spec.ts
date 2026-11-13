import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test } from "../support/test"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { mineBlocks, warpChainBy } from "../support/chain"
import {
  addVirtualAuthenticator,
  forwardBrowserProblems,
  raceErrorModal,
  FLOW_TIMEOUT,
  storedRecords,
  walletEntries,
} from "../support/browser"
import { onboard } from "../support/onboarding"
import { fundWalletBalance } from "../support/l1"
import { liveSwapSandbox } from "../../../sdk/test/utils/relayer/liveSwapSandbox"
import { openCreatePaymentLink } from "../support/wallet"

// One onboarded creator; the visitor is a fresh context with no account, paying with the link's
// voucher. The running relayer must release the burn through the stablecoin withdrawal executor.
test("visitor with no account withdraws a direct paylink as DAI through the relayer", async ({
  browser,
  context,
  page,
}) => {
  test.setTimeout(2 * FLOW_TIMEOUT)
  const sandbox = await liveSwapSandbox()
  const payout = privateKeyToAccount(generatePrivateKey()).address
  const balanceBefore = await sandbox.balance(sandbox.token, payout)
  await addVirtualAuthenticator(context, page)
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  forwardBrowserProblems(page, "creator")
  const handle = suiteHandle("pv")
  const creatorAddress = await onboard(page, handle, FLOW_TIMEOUT)
  await fundWalletBalance(page, creatorAddress, 50n * 10n ** 18n)
  await openCreatePaymentLink(page)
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
    await visitor.getByRole("option", { name: /DAI/ }).click()
    const claim = visitor.getByRole("button", { name: "Claim", exact: true })
    await expect(claim).toBeEnabled({ timeout: 60_000 })
    await claim.click()
    await visitor.getByRole("button", { name: /^Confirm and claim/ }).click({ timeout: 180_000 })

    const readPayout = async () => {
      const records = storedRecords<{
        recipient: string
        phase: string
        rawAmount?: string
        proverTip?: string
        withdrawalFee?: string
        relayerTip?: string
        swapEscrow?: string
        l2TxHash?: string
        error?: string
      }>(await walletEntries(visitor), "withdrawals")
      return records.find((r) => r.recipient.toLowerCase() === payout.toLowerCase()) ?? null
    }
    const waitForSubmitted = async () => {
      const deadline = Date.now() + 300_000
      while (Date.now() < deadline) {
        const record = await readPayout()
        if (record?.phase === "failed") {
          throw new Error(record.error ?? "Visitor withdrawal failed before submission")
        }
        if (record?.l2TxHash) return record
        await visitor.waitForTimeout(1_000)
      }
      throw new Error("Visitor withdrawal was not submitted within 300 seconds")
    }
    const payoutRecord = await waitForSubmitted()
    expect(payoutRecord.l2TxHash).toMatch(/^0x/)
    expect(payoutRecord.swapEscrow).toBeUndefined()
    expect(BigInt(payoutRecord.rawAmount!)).toBe(20n * 10n ** 18n)
    const net =
      BigInt(payoutRecord.rawAmount!) -
      BigInt(payoutRecord.proverTip ?? 0) -
      BigInt(payoutRecord.withdrawalFee ?? 0) -
      BigInt(payoutRecord.relayerTip!)
    await expect
      .poll(
        async () => {
          await mineBlocks(1)
          return (await sandbox.balance(sandbox.token, payout)) - balanceBefore
        },
        { timeout: 240_000, intervals: [10_000] },
      )
      .toBe(net)
    await expect.poll(readPayout, { timeout: 60_000 }).toMatchObject({ phase: "done" })
    // Reopened, the link reports this browser's own withdrawal rather than "someone claimed it".
    await visitor.reload()
    await expect(visitor.getByText("You withdrew")).toBeVisible({ timeout: 60_000 })
  } finally {
    await visitorContext.close()
  }
})
