import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test, type Page } from "@playwright/test"
import { createPublicClient, erc20Abi, http, parseAbi, type Address, type PublicClient } from "viem"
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

// A history-free L1 address receives a withdrawal through sponsored withdrawal to swap escrows. L1 is held
// to what the wallet committed: the sandbox relayer runs every swap through the operation executor
// once the release funds its escrow, and the recipient's gains are the simulated outputs to the wei.
//
// One passkey signature covers the withdrawals, and the sheet closes as that ceremony ends: the burns run
// on under the bell.
const FLOW_TIMEOUT = Number(process.env.E2E_TIMEOUT_MS ?? 1_200_000)
const WALLET_NAME = "Ghost in mempool"
const WITHDRAWALS_KEY = "@obsidion/withdrawals/records"

const SWAP_ESCROW_FACTORY_ABI = parseAbi([
  "function IMPLEMENTATION() view returns (address)",
  "event SwapEscrowExecuted(address indexed escrow, address tipRecipient)",
])
const SWAP_ESCROW_ABI = parseAbi(["function USDC() view returns (address)"])

interface StoredLeg {
  phase: string
  groupId?: string
  groupLeg?: string
  swapOutput?: string
  swapEscrow?: string
  swapRelayerTip?: string
  swapEstimatedOut?: string
  swapExecuteTxHash?: string
  recipient: string
}

/** The pinned deployment's swap factory, the executor the relayer runs operations through, and USDC. */
async function swapStack(l1: PublicClient) {
  const deployment = await pinnedDeployment()
  const factory = deployment.swapEscrowFactory as Address | undefined
  expect(factory, "the pinned sandbox deployment must publish a swapEscrowFactory").toBeTruthy()
  const executor = deployment.operationExecutor as Address | undefined
  expect(executor, "the pinned sandbox deployment must publish an operationExecutor").toBeTruthy()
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
  return { factory: factory!, executor: executor!, usdc }
}

/** Onboard, fund, and open the amount sheet for `recipient` through the fresh-address branch. */
async function openFreshSheet(page: Page, handle: string, deposit: bigint, recipient: Address) {
  await onboard(page, handle, FLOW_TIMEOUT)
  await depositIntoWallet(page, deposit)

  await navigateTo(page, "Withdraw")
  await expect(page.getByText("Select withdrawal method")).toBeVisible({ timeout: 60_000 })
  await page.getByRole("button", { name: /Withdraw to a fresh address/ }).click()

  // Paste screen: the verdict reads the address on L1 and the screener clears it.
  const addressInput = page.getByPlaceholder("0x")
  await expect(addressInput).toBeVisible({ timeout: 30_000 })
  await addressInput.fill(recipient)
  await expect(page.getByText("Looks fresh")).toBeVisible({ timeout: 60_000 })
  await page.getByPlaceholder("e.g. Ghost in mempool").fill(WALLET_NAME)
  const proceed = page.getByRole("button", { name: "Continue" })
  await expect(proceed).toBeEnabled({ timeout: 60_000 })
  await proceed.click()

  const sheet = page.getByRole("dialog", { name: "Withdraw", exact: true })
  await expect(sheet.getByRole("textbox", { name: "Amount" })).toBeVisible({ timeout: 30_000 })
  return sheet
}

/**
 * The persisted records to `recipient` once each has settled `done`. The tracker moves a record past
 * `finalizing_l1` only after the relayer's L1 release, and to `done` only once its escrow is emptied;
 * the proven tip only advances with mined L2 blocks, so drive between checks.
 */
async function settledRecords(page: Page, recipient: Address, count: number) {
  const records = async () =>
    Object.values(
      (await readAccountStorage<Record<string, StoredLeg>>(page, WITHDRAWALS_KEY)) ?? {},
    ).filter((r) => r.recipient.toLowerCase() === recipient.toLowerCase())
  let rows = await records()
  for (
    let i = 0;
    i < 60 && !(rows.length === count && rows.every((r) => r.phase === "done"));
    i++
  ) {
    await mineBlocks(1)
    await page.waitForTimeout(10_000)
    rows = await records()
  }
  expect(rows.map((r) => r.phase)).toEqual(Array(count).fill("done"))
  return rows
}

/** The relayer ran the record's swap: the escrow executed in the recorded tx, tipping the executor. */
async function expectRelayedSwap(
  l1: PublicClient,
  { factory, executor }: { factory: Address; executor: Address },
  record: StoredLeg,
) {
  expect(record.swapRelayerTip).toMatch(/^[1-9]\d*$/)
  expect(record.swapEstimatedOut).toMatch(/^[1-9]\d*$/)
  const [executed] = await l1.getLogs({
    address: factory,
    event: SWAP_ESCROW_FACTORY_ABI[1],
    args: { escrow: record.swapEscrow as Address },
    fromBlock: 0n,
  })
  expect(executed, `no SwapEscrowExecuted for the ${record.swapOutput} escrow`).toBeTruthy()
  expect(executed!.transactionHash.toLowerCase()).toBe(record.swapExecuteTxHash!.toLowerCase())
  expect(executed!.args.tipRecipient!.toLowerCase(), "the relayer ran the swap").toBe(
    executor.toLowerCase(),
  )
}

test("fresh address: two sponsored burns land USDC and ETH", async ({ context, page }) => {
  test.setTimeout(FLOW_TIMEOUT)
  forwardBrowserProblems(page)
  const authenticator = await addVirtualAuthenticator(context, page)

  // A key nobody has used: zero nonce, zero balance, no code, so the verdict is "fresh" and every
  // wei that lands is the withdrawal's.
  const recipient = privateKeyToAccount(generatePrivateKey()).address
  const l1 = createPublicClient({ transport: http(L1_RPC) })
  const stack = await swapStack(l1)

  // Enough for the funds leg, the gas leg and both routes' fees at sandbox gas prices.
  const sheet = await openFreshSheet(page, suiteHandle("wf"), 200n, recipient)

  // USDC picked over the DAI default, the typed amount plus the default $5 gas chip; both routes
  // price live.
  await sheet.getByRole("textbox", { name: "Amount" }).fill("50")
  await sheet.getByRole("button", { name: "Receive as" }).click()
  await sheet.getByRole("option", { name: /USDC/ }).click()
  const review = sheet.getByRole("button", { name: "Review" })
  await expect(review).toBeEnabled({ timeout: 300_000 })
  await review.click()

  await expect(sheet.getByText("Arrives as gas")).toBeVisible()
  await expect(sheet.getByText("2 withdrawals")).toBeVisible()
  const confirm = sheet.getByRole("button", { name: "Withdraw privately" })
  await expect(confirm).toBeEnabled({ timeout: 180_000 })
  const signedBefore = await assertionCount(authenticator)
  await confirm.click()

  // The sheet leaves before a burn has mined.
  await expect(sheet).toBeHidden({ timeout: 180_000 })
  expect(new URL(page.url()).pathname).toBe("/")

  const rows = await settledRecords(page, recipient, 2)
  expect(
    (await assertionCount(authenticator)) - signedBefore,
    "passkey signatures for both burns",
  ).toBe(1)
  const gas = rows.find((r) => r.groupLeg === "gas")!
  const funds = rows.find((r) => r.groupLeg === "funds")!
  expect(gas.groupId).toBeTruthy()
  expect(gas.groupId).toBe(funds.groupId)
  expect(gas.swapOutput).toBe("ETH")
  expect(funds.swapOutput).toBe("USDC")
  expect(gas.swapEscrow).not.toBe(funds.swapEscrow)

  // What L1 paid, against what the wallet simulated. The ETH leg unwraps to native ETH, so the
  // balance is the measure.
  for (const leg of rows) await expectRelayedSwap(l1, stack, leg)
  const usdcBalance = await l1.readContract({
    address: stack.usdc,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [recipient],
  })
  expect(usdcBalance).toBe(BigInt(funds.swapEstimatedOut!))
  expect(await l1.getBalance({ address: recipient })).toBe(BigInt(gas.swapEstimatedOut!))

  // The feed shows the pair as one withdrawal to the named address.
  await navigateTo(page, "Home")
  await expect(page.getByText(WALLET_NAME).first()).toBeVisible({ timeout: 60_000 })
  // Scoped to the feed and exact: the Home hero's fresh-address slide holds the same words.
  await expect(
    page.locator(".ww-home__wallet").getByText("Fresh address", { exact: true }).first(),
  ).toBeVisible()
})

test("fresh address: ETH funds land in one withdrawal, with no gas leg", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT)
  forwardBrowserProblems(page)
  const authenticator = await addVirtualAuthenticator(context, page)

  const recipient = privateKeyToAccount(generatePrivateKey()).address
  const l1 = createPublicClient({ transport: http(L1_RPC) })
  const stack = await swapStack(l1)

  const sheet = await openFreshSheet(page, suiteHandle("wfe"), 100n, recipient)

  // ETH funds are the address's gas: the gas share goes away with the pick.
  await expect(sheet.getByText("Gas for the address")).toBeVisible()
  await sheet.getByRole("button", { name: "Receive as" }).click()
  await sheet.getByRole("option", { name: /ETH/ }).click()
  await expect(sheet.getByText("Gas for the address")).toBeHidden()
  await sheet.getByRole("textbox", { name: "Amount" }).fill("30")
  const review = sheet.getByRole("button", { name: "Review" })
  await expect(review).toBeEnabled({ timeout: 300_000 })
  await review.click()

  await expect(sheet.getByText("1 withdrawal")).toBeVisible()
  await expect(sheet.getByText("Arrives as gas")).toBeHidden()
  const confirm = sheet.getByRole("button", { name: "Withdraw privately" })
  await expect(confirm).toBeEnabled({ timeout: 180_000 })
  const signedBefore = await assertionCount(authenticator)
  await confirm.click()
  await expect(sheet).toBeHidden({ timeout: 180_000 })

  const [record] = await settledRecords(page, recipient, 1)
  expect((await assertionCount(authenticator)) - signedBefore).toBe(1)
  expect(record!.swapOutput).toBe("ETH")
  expect(record!.groupId).toBeUndefined()
  await expectRelayedSwap(l1, stack, record!)
  expect(await l1.getBalance({ address: recipient })).toBe(BigInt(record!.swapEstimatedOut!))

  // A plain withdrawal row to the named address, not a fresh-address group.
  await navigateTo(page, "Home")
  await expect(page.getByText(WALLET_NAME).first()).toBeVisible({ timeout: 60_000 })
  await expect(
    page.locator(".ww-home__wallet").getByText("Fresh address", { exact: true }),
  ).toHaveCount(0)
})
