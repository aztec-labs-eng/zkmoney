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

// Two real, onboarded browser accounts. The running relayer must finalize the burn AND execute
// the advertised swap. There is deliberately no manual escrow deployment/release fallback.
test("account holder withdraws a direct paylink as USDC through the relayer", async ({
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
  const handle = suiteHandle("ps")
  const creatorAddress = await onboard(page, handle, FLOW_TIMEOUT)
  const recipientContext = await browser.newContext()
  try {
    const recipient = await recipientContext.newPage()
    await addVirtualAuthenticator(recipientContext, recipient)
    forwardBrowserProblems(recipient, "recipient")
    await onboard(recipient, `${handle}r`, FLOW_TIMEOUT)
    await fundWalletBalance(page, creatorAddress, 50n * 10n ** 18n)
    await page.getByRole("button", { name: "Create payment link" }).click()
    await page.getByLabel("Amount", { exact: true }).fill("20")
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
    await recipient.getByRole("option", { name: /USDC/ }).click()
    await expect(recipient.locator('[data-quote-state="ready"]')).toContainText("USDC", {
      timeout: 60_000,
    })
    await recipient.getByRole("button", { name: "Claim", exact: true }).click()
    await recipient.getByRole("button", { name: /^Confirm and claim/ }).click({ timeout: 180_000 })

    const readSwap = async () =>
      recipient.evaluate(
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
            txHash?: string
          }[]
          return records.find((r) => r.recipient.toLowerCase() === address.toLowerCase()) ?? null
        },
        { address: payout, prefix: await walletKey("") },
      )
    await expect.poll(readSwap, { timeout: 180_000 }).toMatchObject({ swapOutput: "USDC" })
    const swap = (await readSwap())!
    expect(swap.swapEscrow).toMatch(/^0x[0-9a-fA-F]{40}$/)
    expect(swap.swapEstimatedOut).toMatch(/^[1-9][0-9]*$/)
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
