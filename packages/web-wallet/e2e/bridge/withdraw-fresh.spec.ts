import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { execSync } from "node:child_process"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { expect, test } from "@playwright/test"
import { createPublicClient, erc20Abi, http, parseAbi, type Address } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { mineBlocks } from "../support/chain"
import { depositIntoWallet, navigateTo } from "../support/wallet"
import { addVirtualAuthenticator, forwardBrowserProblems } from "../support/browser"
import { L1_RPC, pinnedDeployment } from "../support/l1"
import { onboard } from "../support/onboarding"

// The fresh-address withdrawal: a history-free L1 address receives USDC and a share of ETH for gas
// through two sponsored burns to two swap escrows, the ETH leg first. This spec drives the method
// step, the paste screen with its verdict, the amount sheet with the gas chip, the review and the
// two-leg working view, then holds L1 to what the wallet committed: both escrows execute, and the
// recipient's ETH and USDC gains are the two simulated outputs to the wei.
//
// The sandbox relayer runs each escrow once its release lands. A leg still parked at `swapping`
// after the release is completed through the operator script, the permissionless path the wallet's
// own "Run swap manually" takes; either way the assertion is the swap, not the release.
const FLOW_TIMEOUT = Number(process.env.E2E_TIMEOUT_MS ?? 1_200_000)
const BACKEND_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../../backend")
// Enough for the funds leg, the gas leg and both routes' fees at sandbox gas prices.
const DEPOSIT_TOKENS = 200n
const FUNDS_AMOUNT = "50"
const WALLET_NAME = "Ghost in mempool"

const SWAP_ESCROW_FACTORY_ABI = parseAbi([
  "function IMPLEMENTATION() view returns (address)",
  "event SwapEscrowExecuted(address indexed escrow, address tipRecipient)",
])
const SWAP_ESCROW_ABI = parseAbi(["function USDC() view returns (address)"])

interface StoredLeg {
  localId: string
  phase: string
  groupId?: string
  groupLeg?: string
  swapOutput?: string
  swapEscrow?: string
  swapNonce?: string
  swapRecoveryCommitment?: string
  swapRelayerTip?: string
  swapEstimatedOut?: string
  swapExecuteTxHash?: string
  recipient: string
}

test("fresh address: two sponsored burns land USDC and ETH at a history-free address", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT)
  forwardBrowserProblems(page)
  await addVirtualAuthenticator(context, page)

  // A key nobody has used: zero nonce, zero balance, no code, so the verdict is "fresh" and every
  // wei that lands is the withdrawal's.
  const recipient = privateKeyToAccount(generatePrivateKey()).address
  const l1 = createPublicClient({ transport: http(L1_RPC) })
  expect(await l1.getTransactionCount({ address: recipient })).toBe(0)
  expect(await l1.getBalance({ address: recipient })).toBe(0n)

  const deployment = await pinnedDeployment()
  const factory = deployment.swapEscrowFactory as Address | undefined
  expect(factory, "the pinned sandbox deployment must publish a swapEscrowFactory").toBeTruthy()
  const implementation = await l1.readContract({
    address: factory!,
    abi: SWAP_ESCROW_FACTORY_ABI,
    functionName: "IMPLEMENTATION",
  })
  const usdc = await l1.readContract({
    address: implementation,
    abi: SWAP_ESCROW_ABI,
    functionName: "USDC",
  })
  const usdcBalance = () =>
    l1.readContract({ address: usdc, abi: erc20Abi, functionName: "balanceOf", args: [recipient] })

  await onboard(page, suiteHandle("wf"), FLOW_TIMEOUT)
  await depositIntoWallet(page, DEPOSIT_TOKENS)

  // Method step: the fresh option is selected by default.
  await navigateTo(page, "Withdraw")
  await expect(page.getByText("Select withdrawal method")).toBeVisible({ timeout: 60_000 })
  await page.getByRole("button", { name: "Continue" }).click()

  // Paste screen: the verdict reads the address on L1 and the screener clears it.
  const addressInput = page.getByPlaceholder("0x")
  await expect(addressInput).toBeVisible({ timeout: 30_000 })
  await addressInput.fill(recipient)
  await expect(page.getByText("Fresh address, no transactions found")).toBeVisible({
    timeout: 60_000,
  })
  await page.getByPlaceholder("e.g. Ghost in mempool").fill(WALLET_NAME)
  const proceed = page.getByRole("button", { name: "Continue" })
  await expect(proceed).toBeEnabled({ timeout: 60_000 })
  await proceed.click()

  // Amount sheet: the typed USDC amount plus the default $5 gas chip; both routes price live.
  const sheet = page.getByRole("dialog", { name: "Withdraw" })
  const amountInput = sheet.getByRole("textbox", { name: "Amount" })
  await expect(amountInput).toBeVisible({ timeout: 30_000 })
  await amountInput.fill(FUNDS_AMOUNT)
  const review = sheet.getByRole("button", { name: "Review" })
  for (let i = 0; i < 12 && !(await review.isEnabled()); i++) {
    await mineBlocks(2)
    await page.waitForTimeout(30_000)
  }
  await expect(review).toBeEnabled({ timeout: 120_000 })
  await review.click()

  await expect(sheet.getByText("Arrives as gas")).toBeVisible()
  await expect(sheet.getByText("2 withdrawals")).toBeVisible()
  const confirm = sheet.getByRole("button", { name: "Withdraw privately" })
  await expect(confirm).toBeEnabled({ timeout: 180_000 })
  await confirm.click()

  // The persisted records are the signal: both legs share a group id, and the tracker moves each
  // past `finalizing_l1` only after the relayer's real L1 release. The proven tip only advances
  // with mined L2 blocks, so drive between checks.
  const legs = () =>
    page.evaluate(() => {
      const key = Object.keys(localStorage).find((k) => k.endsWith("@obsidion/withdrawals/records"))
      const records = Object.values(
        JSON.parse(localStorage.getItem(key!) ?? "{}") as Record<string, StoredLeg>,
      )
      return records.filter((r) => r.groupId)
    })
  const released = (phase?: string) => phase === "swapping" || phase === "done"
  const bothReleased = (rows: StoredLeg[]) =>
    rows.length === 2 && rows.every((r) => released(r.phase))
  let rows = await legs()
  for (let i = 0; i < 48 && !bothReleased(rows); i++) {
    await mineBlocks(1)
    await page.waitForTimeout(10_000)
    rows = await legs()
  }
  expect(rows.length, "both legs must be recorded").toBe(2)
  const gas = rows.find((r) => r.groupLeg === "gas")!
  const funds = rows.find((r) => r.groupLeg === "funds")!
  expect(gas.groupId).toBe(funds.groupId)
  expect(gas.swapOutput).toBe("ETH")
  expect(funds.swapOutput).toBe("USDC")
  expect(gas.recipient.toLowerCase()).toBe(recipient.toLowerCase())
  expect(funds.recipient.toLowerCase()).toBe(recipient.toLowerCase())
  for (const leg of [gas, funds]) {
    expect(released(leg.phase), `${leg.groupLeg} leg released (${leg.phase})`).toBe(true)
    expect(leg.swapEscrow).toBeTruthy()
    expect(leg.swapRelayerTip).toMatch(/^[1-9]\d*$/)
    expect(leg.swapEstimatedOut).toMatch(/^[1-9]\d*$/)
  }

  // A leg the relayer has not run yet is completed by hand, the way the wallet's own button does.
  for (const leg of [gas, funds]) {
    if (leg.phase !== "swapping") continue
    const out = execSync(
      `pnpm exec tsx scripts/executeSandboxSwapEscrow.ts ${leg.swapOutput} ${leg.recipient} ` +
        `${leg.swapRecoveryCommitment} ${leg.swapRelayerTip} ${leg.swapNonce}`,
      { cwd: BACKEND_DIR, stdio: "pipe", timeout: 300_000 },
    ).toString()
    const escrowDai = out.match(/ESCROW_DAI: (\d+)/)
    expect(escrowDai, `no ESCROW_DAI in:\n${out.slice(-800)}`).toBeTruthy()
    expect(BigInt(escrowDai![1]!)).toBeGreaterThan(0n)
  }

  // Whoever ran them, the tracker settles each record off its emptied escrow.
  const bothDone = (list: StoredLeg[]) => list.length === 2 && list.every((r) => r.phase === "done")
  for (let i = 0; i < 12 && !bothDone(rows); i++) {
    await mineBlocks(1)
    await page.waitForTimeout(10_000)
    rows = await legs()
  }
  expect(rows.map((r) => [r.groupLeg, r.phase])).toEqual(
    expect.arrayContaining([
      ["gas", "done"],
      ["funds", "done"],
    ]),
  )

  // What L1 paid, against what the wallet simulated: each escrow executed, and the recipient's
  // gains are the two estimates. The ETH leg unwraps to native ETH, so the balance is the measure.
  for (const leg of rows) {
    const [executed] = await l1.getLogs({
      address: factory!,
      event: SWAP_ESCROW_FACTORY_ABI[1],
      args: { escrow: leg.swapEscrow as Address },
      fromBlock: 0n,
    })
    expect(
      executed,
      `SwapEscrowExecuted must have fired for the ${leg.groupLeg} escrow`,
    ).toBeTruthy()
    expect(executed!.transactionHash.toLowerCase()).toBe(leg.swapExecuteTxHash!.toLowerCase())
  }
  const gasRow = rows.find((r) => r.groupLeg === "gas")!
  const fundsRow = rows.find((r) => r.groupLeg === "funds")!
  expect(await usdcBalance()).toBe(BigInt(fundsRow.swapEstimatedOut!))
  expect(await l1.getBalance({ address: recipient })).toBe(BigInt(gasRow.swapEstimatedOut!))

  // The feed shows the pair as one withdrawal to the named address.
  await navigateTo(page, "Home")
  await expect(page.getByText(WALLET_NAME).first()).toBeVisible({ timeout: 60_000 })
  await expect(page.getByText("Fresh address").first()).toBeVisible()
})
