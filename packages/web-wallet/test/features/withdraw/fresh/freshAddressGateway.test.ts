// @vitest-environment node
// The release request hashes its selectors in one realm, which jsdom splits.
/**
 * The fresh-address withdrawal: one burn whose payout lands the funds as the picked asset and the gas
 * share as ETH, its fee on top of what the recipient should receive. The deployment's
 * MultiStepExecutor sells the gas share; the ETH route takes none.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { EXECUTOR, EXECUTOR_TUPLE } from "../../../support/executor"
import { assignReads } from "../../../support/fakeReads"
import { testPage, testCore, closeTestSession } from "../../../support/page"
import { openTestSession } from "../../../support/session"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { AccountKit } from "@obsidion/front-core"
import { formatUnits, getAddress, parseUnits, type Address, type Hex } from "viem"
import { decodeMultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import {
  decodeExecutorSwap,
  decodeSwappedExecutorPayout,
  gasShareMinOut,
  stablecoinPayoutMinOut,
} from "@obsidion/sdk"
import { WITHDRAWAL_FEES } from "@obsidion/core/constants"
import { LIMIT, LIMIT_USD } from "../../../support/publicLimit"
import { TX_AMOUNT_CAP } from "../../../../../sdk/test/utils/constants"
import { allowanceReads, relayL1, relaySponsor } from "../../../support/relayBatches"
import { OXIDE_WITHDRAWER, portalDomain, releaseNode } from "../../../support/releaseReads"

const BURN_TX = `0x${"0b".repeat(32)}` as Hex
const RECIPIENT = getAddress(`0x${"dd".repeat(20)}`) as Address
const ACCOUNT = getAddress(`0x${"ac".repeat(20)}`)
const PORTAL = `0x${"70".repeat(20)}`
const USER = AztecAddress.fromStringUnsafe(`0x${"1b".repeat(32)}`)
const SWAP_TUPLE = {
  ...EXECUTOR_TUPLE,
  accountFactory: `0x${"af".repeat(20)}`,
  portal: PORTAL,
  l2Broadcaster: `0x${"1b".repeat(32)}`,
  l2Token: `0x${"2a".repeat(32)}`,
  oxideWithdrawer: OXIDE_WITHDRAWER,
}
const FEE = WITHDRAWAL_FEES.dai!

const QUOTE = {
  amountOut: 118_000_000n,
  decimals: 6,
  gasOut: parseUnits("0.0016", 18),
  floorAtomic: FEE,
}
const GAS = parseUnits("5", 18)
const BURN = parseUnits("120", 18) + GAS + QUOTE.floorAtomic
const INPUT = {
  recipient: RECIPIENT,
  recipientAlias: "Fresh",
  amountAtomic: parseUnits("120", 18) + QUOTE.floorAtomic,
  burnAtomic: BURN,
  gasAtomic: GAS,
  fundsAsset: "USDC" as const,
  quote: QUOTE,
}

vi.mock("../../../../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../src/config/env")>()),
  l1Transport: () => ({}),
}))
/** The L1 a release request's quote reads: its account factory predicts the wallet's account. */
const L1 = relayL1(ACCOUNT)
vi.mock("../../../../src/config/oxideTuple", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../src/config/oxideTuple")>()),
  l1PublicClient: () => L1.client,
}))
/** The rail that pays each burn's batch and its release request. */
const SPONSOR = relaySponsor()
const MASTER_SECRET = { toString: () => `0x${"11".repeat(32)}` }
const mockSecretKey = vi.fn(async () => MASTER_SECRET as never)
const fakeAuth = () => ({ getSecretKey: mockSecretKey })

const { submitFreshAddressWithdrawal } = await import(
  "@obsidion/wallet-features/flows/withdraw/freshAddressGateway"
)
const { activeNamespace, switchSession } = await import("../../../../src/session/session")
const { pageSessionDeps } = await import("../../../../src/app/sessionDeps")
beforeEach(() => {
  L1.deployed = false
  const page = testPage(fakeAuth())
  assignReads(page.chain, {
    oxideTuple: async () => ({ ...SWAP_TUPLE }),
    currentTxAmountCap: async () => TX_AMOUNT_CAP,
    multiStepExecutor: async () => EXECUTOR,
    portalDomain: async () => portalDomain(PORTAL),
  })
  void switchSession(activeNamespace(testCore().device), pageSessionDeps(page))
})
afterEach(closeTestSession)
const withdrawals = () => openTestSession().withdrawals

type ExitOpts = {
  useRawAmount?: boolean
  withdrawal: {
    executorPayout?: unknown
    multiStep?: { executor: unknown; operation: { userPayload: Buffer } }
  }
}
type ExitCall = [{ toString(): string }, string, unknown, ExitOpts]

/** The payout a burn's route runs. */
const payoutOf = ({ withdrawal }: ExitOpts) =>
  decodeSwappedExecutorPayout(
    decodeMultiStepPayload(withdrawal.multiStep!.operation.userPayload),
    SWAP_TUPLE.feeJar as Address,
    BURN,
  )

/** A burn that mines what it was asked to burn. */
const exitMock = () =>
  vi.fn(async (_to: unknown, amount: string) => ({
    txHash: BURN_TX,
    blockNumber: 43,
    amount: BigInt(amount),
    humanReadableAmount: formatUnits(BigInt(amount), 18),
    l1Recipient: RECIPIENT,
  }))

type Given = { screen?: () => Promise<unknown> }
const deps = ({ screen = async () => ({ compliant: true }) }: Given = {}) => {
  const kit = {
    wallet: {
      networkId: "0xnet",
      node: releaseNode({ getContract: async () => ({}) }),
      pxe: {},
      ...allowanceReads(),
    },
    account: { getAddress: () => USER },
    contractService: {},
    tokenService: {
      fetchTokenInformation: vi.fn(async () => ({ symbol: "DAI", decimals: 18 })),
      exitToL1PrivateSponsored: exitMock(),
    },
  }
  const session = openTestSession({
    ...kit,
    token: kit.tokenService,
    sponsors: { context: async () => SPONSOR },
  })
  return {
    ...kit,
    screener: { screen: vi.fn(screen) },
    session,
  } as unknown as Parameters<typeof submitFreshAddressWithdrawal>[0] & AccountKit
}

const exitCalls = (d: ReturnType<typeof deps>) =>
  (d.tokenService.exitToL1PrivateSponsored as ReturnType<typeof vi.fn>).mock.calls as ExitCall[]

beforeEach(async () => {
  localStorage.clear()
})

describe("submitFreshAddressWithdrawal", () => {
  it("burns once to the executor, whose release pays the address the asset and the gas share's ETH", async () => {
    const d = deps()
    const onStage = vi.fn()
    const record = await submitFreshAddressWithdrawal(d, INPUT, onStage)

    expect(onStage.mock.calls.map(([s]) => s)).toEqual(["building", "proving", "submitting"])
    expect(record).toMatchObject({
      phase: "l2_mined",
      l2TxHash: BURN_TX,
      recipient: RECIPIENT,
      recipientAlias: "Fresh",
      rawAmount: BURN.toString(),
    })
    expect(record.groupId).toBeUndefined()
    const nonce = record.stablecoinPayout!.nonce
    const minGasOut = gasShareMinOut(QUOTE.gasOut)
    expect(record.stablecoinPayout).toEqual({
      executor: EXECUTOR.address,
      wethAdapter: EXECUTOR.adapters.weth,
      minGasOut: minGasOut.toString(),
      output: "USDC",
      minOut: stablecoinPayoutMinOut(QUOTE.amountOut).toString(),
      daiForGas: GAS.toString(),
      nonce,
      estimatedOut: QUOTE.amountOut.toString(),
      estimatedGasOut: QUOTE.gasOut.toString(),
    })
    const [[to, amount, , opts]] = exitCalls(d)
    expect(exitCalls(d)).toHaveLength(1)
    expect(to.toString().toLowerCase()).toBe(EXECUTOR.address.toLowerCase())
    expect(amount).toBe(BURN.toString())
    expect(opts.useRawAmount).toBe(true)
    expect(payoutOf(opts)).toMatchObject({
      recipient: RECIPIENT,
      output: "USDC",
      fee: FEE,
      gas: { dai: GAS, minOut: minGasOut },
    })
    // The whole fee goes to the fee jar: the route tips no relayer.
    expect(
      decodeMultiStepPayload(opts.withdrawal.multiStep!.operation.userPayload).relayerTip,
    ).toBe(0n)
  })

  it("lands DAI with a gas share as a payout the wallet can recover, with no minimum", async () => {
    const d = deps()
    const quote = { ...QUOTE, amountOut: parseUnits("120", 18), decimals: 18 }
    const record = await submitFreshAddressWithdrawal(
      d,
      { ...INPUT, fundsAsset: "DAI", quote },
      vi.fn(),
    )
    expect(record.stablecoinPayout).toMatchObject({
      output: "DAI",
      minOut: "0",
      daiForGas: GAS.toString(),
    })
    expect(payoutOf(exitCalls(d)[0]![3])).toMatchObject({
      recipient: RECIPIENT,
      output: "DAI",
      minOut: 0n,
      gas: { dai: GAS },
    })
  })

  it("takes no gas share on the ETH route, which already pays ETH", async () => {
    const d = deps()
    const quote = { ...QUOTE, amountOut: parseUnits("0.04", 18), decimals: 18, gasOut: undefined }
    const record = await submitFreshAddressWithdrawal(
      d,
      { ...INPUT, fundsAsset: "ETH", quote },
      vi.fn(),
    )
    expect(record).toMatchObject({
      swapOutput: "ETH",
      executorSwap: { executor: EXECUTOR.address, wethAdapter: EXECUTOR.adapters.weth },
    })
    expect(record.stablecoinPayout).toBeUndefined()
    expect(exitCalls(d)[0]![1]).toBe(BURN.toString())
    // The executor's route pays only the fee and the swap: no gas share rides along.
    const { multiStep } = exitCalls(d)[0]![3].withdrawal
    expect(multiStep!.executor).toBe(EXECUTOR)
    expect(
      decodeExecutorSwap(decodeMultiStepPayload(multiStep!.operation.userPayload)),
    ).toMatchObject({ recipient: getAddress(INPUT.recipient), wethAdapter: EXECUTOR.adapters.weth })
  })

  it("burns DAI with no gas share straight to the address", async () => {
    const d = deps()
    const quote = { amountOut: 0n, decimals: 18, floorAtomic: FEE }
    const record = await submitFreshAddressWithdrawal(
      d,
      {
        ...INPUT,
        fundsAsset: "DAI",
        gasAtomic: 0n,
        burnAtomic: parseUnits("120", 18) + quote.floorAtomic,
        quote,
      },
      vi.fn(),
    )
    expect(record.swapOutput).toBeUndefined()
    const [[to, amount, , opts]] = exitCalls(d)
    expect(to.toString().toLowerCase()).toBe(RECIPIENT.toLowerCase())
    expect(amount).toBe((parseUnits("120", 18) + quote.floorAtomic).toString())
    expect(opts.withdrawal.executorPayout).toMatchObject({
      fee: FEE,
      deployment: { executor: EXECUTOR },
    })
  })

  it("refuses a gas share to an address with code before signing", async () => {
    L1.deployed = true
    const d = deps()
    await expect(submitFreshAddressWithdrawal(d, INPUT, vi.fn())).rejects.toMatchObject({
      code: "withdraw.gasShareToContract",
    })
    expect(exitCalls(d)).toHaveLength(0)
    expect(withdrawals().list.get().records).toHaveLength(0)
  })

  const blocked = async () => ({ compliant: false, reason: { message: "Sanctioned address" } })
  it.each<[string, Given & { locked?: boolean }, object]>([
    ["the screener blocks the address", { screen: blocked }, { code: "withdraw.addressRefused" }],
    [
      "the screener throws",
      { screen: () => Promise.reject(new Error("screener 503")) },
      { message: "screener 503" },
    ],
    ["the wallet is locked", { locked: true }, { code: "account.unlockWithPasskey" }],
  ])("aborts before the passkey opens or any record exists when %s", async (_, given, error) => {
    if (given.locked) mockSecretKey.mockResolvedValueOnce(undefined as never)
    const d = deps(given)
    await expect(submitFreshAddressWithdrawal(d, INPUT, vi.fn())).rejects.toMatchObject(error)
    expect(exitCalls(d)).toHaveLength(0)
    expect(withdrawals().list.get().records).toHaveLength(0)
  })
})

describe("submitFreshAddressWithdrawal — the per-withdrawal limit", () => {
  const LIMIT_ATOMIC = parseUnits(String(LIMIT), 18)

  it(`sends a burn of exactly ${LIMIT_USD}, gas share and fees included`, async () => {
    const d = deps()
    await submitFreshAddressWithdrawal(d, { ...INPUT, burnAtomic: LIMIT_ATOMIC }, vi.fn())
    expect(exitCalls(d).map(([, amount]) => amount)).toEqual([LIMIT_ATOMIC.toString()])
  })

  it("refuses one atomic unit more before screening, signing or recording", async () => {
    const d = deps()
    const run = submitFreshAddressWithdrawal(
      d,
      { ...INPUT, burnAtomic: LIMIT_ATOMIC + 1n },
      vi.fn(),
    )
    await expect(run).rejects.toMatchObject({ code: "withdraw.overPublicLimit" })
    expect(d.screener.screen).not.toHaveBeenCalled()
    expect(exitCalls(d)).toHaveLength(0)
    expect(withdrawals().list.get().records).toHaveLength(0)
  })
})
