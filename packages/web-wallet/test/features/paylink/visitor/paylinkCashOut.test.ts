/**
 * The bearer cash-out's bookkeeping. The burn itself is the sdk's and is covered on a sandbox; what
 * is web-specific is what the browser persists about it — a withdrawal record nobody signed in
 * owns, in the same store as the wallet's own, so the tracker finalizes it like any other.
 */
import { beforeEach, describe, expect, it, vi, type MockInstance } from "vitest"
import type { Analytics } from "../../../../src/lib/analytics"
import { assignReads, fakeExecutors } from "../../../support/fakeReads"
import { testPage, testCore, closeTestSession } from "../../../support/page"
import { formatUnits, getAddress, parseUnits, type Address, type Hex } from "viem"
import { WITHDRAWAL_FEES, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { TxStatus } from "@aztec-labs/stdlib/tx"
import { deriveRecoveryCommitment } from "@obsidion/l1-contracts/sipa_recovery_commitment.js"
import { derivePaylinkRecoveryKey } from "@obsidion/sdk"
import { LIMIT, LIMIT_USD } from "../../../support/publicLimit"
import { TX_AMOUNT_CAP } from "../../../../../sdk/test/utils/constants"
import {
  sendLikeTheWallet,
  watchWalletDb,
  type WalletSendOptions,
} from "../../../support/submitBoundary"
import { operationRecord, testOperations } from "../../../support/operations"
import {
  createOwedClaims,
  deriveSwapEscrowRecoverySalt,
  fixed,
  memoryBackend,
  openDatabase,
  paylinkPh,
  type OwedClaims,
} from "@obsidion/front-core"

const L2_TX = `0x${"0a".repeat(32)}` as Hex
const RECIPIENT = `0x${"dd".repeat(20)}` as Address
/** The escrow's whole balance; the burn takes all of it and the portal's fee comes out of it. */
const ESCROW = parseUnits("25", 18)
/** The source executor's withdrawal fee. */
const FEE = parseUnits("0.1", 18)
const PORTAL = `0x${"70".repeat(20)}`
const EXECUTORS = fakeExecutors(PORTAL, FEE)
const SOURCE = { portal: PORTAL, l2Token: `0x${"11".repeat(32)}`, ...EXECUTORS.tuple }
const oxideTuple = vi.fn(async (): Promise<object> => SOURCE)
/** The deployment's MultiStepExecutor; none unless a test sets one. */
const multiStep = vi.fn(async (): Promise<object | undefined> => undefined)
/** The L1 client every burn's sdk options carry. */
const L1 = { l1: true }

vi.mock("../../../../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../src/config/env")>()),
  l1Transport: () => ({}),
}))
// The portal alone resolves no withdrawal wiring, so the record carries no deployment and the chain
// watcher is skipped — the assertions here are about what the burn writes, not about finalization.
vi.mock("../../../../src/config/oxideTuple", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../src/config/oxideTuple")>()),
  l1PublicClient: () => L1,
}))
const claimSponsorRail = vi.fn(async () => ({ sponsor: { railId: 2 }, rail: { railId: 2 } }))

vi.mock("../../../../../wallet-features/src/flows/migration/historicTokenContext", () => ({
  findHistoricTuple: vi.fn(async () => null),
  historicTeeSigner: vi.fn(async () => ({ _id: "enclave" })),
}))

const fakeAuth = () => ({})

const NONCE = `0x${"07".repeat(32)}` as Hex
const { planPayoutLeg, linkSecret } = vi.hoisted(() => ({
  planPayoutLeg: vi.fn(async (_reads: unknown, _recoverer: unknown, receiveAsset: string) =>
    receiveAsset === "DAI"
      ? undefined
      : {
          payout: {
            route: receiveAsset,
            minOut: 24_000_000n,
            nonce: `0x${"07".repeat(32)}`,
            recovery: { account: `0x${"dd".repeat(20)}`, salt: { toString: () => "0x5a" } },
          },
          estimatedOut: 24_500_000n,
        },
  ),
  linkSecret: {
    toString: () => `0x${"03".repeat(32)}`,
    toBuffer: () => new Uint8Array(32).fill(3),
  },
}))
/** The address of the link's recovery key; the sdk's own test pins the derivation. */
const LINK_KEY = derivePaylinkRecoveryKey(linkSecret as never).address

vi.mock(
  "../../../../../wallet-features/src/flows/withdraw/withdrawGateway",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@obsidion/wallet-features/flows/withdraw/withdrawGateway")
    >()),
    planPayoutLeg,
  }),
)

const { exitPaylinkWithVoucher, paylinkVoucherUses, readPaylinkEscrowNote } = vi.hoisted(() => ({
  exitPaylinkWithVoucher: vi.fn(async (_args: Record<string, unknown>) => ({
    txHash: L2_TX,
    blockNumber: 42,
    amount: ESCROW,
    l1Recipient: RECIPIENT,
  })),
  paylinkVoucherUses: vi.fn(async () => 1),
  // The escrow note the burn spends; the link itself carries no amount.
  readPaylinkEscrowNote: vi.fn(async () => ({
    amount: ESCROW,
    tokenAddress: { toString: () => SOURCE.l2Token },
  })),
}))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  decodePaylinkInline: (fragment: string) => ({
    secret:
      fragment === "fragment"
        ? linkSecret
        : { toString: () => fragment, toBuffer: () => new Uint8Array(32).fill(4) },
    paylinkType: "paylink_direct",
    classId: { toString: () => "0xclass" },
    chainId: 31337,
    rollupVersion: 1,
  }),
  exitPaylinkWithVoucher,
  paylinkVoucherUses,
  readPaylinkEscrowNote,
}))

const { cashOutLink, cashOutSummary } = await import(
  "@obsidion/wallet-features/flows/paylink/paylinkExit"
)
const { reportPaylinkClaims } = await import("@obsidion/front-core")
const { activeNamespace, switchSession } = await import("../../../../src/session/session")
const { openTestSession } = await import("../../../support/session")
const { pageSessionDeps } = await import("../../../../src/app/sessionDeps")
const PH = await paylinkPh({ rollupAddress: `0x${"ab".repeat(20)}`, secret: linkSecret })
const { testAnalytics } = await import("../../../support/analytics")
/** The flow's own owed claims, apart from the session's: the claim lands in what the deps carry. */
let claims: OwedClaims
const consent = { granted: true }
let firePaylinkEvent: MockInstance<Analytics["firePaylinkEvent"]>
beforeEach(() => {
  oxideTuple.mockResolvedValue(SOURCE)
  vi.spyOn(testAnalytics(), "enabled").mockImplementation(() => consent.granted)
  firePaylinkEvent = vi.spyOn(testAnalytics(), "firePaylinkEvent").mockImplementation(() => {})
  claims = createOwedClaims({ db: openDatabase(memoryBackend()) })
  const page = testPage(fakeAuth())
  assignReads(page.chain, {
    oxideTuple,
    txAmountCap: async () => TX_AMOUNT_CAP,
    tokenImmutablesOf: async () => ({ symbol: "DAI", decimals: 18 }),
    withdrawalExecutorAt: EXECUTORS.withdrawalExecutorAt,
    multiStepExecutor: multiStep,
  })
  Object.assign(page.sponsors, { rail: claimSponsorRail })
  switchSession(activeNamespace(testCore().device), pageSessionDeps(page))
})
afterEach(async () => {
  vi.mocked(testAnalytics().enabled).mockRestore()
  firePaylinkEvent.mockRestore()
  await closeTestSession()
})
const withdrawals = () => openTestSession().withdrawals
const clearWithdrawals = () =>
  Promise.all(
    withdrawals()
      .list.get()
      .records.map((r) => withdrawals().remove(r.localId)),
  )

const fakeWallet = () => ({
  networkId: "0xnet",
  node: { getTxReceipt: vi.fn(async () => ({ status: TxStatus.PENDING })) },
  pxe: {},
})
const deps = (compliant = true, wallet = fakeWallet()) =>
  ({
    rollupAddress: `0x${"ab".repeat(20)}`,
    session: Object.assign(Object.create(openTestSession()), {
      owedClaims: claims,
      wallet: fixed("wallet", wallet),
      contractService: fixed("contractService", {
        getContractAddress: async () => ({ toString: (): string => "0xtoken" }),
      }),
    }),
    screener: { screen: async () => ({ compliant, reason: { message: "Sanctioned address" } }) },
  } as unknown as Parameters<typeof cashOutLink>[0])

const claimedEvents = () =>
  firePaylinkEvent.mock.calls.filter(([e]) => (e as { stage: string }).stage === "claimed")

describe("cashOutLink", () => {
  beforeEach(async () => {
    localStorage.clear()
    vi.clearAllMocks()
  })

  it("pays a swapped cash-out through the stablecoin executor, recovered with the link's secret", async () => {
    const quote = { relayerTip: 0n, amountOut: 24_500_000n, decimals: 6 as const }
    const record = await cashOutLink(deps(), "fragment", RECIPIENT, undefined, "USDC", quote)
    // A visitor has no account: recovery commits to the link's recovery key, salted from the link secret.
    const [, recoverer] = vi.mocked(planPayoutLeg).mock.calls[0] as unknown as [
      unknown,
      () => Promise<unknown>,
    ]
    await expect(recoverer()).resolves.toMatchObject({ account: LINK_KEY, secret: linkSecret })
    const args = exitPaylinkWithVoucher.mock.calls[0]![0] as {
      l1Recipient: { toString(): string }
      withdrawal: { stablecoin?: unknown }
    }
    expect(args.l1Recipient.toString().toLowerCase()).toBe(RECIPIENT.toLowerCase())
    expect(args.withdrawal.stablecoin).toMatchObject({ route: "USDC", minOut: 24_000_000n })
    expect(record).toMatchObject({
      recipient: RECIPIENT,
      stablecoinPayout: { output: "USDC", minOut: "24000000", nonce: NONCE },
    })
  })

  it("pays a DAI cash-out through the deployment's MultiStepExecutor", async () => {
    const executor = { id: "fea-multistep-v6", address: `0x${"e0".repeat(20)}`, adapters: {} }
    multiStep.mockResolvedValueOnce(executor)
    const wired = {
      ...SOURCE,
      token: `0x${"da".repeat(20)}`,
      bridgeKey: "dai",
      feeJar: `0x${"6a".repeat(20)}`,
    }
    oxideTuple.mockResolvedValue(wired)
    const record = await cashOutLink(deps(), "fragment", RECIPIENT)

    const args = exitPaylinkWithVoucher.mock.calls[0]![0] as {
      l1Recipient: { toString(): string }
      withdrawal: object
    }
    expect(args.l1Recipient.toString().toLowerCase()).toBe(RECIPIENT.toLowerCase())
    expect(args.withdrawal).toMatchObject({
      executorPayout: { deployment: { executor }, fee: WITHDRAWAL_FEES.dai },
    })
    expect(record).toMatchObject({
      recipient: RECIPIENT,
      relayerTip: WITHDRAW_RELAYER_TIP.toString(),
      withdrawalFee: WITHDRAWAL_FEES.dai.toString(),
      deployment: { executor: getAddress(executor.address) },
    })
  })

  it("bridges a cash-out that Across refunds to an escrow the link's recovery key opens", async () => {
    const at = (byte: string) => getAddress(`0x${byte.repeat(20)}`)
    multiStep.mockResolvedValueOnce({
      id: "fea-multistep-v6",
      address: at("e0"),
      adapters: { makerPsm: at("a1"), curve: at("a2"), across: at("a3") },
      recoveryEscrowFactory: at("ef"),
    })
    oxideTuple.mockResolvedValue({
      ...SOURCE,
      token: "0x6B175474E89094C44Da98b954EedeAC495271d0F",
      bridgeKey: "dai",
      feeJar: at("6a"),
    })
    const bridge = {
      chain: { chainId: 8453, name: "Base" },
      token: "USDC",
      quote: {
        acrossFee: 500_000n,
        minReceived: 22_000_000n,
        tip: { relayerTip: 2n * 10n ** 18n },
        withdrawalFee: WITHDRAWAL_FEES.dai,
        withdrawalRelayerTip: 0n,
        proverTip: 0n,
      },
    } as unknown as Parameters<typeof cashOutLink>[6]
    const record = await cashOutLink(
      deps(),
      "fragment",
      RECIPIENT,
      undefined,
      "USDC",
      undefined,
      bridge,
    )
    const { executor, refundTo, refundEscrow, nonce } = record.bridgeOut!
    expect(executor).toBe(at("e0"))
    expect(refundTo).not.toBe(RECIPIENT)
    expect(refundEscrow).toEqual({
      factory: at("ef"),
      recoveryCommitment: deriveRecoveryCommitment(
        deriveSwapEscrowRecoverySalt(linkSecret as never, nonce),
        EthAddress.fromString(LINK_KEY),
      ).toString(),
    })
  })

  it("records the burn as a paylink cash-out, with what the recipient is left with", async () => {
    const record = await cashOutLink(deps(), "fragment", RECIPIENT)

    expect(record.phase).toBe("l2_mined")
    expect(record.recipient).toBe(RECIPIENT)
    // Labelled like the account holder's own paylink burn, so the feed, the detail sheet and the
    // notifications say "paylink" for both.
    expect(record.source).toBe("paylink")
    expect(record.recipientProvenance).toBe("saved-recipient")
    // The escrow the burn spent — how the link page finds this record again.
    expect(record.paylinkId).toMatch(/^0x[0-9a-f]{64}$/)
    expect(record.l2TxHash).toBe(L2_TX)
    // Gross is the escrow; the display amount is what lands once the executor's fee and the relayer
    // tip come out.
    expect(record.rawAmount).toBe(ESCROW.toString())
    expect(record.relayerTip).toBe(WITHDRAW_RELAYER_TIP.toString())
    expect(record.withdrawalFee).toBe(FEE.toString())
    expect(record.amount).toBe(formatUnits(ESCROW - FEE - WITHDRAW_RELAYER_TIP, 18))
  })

  it("takes an executor route's release tip out of what the recipient is left with", async () => {
    const releaseTip = 2n * 10n ** 18n
    oxideTuple.mockResolvedValue({ ...SOURCE, token: `0x${"da".repeat(20)}`, bridgeKey: "dai" })
    const executor = { id: "fea-multistep-v6", address: `0x${"e0".repeat(20)}`, adapters: {} }
    planPayoutLeg.mockResolvedValueOnce({
      multiStep: { executor },
      fee: FEE,
      releaseTip,
      record: { swapRelayerTip: releaseTip.toString() },
    } as never)
    const record = await cashOutLink(deps(), "fragment", RECIPIENT, undefined, "USDC")
    expect(record).toMatchObject({
      amount: formatUnits(ESCROW - FEE - releaseTip, 18),
      relayerTip: "0",
      withdrawalFee: FEE.toString(),
      swapRelayerTip: releaseTip.toString(),
      deployment: { executor: executor.address },
    })
  })

  it("names the cash-out by the paylink until it reads what the link holds", async () => {
    let named: string | undefined
    readPaylinkEscrowNote.mockImplementationOnce(async () => {
      named = testOperations()
        .view.get()
        .records.find((r) => r.flow === "paylink-claim-l1")?.summary
      return { amount: ESCROW, tokenAddress: { toString: () => SOURCE.l2Token } }
    })
    await cashOutLink(deps(), "fragment", RECIPIENT)
    expect(named).toBe(cashOutSummary())
  })

  it("burns through the voucher rail with the link's escrow as the only identity", async () => {
    await cashOutLink(deps(), "fragment", RECIPIENT)

    expect(claimSponsorRail).toHaveBeenCalledWith(expect.anything(), "voucher", { tuple: SOURCE })
    const args = exitPaylinkWithVoucher.mock.calls[0]![0] as unknown as Record<string, unknown>
    expect(args.sponsor).toEqual({ railId: 2 })
    expect(args.signer).toEqual({ _id: "enclave" })
    expect((args.l1Recipient as { toString(): string }).toString()).toBe(RECIPIENT)
  })

  it("refuses a blocked recipient before anything is burned or written", async () => {
    await expect(cashOutLink(deps(false), "fragment", RECIPIENT)).rejects.toThrow(
      /Sanctioned address/,
    )

    expect(exitPaylinkWithVoucher).not.toHaveBeenCalled()
    expect([...(await withdrawals().all())].sort((a, b) => b.startTime - a.startTime)).toHaveLength(
      0,
    )
  })

  // The burn spends the whole escrow, so a link over the limit has no smaller amount to send.
  it(`cashes out a link of exactly ${LIMIT_USD} and refuses one atomic unit more before burning or writing`, async () => {
    const LIMIT_ATOMIC = parseUnits(String(LIMIT), 18)
    const note = (amount: bigint) => ({ amount, tokenAddress: { toString: () => SOURCE.l2Token } })
    try {
      readPaylinkEscrowNote.mockResolvedValue(note(LIMIT_ATOMIC))
      await cashOutLink(deps(), "fragment-at-limit", RECIPIENT)
      expect(exitPaylinkWithVoucher).toHaveBeenCalledTimes(1)
      await vi.waitFor(() => expect(claimedEvents()).toHaveLength(1))
      await clearWithdrawals()

      readPaylinkEscrowNote.mockResolvedValue(note(LIMIT_ATOMIC + 1n))
      await expect(cashOutLink(deps(), "fragment-over-limit", RECIPIENT)).rejects.toMatchObject({
        code: "paylink.overPublicLimit",
      })
      expect(exitPaylinkWithVoucher).toHaveBeenCalledTimes(1)
      expect(
        [...(await withdrawals().all())].sort((a, b) => b.startTime - a.startTime),
      ).toHaveLength(0)
      expect(
        testOperations()
          .view.get()
          .records.filter((op) => op.state === "local"),
      ).toHaveLength(0)
      // Nothing was owed for the refused link.
      await reportPaylinkClaims(
        deps().session.page,
        [...(await withdrawals().all())].sort((a, b) => b.startTime - a.startTime),
        claims,
      )
      expect(claimedEvents()).toHaveLength(1)
    } finally {
      readPaylinkEscrowNote.mockResolvedValue(note(ESCROW))
    }
  })

  it("preserves a broadcast hash when waiting for its receipt fails", async () => {
    exitPaylinkWithVoucher.mockImplementationOnce(async (args) => {
      await sendLikeTheWallet(args as WalletSendOptions, L2_TX, () => {})
      throw new Error("Receipt timed out")
    })
    const record = await cashOutLink(deps(), "fragment", RECIPIENT)
    expect(record.phase).toBe("submitting")
    expect(record.l2TxHash).toBe(L2_TX)
    expect(record.failure).toBeUndefined()
    const op = operationRecord(record.operationId!)
    expect(op).toMatchObject({ state: "sent", txHash: L2_TX, flow: "paylink-claim-l1" })
    expect(testOperations().live.get().has(record.operationId!)).toBe(false)
  })

  it("saves the burn's hash before the node takes it, and sends nothing when it cannot", async () => {
    const db = watchWalletDb()
    let heldAtNode: boolean | undefined
    exitPaylinkWithVoucher.mockImplementationOnce(async (args) => {
      await sendLikeTheWallet(args as WalletSendOptions, L2_TX, () => {
        heldAtNode = db.holds("withdrawals", L2_TX)
      })
      return { txHash: L2_TX, blockNumber: 42, amount: ESCROW, l1Recipient: RECIPIENT }
    })
    await cashOutLink(deps(), "fragment-2", RECIPIENT)
    expect(heldAtNode).toBe(true)

    db.refuse("withdrawals", L2_TX)
    const node = vi.fn()
    exitPaylinkWithVoucher.mockImplementationOnce(async (args) => {
      await sendLikeTheWallet(args as WalletSendOptions, L2_TX, node)
      return { txHash: L2_TX, blockNumber: 42, amount: ESCROW, l1Recipient: RECIPIENT }
    })
    await expect(cashOutLink(deps(), "fragment", RECIPIENT)).rejects.toThrow("quota exceeded")
    expect(node).not.toHaveBeenCalled()
  })

  it("makes a rejected broadcast retryable instead of returning a pending withdrawal", async () => {
    exitPaylinkWithVoucher.mockImplementationOnce(async (args) => {
      await sendLikeTheWallet(args as WalletSendOptions, L2_TX, () => {})
      throw new Error("Node rejected withdrawal")
    })
    const wallet = fakeWallet()
    wallet.node.getTxReceipt.mockResolvedValue({ status: TxStatus.DROPPED })
    await expect(cashOutLink(deps(true, wallet), "fragment", RECIPIENT)).rejects.toThrow(
      /Node rejected/,
    )
    expect(
      [...(await withdrawals().all())].sort((a, b) => b.startTime - a.startTime)[0]?.phase,
    ).toBe("failed")
  })
})

describe("cashOutLink claim reporting", () => {
  beforeEach(async () => {
    localStorage.clear()
    vi.clearAllMocks()
    consent.granted = true
  })

  it("reports the spent escrow as one claimed link, with no address, amount or hash", async () => {
    await cashOutLink(deps(), "fragment", RECIPIENT)
    await vi.waitFor(() => expect(claimedEvents()).toHaveLength(1))
    expect(claimedEvents()[0]).toEqual([
      { stage: "claimed", flavor: "direct", amount_bucket: "<50", paylink_ph: PH },
    ])
    const wire = JSON.stringify(firePaylinkEvent.mock.calls).toLowerCase()
    expect(wire).not.toContain("dd".repeat(20))
    expect(wire).not.toContain("0a".repeat(32))
    expect(wire).not.toContain(ESCROW.toString())
    // The withdrawals view reporting again finds nothing owed.
    await reportPaylinkClaims(
      deps().session.page,
      [...(await withdrawals().all())].sort((a, b) => b.startTime - a.startTime),
      claims,
    )
    expect(claimedEvents()).toHaveLength(1)
  })

  it("reports nothing from a browser without analytics consent", async () => {
    consent.granted = false
    await cashOutLink(deps(), "fragment", RECIPIENT)
    consent.granted = true
    await reportPaylinkClaims(
      deps().session.page,
      [...(await withdrawals().all())].sort((a, b) => b.startTime - a.startTime),
      claims,
    )
    expect(claimedEvents()).toHaveLength(0)
  })
})
