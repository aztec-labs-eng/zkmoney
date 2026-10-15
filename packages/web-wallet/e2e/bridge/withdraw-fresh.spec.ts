import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { execSync } from "node:child_process"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { expect, test } from "@playwright/test"
import { createPublicClient, erc20Abi, getAbiItem, http, parseAbi, type Address } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { mineBlocks } from "../support/chain"
import { depositIntoWallet, navigateTo } from "../support/wallet"
import {
  addVirtualAuthenticator,
  assertionCount,
  forwardBrowserProblems,
  readAccountStorage,
} from "../support/browser"
import { L1_RPC, pinnedDeployment } from "../support/l1"
import { onboard } from "../support/onboarding"

// A history-free L1 address receives USDC and a share of ETH for gas through one sponsored burn to
// one swap escrow, which swaps the gas share to ETH before its USDC route. L1 is held to what the
// wallet committed: the escrow executes, and the recipient's USDC and ETH gains are the two
// simulated outputs to the wei.
//
// The sheet closes as the passkey ceremony ends: the burn runs on under the bell.
//
// The sandbox relayer runs the escrow once its release lands. A record still parked at `swapping`
// after the release is completed through the operator script, the permissionless path the wallet's
// own "Run swap manually" takes; either way the assertion is the swap, not the release.
const FLOW_TIMEOUT = Number(process.env.E2E_TIMEOUT_MS ?? 1_200_000)
const SANDBOX_ENV_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../tooling/sandbox-env",
)
const WALLET_NAME = "Ghost in mempool"
const WITHDRAWALS_KEY = "@obsidion/withdrawals/records"

const SWAP_ESCROW_FACTORY_ABI = parseAbi([
  "function IMPLEMENTATION() view returns (address)",
  "event EscrowExecuted(address indexed escrow, address tipRecipient)",
])
const SWAP_ESCROW_ABI = parseAbi(["function USDC() view returns (address)"])

interface StoredWithdrawal {
  phase: string
  groupId?: string
  swapOutput?: string
  swapEscrow?: string
  swapEscrowLayout?: string
  swapNonce?: string
  swapRecoveryCommitment?: string
  swapRelayerTip?: string
  swapDaiForGas?: string
  swapMinEthForGas?: string
  swapEstimatedOut?: string
  swapEstimatedGasOut?: string
  swapExecuteTxHash?: string
  recipient: string
}

test("fresh address: one sponsored burn lands USDC and ETH for gas", async ({ context, page }) => {
  test.setTimeout(FLOW_TIMEOUT)
  forwardBrowserProblems(page)
  const authenticator = await addVirtualAuthenticator(context, page)

  // A key nobody has used: zero nonce, zero balance, no code, so the verdict is "fresh" and every
  // wei that lands is the withdrawal's.
  const recipient = privateKeyToAccount(generatePrivateKey()).address
  const l1 = createPublicClient({ transport: http(L1_RPC) })

  const factory = (await pinnedDeployment()).swapEscrowFactoryV2 as Address | undefined
  expect(factory, "the pinned sandbox deployment must publish a swapEscrowFactoryV2").toBeTruthy()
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
  // Enough for the funds, the gas share and the route's fee at sandbox gas prices.
  await depositIntoWallet(page, 200n)

  // Method step: each card opens its branch.
  await navigateTo(page, "Withdraw")
  await expect(page.getByText("Select withdrawal method")).toBeVisible({ timeout: 60_000 })
  await page.getByRole("button", { name: /Withdraw to a fresh address/ }).click()

  // Paste screen: the verdict reads the address on L1 and the screener clears it.
  const addressInput = page.getByPlaceholder("0x")
  await expect(addressInput).toBeVisible({ timeout: 30_000 })
  await addressInput.fill(recipient)
  await expect(page.getByText("Looks fresh")).toBeVisible({
    timeout: 60_000,
  })
  await page.getByPlaceholder("e.g. Ghost in mempool").fill(WALLET_NAME)
  const proceed = page.getByRole("button", { name: "Continue" })
  await expect(proceed).toBeEnabled({ timeout: 60_000 })
  await proceed.click()

  // Amount sheet: USDC picked over the DAI default, the typed amount plus the default $5 gas chip;
  // the escrow prices live, gas swap included.
  const sheet = page.getByRole("dialog", { name: "Withdraw", exact: true })
  const amountInput = sheet.getByRole("textbox", { name: "Amount" })
  await expect(amountInput).toBeVisible({ timeout: 30_000 })
  await amountInput.fill("50")
  await sheet.getByRole("button", { name: "Receive as" }).click()
  await sheet.getByRole("option", { name: /USDC/ }).click()
  const review = sheet.getByRole("button", { name: "Review" })
  await expect(review).toBeEnabled({ timeout: 300_000 })
  await review.click()

  await expect(sheet.getByText("Arrives as gas")).toBeVisible()
  await expect(sheet.getByText("1 withdrawal")).toBeVisible()
  const confirm = sheet.getByRole("button", { name: "Withdraw privately" })
  await expect(confirm).toBeEnabled({ timeout: 180_000 })
  const signedBefore = await assertionCount(authenticator)
  await confirm.click()

  // The persisted record is the signal: the tracker moves it past `finalizing_l1` only after the
  // relayer's real L1 release. The proven tip only advances with mined L2 blocks, so drive between
  // checks.
  const record = async () =>
    Object.values(
      (await readAccountStorage<Record<string, StoredWithdrawal>>(page, WITHDRAWALS_KEY)) ?? {},
    ).find((r) => r.recipient.toLowerCase() === recipient.toLowerCase())
  const released = (phase?: string) => phase === "swapping" || phase === "done"

  // The sheet leaves before the burn has mined; no record yet passes too.
  await expect(sheet).toBeHidden({ timeout: 180_000 })
  expect(new URL(page.url()).pathname).toBe("/")

  let burn = await record()
  for (let i = 0; i < 48 && !released(burn?.phase); i++) {
    await mineBlocks(1)
    await page.waitForTimeout(10_000)
    burn = await record()
  }
  expect(burn, "the withdrawal must be recorded").toBeTruthy()
  expect(released(burn!.phase), `the withdrawal released (${burn!.phase})`).toBe(true)
  expect((await assertionCount(authenticator)) - signedBefore, "passkey signatures").toBe(1)
  expect(burn!.groupId).toBeUndefined()
  expect(burn!.swapOutput).toBe("USDC")
  expect(burn!.swapEscrowLayout).toBe("v2")
  expect(burn!.swapDaiForGas).toBe((5n * 10n ** 18n).toString())
  expect(burn!.swapRelayerTip).toMatch(/^[1-9]\d*$/)
  expect(burn!.swapEstimatedOut).toMatch(/^[1-9]\d*$/)
  expect(burn!.swapEstimatedGasOut).toMatch(/^[1-9]\d*$/)
  // An escrow the relayer has not run yet is completed by hand, the way the wallet's own button does.
  if (burn!.phase === "swapping") {
    const out = execSync(
      `pnpm exec tsx scripts/executeSandboxSwapEscrow.ts ${burn!.swapOutput} ${burn!.recipient} ` +
        `${burn!.swapRecoveryCommitment} ${burn!.swapRelayerTip} ${burn!.swapNonce} ` +
        `${burn!.swapDaiForGas} ${burn!.swapMinEthForGas ?? 0}`,
      { cwd: SANDBOX_ENV_DIR, stdio: "pipe", timeout: 300_000 },
    ).toString()
    // An empty escrow means the relayer ran the swap between the record read and this call; the
    // executed log and the recipient's balances below still hold it to the estimate.
    expect(out, `no ESCROW_DAI in:\n${out.slice(-800)}`).toMatch(/ESCROW_DAI: \d+/)
  }

  // Whoever ran it, the tracker settles the record off its emptied escrow.
  for (let i = 0; i < 12 && burn?.phase !== "done"; i++) {
    await mineBlocks(1)
    await page.waitForTimeout(10_000)
    burn = await record()
  }
  expect(burn!.phase).toBe("done")

  // What L1 paid, against what the wallet simulated: the escrow executed, and the recipient's gains
  // are the two estimates. The gas swap unwraps to native ETH, so the balance is the measure.
  const [executed] = await l1.getLogs({
    address: factory!,
    event: getAbiItem({ abi: SWAP_ESCROW_FACTORY_ABI, name: "EscrowExecuted" }),
    args: { escrow: burn!.swapEscrow as Address },
    fromBlock: 0n,
  })
  expect(executed, "no EscrowExecuted for the escrow").toBeTruthy()
  expect(executed!.transactionHash.toLowerCase()).toBe(burn!.swapExecuteTxHash!.toLowerCase())
  expect(await usdcBalance()).toBe(BigInt(burn!.swapEstimatedOut!))
  expect(await l1.getBalance({ address: recipient })).toBe(BigInt(burn!.swapEstimatedGasOut!))

  // The feed shows the withdrawal to the named address. Home previews three rows, and the
  // signup's deposit, registration and tag purchase can fill them.
  await navigateTo(page, "Activity")
  await expect(page.getByText(WALLET_NAME).first()).toBeVisible({ timeout: 60_000 })
})
