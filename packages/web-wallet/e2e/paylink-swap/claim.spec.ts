import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test } from "../support/test"
import { WITHDRAWAL_FEES } from "@obsidion/core/constants"
import { deploymentMultiStepExecutor } from "@obsidion/core/oxide"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { mineBlocks, warpChainBy } from "../support/chain"
import {
  addVirtualAuthenticator,
  forwardBrowserProblems,
  openCreatedPaylink,
  FLOW_TIMEOUT,
  storedRecords,
  walletEntries,
} from "../support/browser"
import { onboard } from "../support/onboarding"
import { feeTokenPaid, fundWalletBalance, pinnedDeployment } from "../support/l1"
import { liveSwapSandbox } from "../../../sdk/test/utils/relayer/liveSwapSandbox"
import { openCreatePaymentLink } from "../support/wallet"

// Two real, onboarded browser accounts. The claim's burn asks for its release, and the relayer runs
// the advertised swap on the deployment's executor in that one L1 transaction.
test("account holder withdraws a direct paylink as ETH through the relayer", async ({
  browser,
  context,
  page,
}) => {
  test.setTimeout(2 * FLOW_TIMEOUT)
  const sandbox = await liveSwapSandbox()
  const payout = privateKeyToAccount(generatePrivateKey()).address
  const balanceBefore = await sandbox.client.getBalance({ address: payout })
  await addVirtualAuthenticator(context, page)
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  forwardBrowserProblems(page, "creator")
  const handle = suiteHandle("ps")
  const creatorAddress = await onboard(page, handle, FLOW_TIMEOUT)
  const recipientContext = await browser.newContext()
  try {
    const recipient = await recipientContext.newPage()
    await addVirtualAuthenticator(recipientContext, recipient)
    forwardBrowserProblems(recipient, "recipient")
    await onboard(recipient, `${handle}r`, FLOW_TIMEOUT)
    await fundWalletBalance(page, creatorAddress, 50n * 10n ** 18n)
    await openCreatePaymentLink(page)
    await page.getByLabel("Amount", { exact: true }).fill("20")
    await page.getByRole("button", { name: "Next" }).click()
    await page.getByRole("button", { name: "Review", exact: true }).click()
    await expect(page.getByTestId("paylink-create")).toBeEnabled({ timeout: 180_000 })
    await page.getByTestId("paylink-create").click()
    await openCreatedPaylink(page)
    await page.getByRole("button", { name: "Copy paylink" }).click()
    const link = await page.evaluate(() => navigator.clipboard.readText())
    expect(link).toContain("/link#")
    await mineBlocks(2)
    await warpChainBy(605)
    await recipient.evaluate((href) => {
      history.pushState(null, "", href)
      dispatchEvent(new PopStateEvent("popstate"))
    }, link)
    const claim = recipient.getByRole("dialog", { name: "Claim your payment" })
    await expect(claim.getByText("$20", { exact: true })).toBeVisible({ timeout: 60_000 })
    await claim
      .getByRole("button", { name: "Claim to an Ethereum wallet instead" })
      .click({ timeout: 180_000 })
    await recipient.getByPlaceholder("Paste an address").fill(payout)
    await recipient.getByRole("button", { name: "Token" }).click()
    await recipient.getByRole("option", { name: /ETH/ }).click()
    await expect(recipient.locator('[data-quote-state="ready"]')).toContainText("ETH", {
      timeout: 60_000,
    })
    await recipient.getByRole("button", { name: "Claim", exact: true }).click()
    await recipient.getByRole("button", { name: /^Confirm and claim/ }).click({ timeout: 180_000 })

    const readSwap = async () => {
      const records = storedRecords<{
        recipient: string
        phase: string
        rawAmount?: string
        withdrawalFee?: string
        proverTip?: string
        swapOutput?: string
        executorSwap?: { executor: string }
        swapEstimatedOut?: string
        l1TxHash?: string
      }>(await walletEntries(recipient), "withdrawals")
      return records.find((r) => r.recipient.toLowerCase() === payout.toLowerCase()) ?? null
    }
    await expect.poll(readSwap, { timeout: 180_000 }).toMatchObject({ swapOutput: "ETH" })
    const swap = (await readSwap())!
    const executor = deploymentMultiStepExecutor(sandbox.tuple.features ?? [])!
    expect(swap.executorSwap?.executor.toLowerCase()).toBe(executor.address.toLowerCase())
    expect(swap.swapEstimatedOut).toMatch(/^[1-9][0-9]*$/)
    const expectedOutput = BigInt(swap.swapEstimatedOut!)
    await expect
      .poll(
        async () => {
          await mineBlocks(1)
          return (await sandbox.client.getBalance({ address: payout })) - balanceBefore
        },
        { timeout: 240_000, intervals: [10_000] },
      )
      .toBe(expectedOutput)
    await expect.poll(readSwap, { timeout: 60_000 }).toMatchObject({ phase: "done" })
    // The link pays for its own swap: the wallet's fee goes whole to the jar, and the rest is swapped.
    expect(BigInt(swap.rawAmount!)).toBe(20n * 10n ** 18n)
    expect(BigInt(swap.withdrawalFee!)).toBe(WITHDRAWAL_FEES.dai)
    const fee = BigInt(swap.withdrawalFee!) + BigInt(swap.proverTip ?? 0)
    expect(await feeTokenPaid((await readSwap())!.l1TxHash!, executor.address)).toEqual({
      [(await pinnedDeployment()).fees.jar.toLowerCase()]: fee,
      [executor.adapters.makerPsm!.toLowerCase()]: BigInt(swap.rawAmount!) - fee,
    })
    await recipient.evaluate((href) => {
      history.pushState(null, "", href)
      dispatchEvent(new PopStateEvent("popstate"))
    }, link)
    await expect(
      recipient
        .getByRole("dialog", { name: "Claim your payment" })
        .getByText("Claimed", { exact: true }),
    ).toBeVisible({ timeout: 60_000 })
  } finally {
    await recipientContext.close()
  }
})
