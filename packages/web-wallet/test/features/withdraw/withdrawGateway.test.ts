/**
 * What the web withdraw rail persists about a mined burn. The tip is the load-bearing part: the
 * executor pays it out of the burned amount, and the record is the only place the sheet can learn
 * what the recipient is left with, since nothing reads it back off chain.
 */
import { WalletError } from "@obsidion/core/errors"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { fakeExecutors, fakeReads } from "../../support/fakeReads"
import { testPage, testCore, closeTestSession } from "../../support/page"
import { openTestSession } from "../../support/session"
import { custom, getAddress, parseUnits, type Address, type Hex } from "viem"
import { WITHDRAWAL_FEES, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { decodeMultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import { deriveRecoveryCommitment } from "@obsidion/l1-contracts/sipa_recovery_commitment.js"
import {
  decodeExecutorBridgeOut,
  decodeExecutorSwap,
  decodeSwappedExecutorPayout,
  stablecoinPayoutMinOut,
  type ScannedWithdrawEvent,
} from "@obsidion/sdk"
import type { BridgeOutPriced } from "@obsidion/wallet-features/flows/withdraw/bridgeOutQuote"
import {
  deriveStablecoinPayoutRecoverySalt,
  deriveSwapEscrowRecoverySalt,
  withdrawalAmounts,
  type AccountKit,
} from "@obsidion/front-core"
import { LIMIT, LIMIT_USD } from "../../support/publicLimit"
import {
  sendLikeTheWallet,
  watchWalletDb,
  type WalletSendOptions,
} from "../../support/submitBoundary"
import { operationRecord, testOperations } from "../../support/operations"

const L2_TX = `0x${"0a".repeat(32)}` as Hex
const TX_AMOUNT_CAP = 5166n * 10n ** 18n
// The tip a swap commits to is whatever the confirm step's simulation said; the gateway takes it as given.
const RELAYER_TIP = 3n * 10n ** 18n
const SWAP_COMMIT = { relayerTip: RELAYER_TIP, amountOut: 96_000_000n, decimals: 6 }
const RECIPIENT = `0x${"dd".repeat(20)}` as Address
// The wallet's Oxide account, as the stubbed account factory predicts it.
const ACCOUNT = getAddress(`0x${"ac".repeat(20)}`)
const PORTAL = `0x${"70".repeat(20)}`
const EXECUTORS = fakeExecutors(PORTAL)
const SWAP_TUPLE = {
  ...EXECUTORS.tuple,
  accountFactory: `0x${"af".repeat(20)}`,
  portal: PORTAL,
  token: `0x${"da".repeat(20)}`,
  // Leading byte below the BN254 modulus — AztecAddress rejects anything at or above the field.
  l2Broadcaster: `0x${"1b".repeat(32)}`,
  bridgeKey: "dai",
  feeJar: `0x${"6a".repeat(20)}`,
}
// The deployment's MultiStepExecutor, with every adapter a bridge-out or a swap to ETH calls.
const EXECUTOR = {
  id: "fea-multistep-v6",
  address: getAddress(`0x${"e0".repeat(20)}`),
  adapters: {
    makerPsm: getAddress(`0x${"a1".repeat(20)}`),
    curve: getAddress(`0x${"a2".repeat(20)}`),
    across: getAddress(`0x${"a3".repeat(20)}`),
    uniswapV3: getAddress(`0x${"a4".repeat(20)}`),
    weth: getAddress(`0x${"a5".repeat(20)}`),
  },
}
const multiStep = vi.fn(async (): Promise<typeof EXECUTOR | undefined> => undefined)

// The executor's withdrawal fee is priced in its own suites; here it costs nothing.
const executorAt = vi.fn(async (..._args: unknown[]) => ({ fee: 0n }))
vi.mock("../../../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/config/env")>()),
  // The tracker's rails build an L1 client this suite never reads.
  l1Transport: () => custom({ request: async () => undefined }),
}))
// The portal alone resolves no withdrawal wiring, so the chain watcher is skipped. Swap tests
// override the tuple per-test via mockTuple.
const PORTAL_ONLY = { portal: PORTAL, ...EXECUTORS.tuple }
const WIRED_TUPLE = {
  ...PORTAL_ONLY,
  token: SWAP_TUPLE.token,
  l2Token: `0x${"2a".repeat(32)}`,
}
const mockTuple = vi.fn<() => Record<string, string>>(() => ({ ...PORTAL_ONLY }))
const reads = fakeReads({
  oxideTuple: () => mockTuple(),
  currentTxAmountCap: () => TX_AMOUNT_CAP,
  withdrawalExecutorAt: EXECUTORS.withdrawalExecutorAt,
  multiStepExecutor: multiStep,
})
// Only the seams that would dial the network are stubbed; `requireTupleField` stays REAL, so the
// thin-manifest tests below assert the message and the rejection rule production actually has.
// A swap asks the account factory for the wallet's account.
const readContract = vi.fn(async ({ functionName }: { functionName: string }) =>
  functionName === "predictAccountAddress" ? ACCOUNT : undefined,
)
vi.mock("../../../src/config/oxideTuple", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/config/oxideTuple")>()),
  l1PublicClient: () => ({ readContract }),
}))
// The L1 token a burn's amount counts; its symbol differs from the L2 token's.
const SUSDS = `0x${"5d".repeat(20)}`
const l1Symbol = async (token: string) => (token === SUSDS ? "sUSDS" : "DAI")
vi.mock("../../../../front-core/src/engine/deposits/depositTokens", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  tokenMetadata: async (_page: unknown, token: string) => ({
    symbol: await l1Symbol(token),
    decimals: 18,
  }),
}))
// A swap's recovery account and salt derive from the passkey secret; an unlocked session answers it.
const MASTER_SECRET = { toString: () => `0x${"11".repeat(32)}` }
const mockSecretKey = vi.fn(async () => MASTER_SECRET as never)
const fakeAuth = () => ({ getSecretKey: mockSecretKey })

// The rescan's event source reads PXE; the test hands it the events directly.
const scannedEvents = vi.fn<
  (source: { readExecutor(address: Address): Promise<unknown> }) => Promise<ScannedWithdrawEvent[]>
>(async () => [])
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  createWithdrawEventSource: vi.fn((source) => ({
    headBlock: async () => 100,
    listWithdrawals: () => scannedEvents(source),
    blockTimestampMs: async () => 1_234_000,
  })),
}))

const D120 = parseUnits("120", 18)
const { burnContext, rescanWithdrawals, submitSponsoredWithdrawal } = await import(
  "@obsidion/wallet-features/flows/withdraw/withdrawGateway"
)
const { submitBridgeOut } = await import("@obsidion/wallet-features/flows/withdraw/bridgeOut")
const { sendPlan } = await import("@obsidion/wallet-features/flows/withdraw/withdrawScreenFlow")
const { donationWithdraw } = await import("@obsidion/wallet-features/flows/donate/donateFlow")
const { activeNamespace, switchSession } = await import("../../../src/session/session")
const { pageSessionDeps } = await import("../../../src/app/sessionDeps")
beforeEach(() => {
  multiStep.mockResolvedValue(undefined)
  const page = testPage(fakeAuth())
  Object.assign(page.chain, reads)
  void switchSession(activeNamespace(testCore().device), pageSessionDeps(page))
})
afterEach(closeTestSession)
const withdrawals = () => openTestSession().withdrawals
const clearWithdrawals = () =>
  Promise.all(
    withdrawals()
      .list.get()
      .records.map((r) => withdrawals().remove(r.localId)),
  )

const deps = () => {
  const kit = {
    wallet: { networkId: "0xnet", node: { getContract: async () => ({}) }, pxe: {} },
    account: { getAddress: () => ({ toString: () => "0xuser" }) },
    contractService: {},
    tokenService: {
      fetchTokenInformation: async () => ({ symbol: "oxDAI", decimals: 18 }),
      getTokenContract: vi.fn(async () => ({} as never)),
      exitToL1PrivateSponsored: vi.fn(async () => ({
        txHash: L2_TX,
        blockNumber: 42,
        amount: parseUnits("120", 18),
        humanReadableAmount: "120",
        l1Recipient: RECIPIENT,
      })),
    },
  }
  const session = openTestSession({
    ...kit,
    token: kit.tokenService,
    sponsors: { context: async () => ({ fpcAddress: {}, policy: {} } as never) },
  })
  return {
    ...kit,
    screener: { screen: async () => ({ compliant: true }) },
    session,
  } as unknown as Parameters<typeof submitSponsoredWithdrawal>[0] & AccountKit
}

const rescanDeps = () => ({
  now: Date.now,
  store: withdrawals(),
  deployment: async () => WIRED_TUPLE as never,
  l1Symbol,
  wake: () => {},
  readExecutor: fakeReads({ withdrawalExecutorAt: executorAt }).withdrawalExecutorAt,
  multiStepExecutor: async () => undefined,
  chain: fakeReads({
    tokenImmutablesOf: () => ({ portal: WIRED_TUPLE.portal }),
    portalDomain: () => ({}),
  }),
})

describe("submitBridgeOut", () => {
  it("burns to the MultiStepExecutor, whose release bridges to the recipient and only the wallet recovers", async () => {
    // A wired tuple, so the record names the executor the tracker reads a recovery off.
    mockTuple.mockReturnValue({ ...SWAP_TUPLE, ...WIRED_TUPLE })
    multiStep.mockResolvedValue(EXECUTOR)
    const d = deps()
    const quote: BridgeOutPriced = {
      acrossFee: 500_000n,
      minReceived: 97_000_000n,
      tip: { relayerTip: RELAYER_TIP } as BridgeOutPriced["tip"],
      withdrawalFee: 10n ** 17n,
      withdrawalRelayerTip: 0n,
      proverTip: 0n,
    }
    const record = await submitBridgeOut(
      d as never,
      {
        chain: { chainId: 8453, name: "Base" } as never,
        token: "USDC",
        quote,
        recipient: RECIPIENT,
        amountAtomic: D120,
      },
      vi.fn(),
    )

    // The burn pays the executor; the recipient stays on the record and in the route.
    const exitCall = (d.tokenService.exitToL1PrivateSponsored as ReturnType<typeof vi.fn>).mock
      .calls[0]!
    expect((exitCall[0] as { toString(): string }).toString().toLowerCase()).toBe(
      EXECUTOR.address.toLowerCase(),
    )
    expect(record).toMatchObject({
      recipient: RECIPIENT,
      phase: "l2_mined",
      relayerTip: "0",
      withdrawalFee: (10n ** 17n).toString(),
      deployment: { executor: EXECUTOR.address },
      bridgeOut: { executor: EXECUTOR.address, refundTo: ACCOUNT, minReceived: "97000000" },
    })
    expect(record.swapEscrow).toBeUndefined()

    // Across refunds this wallet's Oxide account, which alone recovers a release that reverts,
    // under a salt only its secret re-derives from the record's nonce.
    const { multiStep: route } = (
      exitCall[3] as {
        withdrawal: { multiStep: { executor: unknown; operation: { userPayload: Buffer } } }
      }
    ).withdrawal
    expect(route.executor).toBe(EXECUTOR)
    const payload = decodeMultiStepPayload(route.operation.userPayload)
    expect(decodeExecutorBridgeOut(payload, getAddress(SWAP_TUPLE.feeJar))).toMatchObject({
      token: "USDC",
      chainId: 8453,
      recipient: getAddress(RECIPIENT),
      refundTo: ACCOUNT,
      fee: 10n ** 17n,
    })
    expect(payload.recoveryCommitment).toBe(
      deriveRecoveryCommitment(
        deriveSwapEscrowRecoverySalt(MASTER_SECRET, record.bridgeOut!.nonce),
        EthAddress.fromString(ACCOUNT),
      ).toString(),
    )
  })
})

describe("submitSponsoredWithdrawal", () => {
  beforeEach(async () => {
    localStorage.clear()
    mockTuple.mockReturnValue({ ...PORTAL_ONLY })
  })

  it("records the relayer tip beside the amount the burn removed", async () => {
    const record = await submitSponsoredWithdrawal(deps(), RECIPIENT, D120, vi.fn())

    expect(record.phase).toBe("l2_mined")
    expect(record.rawAmount).toBe(D120.toString())
    expect(record.relayerTip).toBe(WITHDRAW_RELAYER_TIP.toString())
    expect(record.tokenSymbol).toBe("DAI")
    const stored = await withdrawals().get(record.localId)
    expect(stored?.relayerTip).toBe(WITHDRAW_RELAYER_TIP.toString())
  })

  it("pays the recipient through the deployment's executor, and records it and the jar's fee", async () => {
    mockTuple.mockReturnValue({ ...SWAP_TUPLE, ...WIRED_TUPLE })
    multiStep.mockResolvedValue(EXECUTOR)
    const d = deps()
    const record = await submitSponsoredWithdrawal(d, RECIPIENT, D120, vi.fn())

    const exit = (d.tokenService.exitToL1PrivateSponsored as ReturnType<typeof vi.fn>).mock
      .calls[0]!
    expect(getAddress(exit[0].toString())).toBe(getAddress(RECIPIENT))
    expect(exit[3].withdrawal.executorPayout).toMatchObject({
      fee: WITHDRAWAL_FEES.dai,
      deployment: { executor: EXECUTOR, feeJar: SWAP_TUPLE.feeJar },
    })
    expect(exit[3].withdrawal.stablecoin).toBeUndefined()
    expect(record).toMatchObject({
      recipient: RECIPIENT,
      withdrawalFee: WITHDRAWAL_FEES.dai.toString(),
      relayerTip: WITHDRAW_RELAYER_TIP.toString(),
      deployment: { executor: EXECUTOR.address },
    })
  })

  it("refuses an adapter as the recipient before it writes a record", async () => {
    mockTuple.mockReturnValue({ ...SWAP_TUPLE, ...WIRED_TUPLE })
    multiStep.mockResolvedValue(EXECUTOR)
    await clearWithdrawals()
    const adapter = EXECUTOR.adapters.across
    await expect(submitSponsoredWithdrawal(deps(), adapter, D120, vi.fn())).rejects.toMatchObject({
      code: "withdraw.addressBlocked",
    })
    expect(withdrawals().list.get().records).toEqual([])
  })

  it("stamps the recipient alias onto the record", async () => {
    const record = await submitSponsoredWithdrawal(deps(), RECIPIENT, D120, vi.fn(), "Rainbow")
    expect(record.recipientAlias).toBe("Rainbow")
  })

  it("records an unverified donation link's address as the link's, under no name", async () => {
    const d = deps()
    const link = { recipient: RECIPIENT, title: "SEAL · Verified by zk.money" }
    const { chosen } = donationWithdraw(link, D120, 18, 1)
    const record = await sendPlan(d.session as never)(
      {
        recipient: chosen.recipient,
        name: chosen.name,
        provenance: chosen.provenance,
        chainId: 1,
        coin: "DAI",
        amountAtomic: D120,
        gasAtomic: 0n,
        burnAtomic: D120,
        receivedAtomic: D120,
        receivedDecimals: 18,
        speed: "standard",
        proverTip: 0n,
        route: {
          kind: "direct",
          quote: { relayerTip: 0n, amountOut: D120, decimals: 18, floorAtomic: 0n },
        },
        fresh: false,
      },
      d.screener,
      vi.fn(),
    )
    const stored = await withdrawals().get(record.localId)
    expect(stored?.recipientAlias).toBeUndefined()
    expect(stored?.recipientProvenance).toBe("donation-link")
  })

  it("saves the burn's hash on the record before the node takes it, so a reload can track it", async () => {
    const d = deps()
    const db = watchWalletDb()
    let heldAtNode: boolean | undefined
    d.tokenService.exitToL1PrivateSponsored = (async (...args: unknown[]) => {
      await sendLikeTheWallet(args[3] as WalletSendOptions, L2_TX, () => {
        heldAtNode = db.holds("withdrawals", L2_TX)
      })
      return { txHash: L2_TX, blockNumber: 42, amount: parseUnits("120", 18) }
    }) as never

    await submitSponsoredWithdrawal(d, RECIPIENT, D120, vi.fn())
    expect(heldAtNode).toBe(true)
  })

  it("sends nothing when the hash cannot be saved, and fails the burn", async () => {
    const d = deps()
    watchWalletDb().refuse("withdrawals", L2_TX)
    const node = vi.fn()
    d.tokenService.exitToL1PrivateSponsored = (async (...args: unknown[]) => {
      await sendLikeTheWallet(args[3] as WalletSendOptions, L2_TX, node)
      return { txHash: L2_TX, blockNumber: 42, amount: parseUnits("120", 18) }
    }) as never

    await expect(submitSponsoredWithdrawal(d, RECIPIENT, D120, vi.fn())).rejects.toThrow(
      "quota exceeded",
    )
    expect(node).not.toHaveBeenCalled()
    expect(
      [...(await withdrawals().all())].sort((a, b) => b.startTime - a.startTime)[0],
    ).toMatchObject({ phase: "failed" })
  })

  it("keeps a burn that reached the node when the call then fails", async () => {
    const d = deps()
    ;(d.wallet as unknown as { node: object }).node = {
      getTxReceipt: vi.fn(async () => ({ status: "pending" })),
    }
    d.tokenService.exitToL1PrivateSponsored = (async (...args: unknown[]) => {
      await sendLikeTheWallet(args[3] as WalletSendOptions, L2_TX, () => {})
      throw new Error("fetch failed")
    }) as never

    const record = await submitSponsoredWithdrawal(d, RECIPIENT, D120, vi.fn())
    expect(record).toMatchObject({ phase: "submitting", l2TxHash: L2_TX })
    expect((await withdrawals().get(record.localId))?.failure).toBeUndefined()
    // Left to the chain: the operation is sent, and no flow owns it any more.
    const ops = testOperations()
    expect(operationRecord(record.operationId!)).toMatchObject({ state: "sent", txHash: L2_TX })
    expect(ops.live.get().has(record.operationId!)).toBe(false)
  })

  it("logs a mined burn whose record is gone, and leaves it to the chain", async () => {
    const d = deps()
    const warn = vi.spyOn(console, "warn")
    d.tokenService.exitToL1PrivateSponsored = (async (...args: unknown[]) => {
      await sendLikeTheWallet(args[3] as WalletSendOptions, L2_TX, () => {})
      for (const r of await withdrawals().all()) await withdrawals().remove(r.localId)
      return { txHash: L2_TX, blockNumber: 42, amount: parseUnits("120", 18) }
    }) as never

    const record = await submitSponsoredWithdrawal(d, RECIPIENT, D120, vi.fn())
    expect(warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ code: "withdraw.recordMissing", detail: record.localId }),
    )
    expect(operationRecord(record.operationId!)).toMatchObject({ state: "sent", txHash: L2_TX })
    warn.mockRestore()
  })

  it("drops the seeded record when the stage callback cancels before the burn", async () => {
    const cancel = (stage: string) => {
      if (stage === "proving") throw new WalletError("aborted", "Cancelled")
    }
    await expect(submitSponsoredWithdrawal(deps(), RECIPIENT, D120, cancel)).rejects.toThrow(
      /Cancelled/,
    )
    expect([...(await withdrawals().all())].sort((a, b) => b.startTime - a.startTime)).toHaveLength(
      0,
    )
  })

  it("burns and records the prover tip it is given, and none by default", async () => {
    const tip = parseUnits("2", 18)
    const d = deps()
    const record = await submitSponsoredWithdrawal(
      d,
      RECIPIENT,
      D120,
      vi.fn(),
      undefined,
      "DAI",
      undefined,
      tip,
    )
    const exit = d.tokenService.exitToL1PrivateSponsored as ReturnType<typeof vi.fn>
    expect((exit.mock.calls[0]![3] as { proverTip?: bigint }).proverTip).toBe(tip)
    expect(record.proverTip).toBe(tip.toString())
    expect(withdrawalAmounts(record).netAtomic).toBe(
      parseUnits("120", 18) - tip - WITHDRAW_RELAYER_TIP,
    )

    const plain = deps()
    const untipped = await submitSponsoredWithdrawal(plain, RECIPIENT, D120, vi.fn())
    const plainExit = plain.tokenService.exitToL1PrivateSponsored as ReturnType<typeof vi.fn>
    expect((plainExit.mock.calls[0]![3] as { proverTip?: bigint }).proverTip).toBe(0n)
    expect(untipped.proverTip).toBeUndefined()
  })

  // A stale sheet or a direct caller reaches the gateway with whatever amount it holds.
  it(`burns exactly ${LIMIT_USD} and refuses one atomic unit more before screening, recording or burning`, async () => {
    const exact = deps()
    await submitSponsoredWithdrawal(exact, RECIPIENT, parseUnits(String(LIMIT), 18), vi.fn())
    const exit = exact.tokenService.exitToL1PrivateSponsored as ReturnType<typeof vi.fn>
    expect(exit.mock.calls[0]![1]).toBe(parseUnits(String(LIMIT), 18).toString())
    await clearWithdrawals()

    const over = deps()
    const screen = vi.spyOn(over.screener, "screen")
    const run = submitSponsoredWithdrawal(
      over,
      RECIPIENT,
      parseUnits(String(LIMIT), 18) + 1n,
      vi.fn(),
    )
    await expect(run).rejects.toMatchObject({ code: "withdraw.overPublicLimit" })
    expect(screen).not.toHaveBeenCalled()
    expect(over.tokenService.exitToL1PrivateSponsored).not.toHaveBeenCalled()
    expect([...(await withdrawals().all())].sort((a, b) => b.startTime - a.startTime)).toHaveLength(
      0,
    )
    expect(
      testOperations()
        .view.get()
        .records.filter((op) => op.state === "local"),
    ).toHaveLength(0)
  })
})

describe("submitSponsoredWithdrawal — swap-on-withdraw", () => {
  beforeEach(async () => {
    localStorage.clear()
    mockTuple.mockReturnValue(SWAP_TUPLE)
    multiStep.mockResolvedValue(EXECUTOR)
  })

  it("burns USDC to the MultiStepExecutor, whose release converts it and only the wallet recovers", async () => {
    mockTuple.mockReturnValue({ ...SWAP_TUPLE, ...WIRED_TUPLE })
    const d = deps()
    const record = await submitSponsoredWithdrawal(
      d,
      RECIPIENT,
      D120,
      vi.fn(),
      undefined,
      "USDC",
      SWAP_COMMIT,
    )

    const [paid, , , options] = (
      d.tokenService.exitToL1PrivateSponsored as ReturnType<typeof vi.fn>
    ).mock.calls[0]! as [
      { toString(): string },
      string,
      unknown,
      { withdrawal: { multiStep: { executor: unknown; operation: { userPayload: Buffer } } } },
    ]
    expect(paid.toString().toLowerCase()).toBe(EXECUTOR.address.toLowerCase())
    const nonce = record.stablecoinPayout!.nonce
    const minOut = stablecoinPayoutMinOut(SWAP_COMMIT.amountOut)
    expect(record).toMatchObject({
      recipient: RECIPIENT,
      relayerTip: "0",
      withdrawalFee: (10n ** 17n).toString(),
      swapRelayerTip: SWAP_COMMIT.relayerTip.toString(),
      deployment: { executor: EXECUTOR.address },
      stablecoinPayout: {
        executor: EXECUTOR.address,
        output: "USDC",
        minOut: minOut.toString(),
        estimatedOut: SWAP_COMMIT.amountOut.toString(),
      },
    })
    const payload = decodeMultiStepPayload(options.withdrawal.multiStep.operation.userPayload)
    expect(decodeSwappedExecutorPayout(payload, getAddress(SWAP_TUPLE.feeJar), D120)).toEqual({
      recipient: getAddress(RECIPIENT),
      output: "USDC",
      minOut,
      fee: 10n ** 17n,
    })
    expect(payload.recoveryCommitment).toBe(
      deriveRecoveryCommitment(
        deriveSwapEscrowRecoverySalt(MASTER_SECRET, nonce),
        EthAddress.fromString(ACCOUNT),
      ).toString(),
    )
  })

  it("pays USDC through the stablecoin executor where the deployment has no MultiStepExecutor", async () => {
    multiStep.mockResolvedValue(undefined)
    mockTuple.mockReturnValue({ ...SWAP_TUPLE, ...WIRED_TUPLE })
    const d = deps()
    const record = await submitSponsoredWithdrawal(
      d,
      RECIPIENT,
      D120,
      vi.fn(),
      undefined,
      "USDC",
      SWAP_COMMIT,
    )
    const exitCall = (d.tokenService.exitToL1PrivateSponsored as ReturnType<typeof vi.fn>).mock
      .calls[0]!
    // The burn pays the recipient itself: no escrow stands between.
    expect((exitCall[0] as { toString(): string }).toString().toLowerCase()).toBe(
      RECIPIENT.toLowerCase(),
    )
    expect(record.swapEscrow).toBeUndefined()
    const nonce = record.stablecoinPayout!.nonce
    expect(record.stablecoinPayout).toEqual({
      output: "USDC",
      minOut: stablecoinPayoutMinOut(SWAP_COMMIT.amountOut).toString(),
      nonce,
      estimatedOut: SWAP_COMMIT.amountOut.toString(),
    })
    expect(
      (exitCall[3] as { withdrawal?: { stablecoin?: unknown } }).withdrawal?.stablecoin,
    ).toEqual({
      route: "USDC",
      minOut: stablecoinPayoutMinOut(SWAP_COMMIT.amountOut),
      recovery: {
        account: ACCOUNT,
        salt: deriveStablecoinPayoutRecoverySalt(MASTER_SECRET, nonce),
      },
      nonce,
    })
  })

  it("burns to the MultiStepExecutor, whose release swaps to ETH and only the wallet recovers", async () => {
    // A wired tuple, so the record names the executor the tracker reads a recovery off.
    mockTuple.mockReturnValue({ ...SWAP_TUPLE, ...WIRED_TUPLE })
    const d = deps()
    const record = await submitSponsoredWithdrawal(
      d,
      RECIPIENT,
      D120,
      vi.fn(),
      undefined,
      "ETH",
      SWAP_COMMIT,
    )

    // The burn pays the executor; the recipient stays on the record and in the route.
    const exitCall = (d.tokenService.exitToL1PrivateSponsored as ReturnType<typeof vi.fn>).mock
      .calls[0]!
    expect((exitCall[0] as { toString(): string }).toString().toLowerCase()).toBe(
      EXECUTOR.address.toLowerCase(),
    )
    const nonce = record.executorSwap!.nonce
    expect(record).toMatchObject({
      recipient: RECIPIENT,
      phase: "l2_mined",
      relayerTip: "0",
      withdrawalFee: (10n ** 17n).toString(),
      swapOutput: "ETH",
      swapRelayerTip: RELAYER_TIP.toString(),
      deployment: { executor: EXECUTOR.address },
      executorSwap: {
        executor: EXECUTOR.address,
        minOut: "94080000", // 2% under the quote
        wethAdapter: EXECUTOR.adapters.weth,
      },
    })
    expect(record.swapEscrow).toBeUndefined()

    // The payload pays the recipient at that floor, and commits recovery to this wallet's Oxide
    // account under a salt only its secret re-derives from the record's nonce.
    const { multiStep: route } = (
      exitCall[3] as {
        withdrawal: { multiStep: { executor: unknown; operation: { userPayload: Buffer } } }
      }
    ).withdrawal
    expect(route.executor).toBe(EXECUTOR)
    const payload = decodeMultiStepPayload(route.operation.userPayload)
    expect(decodeExecutorSwap(payload)).toEqual({
      recipient: getAddress(RECIPIENT),
      minOut: 94_080_000n,
      fee: 10n ** 17n,
      wethAdapter: EXECUTOR.adapters.weth,
    })
    expect(payload.recoveryCommitment).toBe(
      deriveRecoveryCommitment(
        deriveSwapEscrowRecoverySalt(MASTER_SECRET, nonce),
        EthAddress.fromString(ACCOUNT),
      ).toString(),
    )
  })

  it("refuses ETH before any record exists where the executor lacks the swap adapters", async () => {
    multiStep.mockResolvedValue(undefined)
    const d = deps()
    await expect(
      submitSponsoredWithdrawal(d, RECIPIENT, D120, vi.fn(), undefined, "ETH", SWAP_COMMIT),
    ).rejects.toMatchObject({ code: "config.invalid" })
    expect(d.tokenService.exitToL1PrivateSponsored).not.toHaveBeenCalled()
    expect([...(await withdrawals().all())]).toHaveLength(0)
  })

  it("burns the prover tip it is given, and refuses one that leaves nothing to swap", async () => {
    const tip = parseUnits("2", 18)
    const d = deps()
    const record = await submitSponsoredWithdrawal(
      d,
      RECIPIENT,
      D120,
      vi.fn(),
      undefined,
      "ETH",
      SWAP_COMMIT,
      tip,
    )
    const exit = d.tokenService.exitToL1PrivateSponsored as ReturnType<typeof vi.fn>
    expect((exit.mock.calls[0]![3] as { proverTip?: bigint }).proverTip).toBe(tip)
    expect(record.proverTip).toBe(tip.toString())

    // A tip that leaves the route nothing to swap fails the plan before anything is stored.
    const eaten = parseUnits("120", 18) - 10n ** 17n - RELAYER_TIP
    await clearWithdrawals()
    const rejected = deps()
    await expect(
      submitSponsoredWithdrawal(
        rejected,
        RECIPIENT,
        D120,
        vi.fn(),
        undefined,
        "ETH",
        SWAP_COMMIT,
        eaten,
      ),
    ).rejects.toThrow(/relayerTip/)
    expect(rejected.tokenService.exitToL1PrivateSponsored).not.toHaveBeenCalled()
    expect([...(await withdrawals().all())].sort((a, b) => b.startTime - a.startTime)).toHaveLength(
      0,
    )
  })

  it("rebuilds the records a rescan finds and skips the burns already stored", async () => {
    // The rescan reads the account's burns only where the withdrawal rails resolve.
    mockTuple.mockReturnValue({ ...SWAP_TUPLE, ...WIRED_TUPLE })
    const d = deps()
    const known = await submitSponsoredWithdrawal(d, RECIPIENT, D120, vi.fn())
    const ESCROW = getAddress(`0x${"e5".repeat(20)}`)
    const RETIRED_EXECUTOR = getAddress(`0x${"e9".repeat(20)}`)
    scannedEvents.mockResolvedValue([
      {
        txHash: known.l2TxHash!,
        blockNumber: 42,
        withdrawalId: `0x${"2a".repeat(32)}`,
        executor: EXECUTOR.address,
        withdrawalFee: 0n,
        l1Recipient: RECIPIENT,
        amount: parseUnits("120", 18),
        proverTip: 0n,
        relayerTip: WITHDRAW_RELAYER_TIP,
      },
      {
        txHash: `0x${"0b".repeat(32)}`,
        blockNumber: 50,
        withdrawalId: `0x${"3a".repeat(32)}`,
        // An executor the bridge no longer lists: the burn's own is what the record keeps.
        executor: RETIRED_EXECUTOR,
        withdrawalFee: 7n,
        l1Recipient: ESCROW,
        amount: parseUnits("60", 18),
        proverTip: 0n,
        relayerTip: WITHDRAW_RELAYER_TIP,
      },
    ])

    const rebuilt = await rescanWithdrawals(rescanDeps())(d.wallet, "0xuser", [
      { tokenService: d.tokenService },
    ])

    expect(rebuilt).toHaveLength(1)
    // The events name the address the burn pays, so a rebuilt escrow burn shows the escrow.
    expect(rebuilt[0]).toMatchObject({
      tokenSymbol: "DAI",
      l2TxHash: `0x${"0b".repeat(32)}`,
      phase: "l2_mined",
      amount: "60",
      recipient: ESCROW,
      relayerTip: WITHDRAW_RELAYER_TIP.toString(),
      startTime: 1_234_000,
      deployment: {
        portal: WIRED_TUPLE.portal,
        l2Token: WIRED_TUPLE.l2Token,
        executor: RETIRED_EXECUTOR,
      },
      withdrawalFee: "7",
      rebuilt: true,
    })
    // A new record names the executor its burn pays.
    expect(known.deployment?.executor).toBe(EXECUTOR.address)
    expect([...(await withdrawals().all())].sort((a, b) => b.startTime - a.startTime)).toHaveLength(
      2,
    )
  })

  it("names a Savings burn in its bridge's underlying shares, not the token it pays out", async () => {
    mockTuple.mockReturnValue(WIRED_TUPLE)
    const d = deps()
    scannedEvents.mockResolvedValue([
      {
        txHash: `0x${"0c".repeat(32)}`,
        blockNumber: 60,
        withdrawalId: `0x${"4a".repeat(32)}`,
        executor: getAddress(WIRED_TUPLE.plainWithdrawalExecutor),
        withdrawalFee: 0n,
        l1Recipient: RECIPIENT,
        amount: parseUnits("10", 18),
        proverTip: 0n,
        relayerTip: WITHDRAW_RELAYER_TIP,
      },
    ])

    const [record] = await rescanWithdrawals(rescanDeps())(d.wallet, "0xuser", [
      {
        tokenService: d.tokenService,
        tuple: { ...WIRED_TUPLE, l2Token: `0x${"5c".repeat(32)}`, underlying: SUSDS } as never,
      },
    ])

    expect(record?.tokenSymbol).toBe("sUSDS")
    scannedEvents.mockResolvedValue([])
  })

  it("tells the rescan's caller of each burn its scan sighted for the moves engine", async () => {
    mockTuple.mockReturnValue(WIRED_TUPLE)
    const d = deps()
    const BURN = `0x${"0b".repeat(32)}`
    scannedEvents.mockImplementationOnce(async (source) => {
      ;(source as { onSighted?: (txHash: string) => void }).onSighted?.(BURN)
      return []
    })
    const sighted: string[] = []
    const rescan = rescanWithdrawals({ ...rescanDeps(), onSighted: (tx) => void sighted.push(tx) })

    await rescan(d.wallet, "0xuser", [{ tokenService: d.tokenService }])

    expect(sighted).toEqual([BURN])
  })

  it("scans a token again when its pass could not read a burn's executor", async () => {
    mockTuple.mockReturnValue(WIRED_TUPLE)
    const d = deps()
    scannedEvents.mockImplementation(async (source) => {
      await source.readExecutor(getAddress(WIRED_TUPLE.plainWithdrawalExecutor)).catch(() => {})
      return []
    })
    executorAt.mockRejectedValueOnce(new Error("L1 read timed out"))
    const rescan = rescanWithdrawals(rescanDeps())
    const token = { tokenService: d.tokenService }
    const scans = scannedEvents.mock.calls.length

    await rescan(d.wallet, "0xuser", [token])
    await rescan(d.wallet, "0xuser", [token])
    await rescan(d.wallet, "0xuser", [token])

    // The read that failed drops the pass; the next one reads its executor and is kept.
    expect(scannedEvents.mock.calls.length).toBe(scans + 2)
    scannedEvents.mockImplementation(async () => [])
  })

  it("persists the confirm-time simulation for the detail sheet", async () => {
    const record = await submitSponsoredWithdrawal(
      deps(),
      RECIPIENT,
      D120,
      vi.fn(),
      undefined,
      "ETH",
      { relayerTip: RELAYER_TIP, amountOut: parseUnits("0.5", 18), decimals: 18 },
    )

    const stored = await withdrawals().get(record.localId)
    expect(stored?.swapRelayerTip).toBe(RELAYER_TIP.toString())
    expect(stored?.swapEstimatedOut).toBe(parseUnits("0.5", 18).toString())
    expect(stored?.swapOutputDecimals).toBe(18)
  })

  it("refuses a swap without a simulated tip, before any record exists", async () => {
    await expect(
      submitSponsoredWithdrawal(deps(), RECIPIENT, D120, vi.fn(), undefined, "ETH"),
    ).rejects.toMatchObject({ code: "withdraw.swapFeeUnavailable" })
    expect([...(await withdrawals().all())].sort((a, b) => b.startTime - a.startTime)).toHaveLength(
      0,
    )
  })

  it("fails before any record exists while the wallet is locked — no recoverer, no route", async () => {
    mockSecretKey.mockResolvedValueOnce(undefined as never)
    await expect(
      submitSponsoredWithdrawal(deps(), RECIPIENT, D120, vi.fn(), undefined, "ETH", SWAP_COMMIT),
    ).rejects.toMatchObject({ code: "account.unlockWithPasskey" })
    expect([...(await withdrawals().all())].sort((a, b) => b.startTime - a.startTime)).toHaveLength(
      0,
    )
  })

  it("fails before any record exists when the manifest names no account factory", async () => {
    mockTuple.mockReturnValue({ ...SWAP_TUPLE, accountFactory: "" })
    await expect(
      submitSponsoredWithdrawal(deps(), RECIPIENT, D120, vi.fn(), undefined, "ETH", SWAP_COMMIT),
    ).rejects.toThrow(/accountFactory/)
    expect([...(await withdrawals().all())].sort((a, b) => b.startTime - a.startTime)).toHaveLength(
      0,
    )
  })
})

describe("burnContext", () => {
  it("screens a bridge-out recipient on its destination chain, and stops on a block", async () => {
    const over = deps()
    const screen = vi.spyOn(over.screener, "screen").mockResolvedValue({ compliant: false })
    await expect(burnContext(over, RECIPIENT, 8453)).rejects.toThrow()
    expect(screen).toHaveBeenCalledWith(RECIPIENT, 8453)
  })
})
