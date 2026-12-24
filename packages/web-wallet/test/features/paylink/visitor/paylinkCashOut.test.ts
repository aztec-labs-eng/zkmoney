// @vitest-environment node
// The release request hashes its selectors in one realm, which jsdom splits.
/**
 * The bearer cash-out's bookkeeping. The burn itself is the sdk's and is covered on a sandbox; what
 * is web-specific is what the browser persists about it — a withdrawal record nobody signed in
 * owns, in the same store as the wallet's own, so the tracker finalizes it like any other.
 */
import { beforeEach, describe, expect, it, vi, type MockInstance } from "vitest"
import type { Analytics } from "../../../../src/lib/analytics"
import { EXECUTOR, EXECUTOR_TUPLE } from "../../../support/executor"
import { assignReads } from "../../../support/fakeReads"
import { testPage, testCore, closeTestSession } from "../../../support/page"
import { formatUnits, getAddress, parseUnits, type Address, type Hex } from "viem"
import { WITHDRAWAL_FEES } from "@obsidion/core/constants"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { decodeMultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import { TxStatus } from "@aztec-labs/stdlib/tx"
import { deriveRecoveryCommitment } from "@obsidion/l1-contracts/sipa_recovery_commitment.js"
import {
  decodeSwappedExecutorPayout,
  derivePaylinkRecoveryKey,
  stablecoinPayoutMinOut,
} from "@obsidion/sdk"
import { LIMIT, LIMIT_USD } from "../../../support/publicLimit"
import { TX_AMOUNT_CAP } from "../../../../../sdk/test/utils/constants"
import {
  sendLikeTheWallet,
  watchWalletDb,
  type WalletSendOptions,
} from "../../../support/submitBoundary"
import { operationRecord, testOperations } from "../../../support/operations"
import { relaySponsor } from "../../../support/relayBatches"
import {
  OXIDE_WITHDRAWER,
  portalDomain,
  releaseL1,
  releaseNode,
} from "../../../support/releaseReads"
import {
  createOwedClaims,
  deriveExecutorRecoverySalt,
  fixed,
  memoryBackend,
  openDatabase,
  paylinkPh,
  type OwedClaims,
} from "@obsidion/front-core"

const L2_TX = `0x${"0a".repeat(32)}` as Hex
const RECIPIENT = `0x${"dd".repeat(20)}` as Address
/** The escrow's whole balance; the burn takes all of it and the withdrawal fee comes out of it. */
const ESCROW = parseUnits("25", 18)
const FEE = WITHDRAWAL_FEES.dai!
const PORTAL = `0x${"70".repeat(20)}`
const SOURCE = {
  portal: PORTAL,
  l2Token: `0x${"11".repeat(32)}`,
  ...EXECUTOR_TUPLE,
  oxideWithdrawer: OXIDE_WITHDRAWER,
}
/** The L1 the release request's quote reads. */
const L1 = releaseL1(RECIPIENT)
/** The voucher rail, whose allowance pays for far more than a release at the fake L1's fees. */
const VOUCHER = relaySponsor({ railId: 2 })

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
const claimSponsorRail = vi.fn(async () => ({ sponsor: VOUCHER, rail: { railId: 2 } }))

vi.mock("../../../../../wallet-features/src/flows/migration/historicTokenContext", () => ({
  findHistoricTuple: vi.fn(async () => null),
  historicTeeSigner: vi.fn(async () => ({ _id: "enclave" })),
}))

const fakeAuth = () => ({})

const linkSecret = vi.hoisted(() => ({
  toString: () => `0x${"03".repeat(32)}`,
  toBuffer: () => new Uint8Array(32).fill(3),
}))
/** The address of the link's recovery key; the sdk's own test pins the derivation. */
const LINK_KEY = derivePaylinkRecoveryKey(linkSecret as never).address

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
  vi.spyOn(testAnalytics(), "enabled").mockImplementation(() => consent.granted)
  firePaylinkEvent = vi.spyOn(testAnalytics(), "firePaylinkEvent").mockImplementation(() => {})
  claims = createOwedClaims({ db: openDatabase(memoryBackend()) })
  const page = testPage(fakeAuth())
  assignReads(page.chain, {
    oxideTuple: async () => SOURCE,
    txAmountCap: async () => TX_AMOUNT_CAP,
    tokenImmutablesOf: async () => ({ symbol: "DAI", decimals: 18 }),
    multiStepExecutor: async () => EXECUTOR,
    portalDomain: async () => portalDomain(PORTAL),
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
  node: releaseNode({ getTxReceipt: vi.fn(async () => ({ status: TxStatus.PENDING })) }),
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

  it("pays a converted cash-out through the executor, recovered with the link's secret", async () => {
    const quote = { amountOut: 22_500_000n, decimals: 6 as const }
    const record = await cashOutLink(deps(), "fragment", RECIPIENT, undefined, "USDC", quote)

    const minOut = stablecoinPayoutMinOut(quote.amountOut)
    expect(record).toMatchObject({
      recipient: RECIPIENT,
      amount: formatUnits(ESCROW - FEE, 18),
      withdrawalFee: FEE.toString(),
      deployment: { executor: EXECUTOR.address },
      stablecoinPayout: { executor: EXECUTOR.address, output: "USDC", minOut: minOut.toString() },
    })
    const args = exitPaylinkWithVoucher.mock.calls[0]![0] as {
      l1Recipient: { toString(): string }
      withdrawal: { multiStep: { operation: { userPayload: Buffer } } }
    }
    expect(getAddress(args.l1Recipient.toString())).toBe(EXECUTOR.address)
    const payload = decodeMultiStepPayload(args.withdrawal.multiStep.operation.userPayload)
    expect(decodeSwappedExecutorPayout(payload, getAddress(EXECUTOR_TUPLE.feeJar), ESCROW)).toEqual(
      { recipient: getAddress(RECIPIENT), output: "USDC", minOut, fee: FEE },
    )
    // A visitor has no account: recovery commits to the link's recovery key, salted from the link's secret.
    expect(payload.recoveryCommitment).toBe(
      deriveRecoveryCommitment(
        deriveExecutorRecoverySalt(linkSecret, record.stablecoinPayout!.nonce!),
        EthAddress.fromString(LINK_KEY),
      ).toString(),
    )
  })

  it("pays a DAI cash-out through the deployment's MultiStepExecutor, with the offer its release rides", async () => {
    const record = await cashOutLink(deps(), "fragment", RECIPIENT)

    const args = exitPaylinkWithVoucher.mock.calls[0]![0] as {
      l1Recipient: { toString(): string }
      withdrawal: object
    }
    expect(args.l1Recipient.toString().toLowerCase()).toBe(RECIPIENT.toLowerCase())
    expect(args.withdrawal).toMatchObject({
      executorPayout: { deployment: { executor: EXECUTOR }, fee: FEE },
      release: { domain: portalDomain(PORTAL), latency: undefined },
    })
    expect(record).toMatchObject({
      recipient: RECIPIENT,
      withdrawalFee: FEE.toString(),
      deployment: { executor: EXECUTOR.address },
    })
  })

  it("bridges a cash-out that Across refunds to an escrow the link's recovery key opens", async () => {
    const bridge = {
      chain: { chainId: 8453, name: "Base" },
      token: "USDC",
      quote: {
        acrossFee: 500_000n,
        minReceived: 22_000_000n,
        tip: { relayerTip: 2n * 10n ** 18n },
        withdrawalFee: FEE,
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
    expect(executor).toBe(EXECUTOR.address)
    expect(refundTo).not.toBe(RECIPIENT)
    expect(refundEscrow).toEqual({
      factory: EXECUTOR.recoveryEscrowFactory,
      recoveryCommitment: deriveRecoveryCommitment(
        deriveExecutorRecoverySalt(linkSecret as never, nonce),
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
    // Gross is the escrow; the display amount is what lands once the withdrawal fee comes out. The
    // burn tips no relayer: its own batch requests the release.
    expect(record.rawAmount).toBe(ESCROW.toString())
    expect(record.relayerTip).toBeUndefined()
    expect(record.withdrawalFee).toBe(FEE.toString())
    expect(record.amount).toBe(formatUnits(ESCROW - FEE, 18))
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

    expect(claimSponsorRail).toHaveBeenCalledWith(expect.anything(), "voucher")
    const args = exitPaylinkWithVoucher.mock.calls[0]![0] as unknown as Record<string, unknown>
    expect(args.sponsor).toBe(VOUCHER)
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

  it("refuses a release the voucher cannot pay, before anything is burned or written", async () => {
    claimSponsorRail.mockResolvedValueOnce({
      sponsor: { ...VOUCHER, allowance: 1n },
      rail: { railId: 2 },
    })
    await expect(cashOutLink(deps(), "fragment", RECIPIENT)).rejects.toMatchObject({
      code: "sponsorship.feesTooHigh",
    })

    expect(exitPaylinkWithVoucher).not.toHaveBeenCalled()
    expect(await withdrawals().all()).toHaveLength(0)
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
