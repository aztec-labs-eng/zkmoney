/**
 * What the paylink L1 claim hands to the burn and persists. An ETH claim mirrors a balance
 * withdrawal: the burn pays the MultiStepExecutor, whose release swaps to ETH, or a SwapEscrow where
 * the executor lacks the swap adapters. The record carries the route plus the confirm-time quote the
 * detail sheet renders.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { assignReads, fakeExecutors } from "../../../support/fakeReads"
import { testPage, testCore, closeTestSession } from "../../../support/page"
import { formatUnits, getAddress, parseUnits, type Address, type Hex } from "viem"
import { decodeMultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import {
  decodeExecutorSwap,
  decodeSwappedExecutorPayout,
  stablecoinPayoutMinOut,
} from "@obsidion/sdk"
import { DEFAULT_CONTRACTS, WITHDRAWAL_FEES, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import { TxStatus } from "@aztec-labs/stdlib/tx"
import { LIMIT, LIMIT_USD } from "../../../support/publicLimit"
import { TX_AMOUNT_CAP } from "../../../../../sdk/test/utils/constants"
import {
  sendLikeTheWallet,
  watchWalletDb,
  type WalletSendOptions,
} from "../../../support/submitBoundary"
import { operationEntry, operationRecord, testOperations } from "../../../support/operations"
import { errorCatalog } from "@obsidion/wallet-features/errorCatalog"
import catalogCopy from "@obsidion/wallet-features/errorCatalog.copy"
import { claimWindowRevertCode } from "@obsidion/wallet-features/paylink/claimWindowRevert"
import {
  dai,
  pendingRecord,
  seedRegistration,
  seedRegistrationRail,
  ticketBoundTerms,
} from "../../../support/registrationFixtures"
import { forceSipaDeposit } from "../../../support/sipaDeposits"
import { broadcastOperation } from "@obsidion/wallet-features/flows/broadcasts/broadcastOperation"

const RELAYER_TIP = 5n * 10n ** 18n
const SWAP_COMMIT = { relayerTip: RELAYER_TIP, amountOut: 1n, decimals: 18 }
const L2_TX = `0x${"0a".repeat(32)}` as Hex
const RECIPIENT = `0x${"dd".repeat(20)}` as Address
// The claimer's Oxide account, as the stubbed account factory predicts it.
const ACCOUNT = `0x${"ac".repeat(20)}` as Address
/** The source executor's withdrawal fee. */
const FEE = parseUnits("0.1", 18)
const PORTAL = `0x${"70".repeat(20)}`
const EXECUTORS = fakeExecutors(PORTAL, FEE)
const SWAP_TUPLE = {
  ...EXECUTORS.tuple,
  l2Token: `0x${"11".repeat(32)}`,
  accountFactory: `0x${"af".repeat(20)}`,
  portal: PORTAL,
  token: `0x${"da".repeat(20)}`,
  // Leading byte below the BN254 modulus — AztecAddress rejects anything at or above the field.
  l2Broadcaster: `0x${"1b".repeat(32)}`,
  bridgeKey: "dai",
  feeJar: `0x${"6a".repeat(20)}`,
}
// The deployment's MultiStepExecutor, with every adapter a swap to ETH calls.
const EXECUTOR = {
  id: "fea-multistep-v6",
  address: getAddress(`0x${"e0".repeat(20)}`),
  adapters: {
    makerPsm: getAddress(`0x${"a1".repeat(20)}`),
    curve: getAddress(`0x${"a2".repeat(20)}`),
    uniswapV3: getAddress(`0x${"a4".repeat(20)}`),
    weth: getAddress(`0x${"a5".repeat(20)}`),
  },
}
const multiStep = vi.fn(async (): Promise<typeof EXECUTOR | undefined> => undefined)

// Each fragment is its own link.
const link = (fragment = "0xsecret") => ({
  paylinkType: DEFAULT_CONTRACTS.paylinkDirect,
  secret: { toString: () => fragment, toBuffer: () => new Uint8Array(32) },
  classId: { toString: () => "0x1234" },
  chainId: 31337,
  rollupVersion: 1,
})
/** A create's link as the sdk prepares it. */
const prepared = {
  paylinkType: DEFAULT_CONTRACTS.paylinkDirect,
  secret: Fr.random(),
  fallbackSecret: Fr.random(),
  fallbackKeyHash: Fr.random(),
  classId: Fr.ZERO,
  chainId: 31337,
  rollupVersion: 1,
}
// The escrow note the burn spends; the link itself carries no amount.
let escrowAmount = parseUnits("120", 18)

vi.mock("../../../../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../src/config/env")>()),
  l1Transport: () => ({}),
}))
// The portal alone resolves no withdrawal wiring, so the chain watcher is skipped; swap tests
// override the tuple. A swap asks the account factory for the claimer's account, which recovers
// the escrow.
const PORTAL_ONLY = { portal: PORTAL, l2Token: SWAP_TUPLE.l2Token, ...EXECUTORS.tuple }
const mockTuple = vi.fn<() => Record<string, string>>(() => ({ ...PORTAL_ONLY }))
vi.mock("../../../../src/config/oxideTuple", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../src/config/oxideTuple")>()),
  l1PublicClient: () => ({
    readContract: async ({ functionName }: { functionName: string }) =>
      functionName === "predictAccountAddress" ? ACCOUNT : undefined,
  }),
}))
vi.mock("../../../../../wallet-features/src/flows/migration/historicTokenContext", () => ({
  findHistoricTuple: vi.fn(),
  historicSponsorTargets: vi.fn(),
  historicTokenContext: vi.fn(),
}))
const fakeAuth = () => ({
  getSecretKey: async () => ({ toString: () => `0x${"07".repeat(32)}` }),
})

// The burn is the sdk's; here it only reports a mined tx.
const claimToL1 = vi.fn(async () => ({ txHash: L2_TX, blockNumber: 42 }))
// The link's other sends, as the boundary tests below drive them.
const sends = {
  createSponsoredPaylink: vi.fn(),
  claimSponsoredPaylink: vi.fn(),
  refundSponsoredPaylink: vi.fn(),
}
/**
 * The link's note read: none to read, one that never answers, none after `failsAfterMs`, or the
 * `note` it reads.
 */
const noteRead: {
  hangs: boolean
  failsAfterMs: number
  note?: { amount: bigint; tokenAddress: { toString(): string } }
} = {
  hangs: false,
  failsAfterMs: 0,
}
/** A note in the active deployment's token. */
const activeNote = (amount: bigint) => ({
  amount,
  tokenAddress: { toString: () => SWAP_TUPLE.l2Token },
})
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  PaylinkService: class {
    claimSponsoredPaylinkToL1 = claimToL1
    createSponsoredPaylink = sends.createSponsoredPaylink
    claimSponsoredPaylink = sends.claimSponsoredPaylink
    refundSponsoredPaylink = sends.refundSponsoredPaylink
  },
  decodePaylinkInline: (fragment: string) => link(fragment),
  readPaylinkEscrowNote: async () => ({
    amount: escrowAmount,
    tokenAddress: { toString: () => SWAP_TUPLE.l2Token },
  }),
  // The link's voucher still pays for one claim.
  paylinkVoucherUses: async () => 1,
}))

const {
  claimLinkToL1,
  claimSponsoredLink,
  createSponsoredLink,
  recoverSponsoredLink,
  PUBLISH_SETTLE_MS,
} = await import("@obsidion/wallet-features/flows/paylink/sponsoredPaylink")
const { TxInFlightError, escrowReads, fixed, paylinkWindowRevert, registrationPendingError } =
  await import("@obsidion/front-core")
const { packPaylinkData } = await import("@obsidion/sdk")
const { activeNamespace, switchSession } = await import("../../../../src/session/session")
const { retryable } = await import("@obsidion/wallet-features/flows/paylink/claimFlow")
const { findHistoricTuple } = await import(
  "../../../../../wallet-features/src/flows/migration/historicTokenContext"
)
const { openTestSession } = await import("../../../support/session")
const { pageSessionDeps } = await import("../../../../src/app/sessionDeps")
const { testAnalytics } = await import("../../../support/analytics")
const { errorMessage } = await import("../../../../src/errors/catalog")
beforeEach(() => {
  multiStep.mockResolvedValue(undefined)
  vi.spyOn(testAnalytics(), "enabled").mockReturnValue(true)
  vi.spyOn(testAnalytics(), "firePaylinkEvent").mockImplementation(() => {})
  const page = testPage(fakeAuth())
  assignReads(page.chain, {
    oxideTuple: async () => mockTuple(),
    txAmountCap: async () => TX_AMOUNT_CAP,
    withdrawalExecutorAt: EXECUTORS.withdrawalExecutorAt,
    multiStepExecutor: multiStep,
  })
  Object.assign(page.sponsors, { context: async () => ({ fpcAddress: {}, policy: {} }) })
  void switchSession(activeNamespace(testCore().device), pageSessionDeps(page))
})
afterEach(async () => {
  vi.mocked(testAnalytics().enabled).mockRestore()
  vi.mocked(testAnalytics().firePaylinkEvent).mockRestore()
  await closeTestSession()
})
const withdrawals = () => openTestSession().withdrawals
const clearWithdrawals = () =>
  Promise.all(
    withdrawals()
      .list.get()
      .records.map((r) => withdrawals().remove(r.localId)),
  )

const deps = (node: object = { getContract: async () => ({}) }) => {
  const stores = openTestSession()
  // A page clock a second on at each read, so a burn this flow sees mine has a time.
  let ms = Date.now()
  const page = Object.assign(Object.create(stores.page), {
    now: () => (ms += 1_000),
    escrowRead: escrowReads(stores.page.query, () =>
      noteRead.note
        ? Promise.resolve({
            note: {
              ...ESCROW_NOTE,
              data: packPaylinkData(noteRead.note.amount, 0n, 2_000_000_000n),
              token_address: AztecAddress.fromStringUnsafe(noteRead.note.tokenAddress.toString()),
            },
          })
        : noteRead.hangs
        ? new Promise<never>(() => {})
        : new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error("no note")), noteRead.failsAfterMs),
          ),
    ),
  })
  return {
    rollupAddress: {},
    // The session's stores, with the flow's own burn timing and its fakes.
    session: Object.assign(Object.create(stores), {
      page,
      burnDurations: BURNS,
      wallet: fixed("wallet", { networkId: "0xnet", node, pxe: {} }),
      account: fixed("account", { getAddress: () => ({ toString: (): string => "0xuser" }) }),
      contractService: fixed("contractService", {}),
      token: fixed("token", {
        fetchTokenInformation: async () => ({ symbol: "DAI", decimals: 18 }),
      }),
      teeSigner: fixed("teeSigner", {}),
    }),
  } as unknown as Parameters<typeof claimLinkToL1>[0]
}
/** The flow's own burn timing, apart from the session's. */
const BURNS = { add: vi.fn(async (_seconds: number) => {}), samples: async () => [] }
const screener = { screen: async () => ({ compliant: true }) } as never

const burnArgs = () => {
  const [, recipient, opts] = claimToL1.mock.calls[0]! as unknown as [
    unknown,
    { toString(): string },
    {
      proverTip: bigint
      withdrawal: {
        tuple: unknown
        l1: unknown
        swap?: unknown
        multiStep?: { executor: unknown; operation: { userPayload: Buffer } }
      }
    },
  ]
  return { recipient: recipient.toString().toLowerCase(), opts }
}

describe("claimLinkToL1's saved recipient", () => {
  it("goes to the book the deps carry, and nowhere for a visitor", async () => {
    const contacts = { upsertL1WalletContact: vi.fn(async () => {}) }
    const d = deps()
    const session = Object.assign(Object.create(d.session), { contacts })
    await claimLinkToL1({ ...d, session }, "frag-direct", RECIPIENT, screener, vi.fn())
    await vi.waitFor(() =>
      expect(contacts.upsertL1WalletContact).toHaveBeenCalledWith(
        expect.objectContaining({ address: RECIPIENT }),
      ),
    )
    contacts.upsertL1WalletContact.mockClear()
    await claimLinkToL1(deps(), "frag-visitor", RECIPIENT, screener, vi.fn())
    expect(contacts.upsertL1WalletContact).not.toHaveBeenCalled()
  })
})

describe("claimLinkToL1", () => {
  beforeEach(async () => {
    localStorage.clear()
    mockTuple.mockReturnValue({ ...PORTAL_ONLY })
    escrowAmount = parseUnits("120", 18)
    claimToL1.mockClear()
    BURNS.add.mockClear()
  })

  it("burns straight to the recipient with no swap fields on the direct route", async () => {
    const record = await claimLinkToL1(deps(), "frag-direct", RECIPIENT, screener, vi.fn())

    expect(record.source).toBe("paylink")
    expect(record.phase).toBe("l2_mined")
    expect(record.swapOutput).toBeUndefined()
    expect(record.swapEscrow).toBeUndefined()
    // The fees are on the record, and the display amount is net of them.
    expect(record.relayerTip).toBe(WITHDRAW_RELAYER_TIP.toString())
    expect(record.withdrawalFee).toBe(FEE.toString())
    expect(record.proverTip).toBeUndefined()
    expect(record.amount).toBe(formatUnits(escrowAmount - FEE - WITHDRAW_RELAYER_TIP, 18))
    const { recipient, opts } = burnArgs()
    expect(recipient).toBe(RECIPIENT.toLowerCase())
    // The sdk builds the release broadcast and the meta; the flow passes where the burn settles.
    expect(opts).toEqual({
      proverTip: 0n,
      withdrawal: { tuple: PORTAL_ONLY, l1: expect.anything(), stablecoin: { route: "DAI" } },
    })
  })

  it("keeps the finalization request the sdk reports before the node takes the burn", async () => {
    const request = `0x${"ab".repeat(80)}` as Hex
    let kept: string | undefined
    claimToL1.mockImplementationOnce((async (...args: unknown[]) => {
      const { onTxHash } = args[4] as {
        onTxHash: (
          hash: string,
          tx: { expiresAtMs: number; finalizationRequests: Hex[] },
        ) => Promise<void>
      }
      await onTxHash(L2_TX, { expiresAtMs: Date.now() + 60_000, finalizationRequests: [request] })
      kept = (await withdrawals().byHash(L2_TX))?.finalizationRequest
      return { txHash: L2_TX, blockNumber: 42 }
    }) as never)
    const record = await claimLinkToL1(deps(), "frag-request", RECIPIENT, screener, vi.fn())
    expect(kept).toBe(request)
    expect(record.finalizationRequest).toBe(request)
  })

  it("burns the chosen prover tip, records it, and nets it off the amount", async () => {
    const tip = parseUnits("0.5", 18)
    const record = await claimLinkToL1(
      deps(),
      "frag-tip",
      RECIPIENT,
      screener,
      vi.fn(),
      undefined,
      "DAI",
      undefined,
      tip,
    )
    expect(burnArgs().opts.proverTip).toBe(tip)
    expect(record.proverTip).toBe(tip.toString())
    expect(record.amount).toBe(formatUnits(escrowAmount - FEE - WITHDRAW_RELAYER_TIP - tip, 18))
    expect(BURNS.add).toHaveBeenCalledTimes(1)
    expect(BURNS.add.mock.calls[0]![0]).toBeGreaterThan(0)
  })

  it("refuses a link the fee and the tip would consume, before any record exists", async () => {
    const tip = parseUnits("0.5", 18)
    escrowAmount = FEE + WITHDRAW_RELAYER_TIP + tip
    await expect(
      claimLinkToL1(
        deps(),
        "frag-tip-floor",
        RECIPIENT,
        screener,
        vi.fn(),
        undefined,
        "DAI",
        undefined,
        tip,
      ),
    ).rejects.toMatchObject({ code: "paylink.belowWithdrawalFee" })
    expect([...(await withdrawals().all())].sort((a, b) => b.startTime - a.startTime)).toHaveLength(
      0,
    )
    expect(claimToL1).not.toHaveBeenCalled()
  })

  // The burn spends the whole escrow, so a link over the limit has no smaller amount to send.
  it(`claims a link of exactly ${LIMIT_USD} and refuses one atomic unit more before screening or recording`, async () => {
    escrowAmount = parseUnits(String(LIMIT), 18)
    await claimLinkToL1(deps(), "frag-at-limit", RECIPIENT, screener, vi.fn())
    expect(claimToL1).toHaveBeenCalledTimes(1)
    await clearWithdrawals()

    escrowAmount = parseUnits(String(LIMIT), 18) + 1n
    const screen = vi.fn(async () => ({ compliant: true }))
    const run = claimLinkToL1(deps(), "frag-over-limit", RECIPIENT, { screen } as never, vi.fn())
    await expect(run).rejects.toMatchObject({ code: "paylink.overPublicLimit" })
    expect(screen).not.toHaveBeenCalled()
    expect(claimToL1).toHaveBeenCalledTimes(1)
    expect([...(await withdrawals().all())].sort((a, b) => b.startTime - a.startTime)).toHaveLength(
      0,
    )
    expect(
      testOperations()
        .view.get()
        .records.filter((op) => op.state === "local"),
    ).toHaveLength(0)
  })

  it("leaves a burn that reached the node to the chain, record and operation both", async () => {
    claimToL1.mockImplementationOnce(async (...args: unknown[]) => {
      await sendLikeTheWallet(args[4] as WalletSendOptions, L2_TX, () => {})
      throw new Error("Receipt timed out")
    })
    const d = deps({ getTxReceipt: vi.fn(async () => ({ status: TxStatus.PENDING })) })
    const record = await claimLinkToL1(d, "frag-direct", RECIPIENT, screener, vi.fn())
    expect(record).toMatchObject({ phase: "submitting", l2TxHash: L2_TX })
    expect(record.failure).toBeUndefined()
    expect(operationRecord(record.operationId!)).toMatchObject({
      state: "sent",
      txHash: L2_TX,
    })
    // Only a burn this flow saw mine has a confirm-to-mined time.
    expect(BURNS.add).not.toHaveBeenCalled()
  })

  it("puts back to pending an earlier withdrawal the node still holds, and keeps no refused burn", async () => {
    const EARLIER = `0x${"0e".repeat(32)}` as Hex
    await withdrawals().create({
      networkId: "0xnet",
      localId: "earlier",
      l2TxHash: EARLIER,
      recipient: RECIPIENT,
      recipientProvenance: "saved-recipient",
      amount: "1",
      tokenSymbol: "DAI",
      tokenDecimals: 18,
      phase: "failed",
      failure: { code: "withdrawal.dropped" },
      startTime: 1,
      endTime: 2,
    })
    claimToL1.mockImplementationOnce(async (...args: unknown[]) => {
      await sendLikeTheWallet(args[4] as WalletSendOptions, L2_TX, () => {})
      throw new Error(
        `Nullifier conflict with existing tx ${EARLIER}. Minimum required fee: 1, got: 0`,
      )
    })
    await expect(
      claimLinkToL1(deps(), "frag-direct", RECIPIENT, screener, vi.fn()),
    ).rejects.toMatchObject({ code: "withdraw.earlierPending", data: { txHash: EARLIER } })
    expect([...(await withdrawals().all())].sort((a, b) => b.startTime - a.startTime)).toHaveLength(
      1,
    )
    const earlier = await withdrawals().get("earlier")
    expect(earlier).toMatchObject({ phase: "submitting", l2TxHash: EARLIER })
    expect(earlier?.failure).toBeUndefined()
  })

  it("pays a DAI claim to its recipient through the MultiStepExecutor", async () => {
    mockTuple.mockReturnValue(SWAP_TUPLE)
    multiStep.mockResolvedValue(EXECUTOR)
    const record = await claimLinkToL1(deps(), "frag-dai", RECIPIENT, screener, vi.fn())

    const { recipient, opts } = burnArgs()
    expect(recipient).toBe(RECIPIENT.toLowerCase())
    expect(opts.withdrawal).toMatchObject({
      executorPayout: { deployment: { executor: EXECUTOR }, fee: WITHDRAWAL_FEES.dai },
    })
    expect(record).toMatchObject({
      recipient: RECIPIENT,
      relayerTip: WITHDRAW_RELAYER_TIP.toString(),
      withdrawalFee: WITHDRAWAL_FEES.dai.toString(),
      deployment: { executor: EXECUTOR.address },
    })
  })

  it.each(["USDC", "USDT"] as const)(
    "burns a %s claim to the MultiStepExecutor, whose release converts it for the recipient",
    async (output) => {
      mockTuple.mockReturnValue(SWAP_TUPLE)
      multiStep.mockResolvedValue(EXECUTOR)
      const amountOut = 100_000_000n
      const record = await claimLinkToL1(
        deps(),
        `frag-${output}`,
        RECIPIENT,
        screener,
        vi.fn(),
        undefined,
        output,
        { relayerTip: RELAYER_TIP, amountOut, decimals: 6 },
      )

      const { recipient, opts } = burnArgs()
      expect(recipient).toBe(EXECUTOR.address.toLowerCase())
      const minOut = stablecoinPayoutMinOut(amountOut)
      const payload = decodeMultiStepPayload(opts.withdrawal.multiStep!.operation.userPayload)
      expect(
        decodeSwappedExecutorPayout(payload, getAddress(SWAP_TUPLE.feeJar), escrowAmount),
      ).toEqual({ recipient: getAddress(RECIPIENT), output, minOut, fee: WITHDRAWAL_FEES.dai })
      expect(record).toMatchObject({
        recipient: RECIPIENT,
        amount: formatUnits(escrowAmount - WITHDRAWAL_FEES.dai - RELAYER_TIP, 18),
        relayerTip: "0",
        withdrawalFee: WITHDRAWAL_FEES.dai.toString(),
        swapRelayerTip: RELAYER_TIP.toString(),
        deployment: { executor: EXECUTOR.address },
        stablecoinPayout: { executor: EXECUTOR.address, output, minOut: minOut.toString() },
      })
    },
  )

  it("burns an ETH claim to the MultiStepExecutor, whose release swaps to ETH for the recipient", async () => {
    mockTuple.mockReturnValue(SWAP_TUPLE)
    multiStep.mockResolvedValue(EXECUTOR)
    const record = await claimLinkToL1(
      deps(),
      "frag-swap",
      RECIPIENT,
      screener,
      vi.fn(),
      "Rainbow",
      "ETH",
      { relayerTip: RELAYER_TIP, amountOut: parseUnits("0.03", 18), decimals: 18 },
    )

    // The burn pays the executor; the link's destination stays on the record and in the route.
    const { recipient, opts } = burnArgs()
    expect(recipient).toBe(EXECUTOR.address.toLowerCase())
    expect(record.swapEscrow).toBeUndefined()
    expect(opts.withdrawal.multiStep?.executor).toBe(EXECUTOR)
    expect(
      decodeExecutorSwap(decodeMultiStepPayload(opts.withdrawal.multiStep!.operation.userPayload)),
    ).toEqual({
      recipient: getAddress(RECIPIENT),
      minOut: parseUnits("0.0294", 18), // 2% under the quote
      fee: FEE,
      wethAdapter: EXECUTOR.adapters.weth,
    })

    const stored = await withdrawals().get(record.localId)
    // The fee jar takes its fee, and the release pays its own tip rather than the burn's flat one.
    expect(stored).toMatchObject({
      recipient: RECIPIENT,
      recipientAlias: "Rainbow",
      phase: "l2_mined",
      amount: formatUnits(escrowAmount - FEE - RELAYER_TIP, 18),
      relayerTip: "0",
      swapOutput: "ETH",
      swapRelayerTip: RELAYER_TIP.toString(),
      swapEstimatedOut: parseUnits("0.03", 18).toString(),
      executorSwap: {
        executor: EXECUTOR.address,
        minOut: parseUnits("0.0294", 18).toString(),
        wethAdapter: EXECUTOR.adapters.weth,
      },
    })
  })

  it("burns a USDC claim through the stablecoin withdrawal executor, recoverable by the session's account", async () => {
    const tuple = {
      ...SWAP_TUPLE,
      token: "0x6B175474E89094C44Da98b954EedeAC495271d0F",
      stablecoinWithdrawalExecutor: `0x${"e7".repeat(20)}`,
    }
    mockTuple.mockReturnValue(tuple)
    const record = await claimLinkToL1(
      deps(),
      "frag-swap",
      RECIPIENT,
      screener,
      vi.fn(),
      undefined,
      "USDC",
      { relayerTip: RELAYER_TIP, amountOut: parseUnits("119", 6), decimals: 6 },
    )
    expect(record.swapEscrow).toBeUndefined()
    expect(record.stablecoinPayout).toMatchObject({
      output: "USDC",
      nonce: expect.stringMatching(/^0x[0-9a-f]{64}$/i),
    })
    expect(burnArgs().recipient).toBe(RECIPIENT)
    expect(burnArgs().opts.withdrawal).toMatchObject({
      stablecoin: {
        route: "USDC",
        recovery: expect.objectContaining({ account: ACCOUNT }),
        nonce: record.stablecoinPayout!.nonce,
      },
    })
  })

  it.each([
    ["no prover tip", 0n],
    ["the prover tip the burn carries", parseUnits("0.5", 18)],
  ])(
    "refuses an ETH claim whose fee, release tip and %s leave nothing to swap, before any record exists",
    async (_, tip) => {
      mockTuple.mockReturnValue(SWAP_TUPLE)
      multiStep.mockResolvedValue(EXECUTOR)
      escrowAmount = FEE + RELAYER_TIP + tip
      await expect(
        claimLinkToL1(
          deps(),
          "frag-floor",
          RECIPIENT,
          screener,
          vi.fn(),
          undefined,
          "ETH",
          SWAP_COMMIT,
          tip,
        ),
      ).rejects.toThrow(/relayerTip/)
      expect(await withdrawals().all()).toHaveLength(0)
      expect(claimToL1).not.toHaveBeenCalled()
    },
  )

  it.each([
    ["Assertion failed: window not open", "paylink.windowNotOpen"],
    ["Invalid expiration timestamp", "paylink.windowClosed"],
  ] as const)(
    "fails a burn the link's window refuses with %j as %s, and its record as a withdrawal",
    async (text, code) => {
      claimToL1.mockRejectedValueOnce(new Error(text))
      const err = await claimLinkToL1(deps(), "frag-window", RECIPIENT, screener, vi.fn()).catch(
        (e: unknown) => e,
      )
      expect(err).toMatchObject({ code, cause: { message: text } })
      expect(withdrawals().list.get().records).toMatchObject([
        { phase: "failed", failure: { code: "withdrawal.failed" } },
      ])
    },
  )
})

describe("a sponsored claim's preparation", () => {
  afterEach(() => {
    noteRead.hangs = false
    noteRead.failsAfterMs = 0
    noteRead.note = undefined
    vi.useRealTimers()
  })

  it("gives up once its budget runs out, before anything is sent", async () => {
    vi.useFakeTimers()
    noteRead.hangs = true
    const d = deps()
    Object.assign((d as unknown as { session: { page: object } }).session.page, {
      now: () => Date.now(),
    })
    let settled = false
    const claim = claimSponsoredLink(d, "frag").catch((e: unknown) => e)
    void claim.then(() => (settled = true))
    await vi.advanceTimersByTimeAsync(109_000)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await claim).toMatchObject({ cause: { code: "timeout" } })
    expect(sends.claimSponsoredPaylink).not.toHaveBeenCalled()
  })

  it("says the claim took too long once its budget runs out", async () => {
    vi.useFakeTimers()
    noteRead.hangs = true
    const d = deps()
    Object.assign((d as unknown as { session: { page: object } }).session.page, {
      now: () => Date.now(),
    })
    const claim = claimSponsoredLink(d, "frag").catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(111_000)
    const failure = await claim
    expect(failure).toMatchObject({ code: "paylink.claimTimedOut" })
    expect(errorMessage(failure)).toBe(catalogCopy["paylink.claimTimedOut"])
  })

  it("gives every step what is left of one budget", async () => {
    vi.useFakeTimers()
    noteRead.failsAfterMs = 100_000
    const d = deps()
    const { page } = (d as unknown as { session: { page: { sponsors: object } } }).session
    Object.assign(page, { now: () => Date.now() })
    Object.assign(page.sponsors, { context: () => new Promise<never>(() => {}) })
    let settled = false
    const claim = claimSponsoredLink(d, "frag").catch((e: unknown) => e)
    void claim.then(() => (settled = true))
    await vi.advanceTimersByTimeAsync(109_000)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await claim).toMatchObject({ cause: { code: "timeout" } })
  })

  it("starts no step once a slow payout has spent the budget", async () => {
    vi.useFakeTimers()
    noteRead.failsAfterMs = 100_000
    const d = deps()
    const { session } = d as unknown as { session: { page: object } }
    Object.assign(session.page, { now: () => Date.now() })
    Object.assign(session, {
      token: fixed("token", {
        fetchTokenInformation: () =>
          new Promise((resolve) =>
            setTimeout(() => resolve({ symbol: "DAI", decimals: 18 }), 15_000),
          ),
      }),
    })
    const claim = claimSponsoredLink(d, "frag").catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(await claim).toMatchObject({ cause: { code: "timeout" } })
    expect(sends.claimSponsoredPaylink).not.toHaveBeenCalled()
  })

  it("leaves a registration's broadcast to retry once it outlasts the publish wait", async () => {
    const registration = pendingRecord({ broadcast: false, terms: ticketBoundTerms() })
    await seedRegistration(registration)
    await seedRegistrationRail(registration, { phase: "broadcast" })
    // An earlier page sent it: its Operation holds the hash.
    const source = { type: "registration", account: registration.account } as const
    const operations = testOperations()
    await operations.begin({
      operationId: "publish",
      ...broadcastOperation({ source }),
      resumable: true,
    })
    await operations.apply("publish", { type: "sent", txHash: L2_TX })
    operations.release("publish")
    await forceSipaDeposit(registration.sipaAddress, {
      broadcast: {
        kind: "registration",
        source,
        state: "sent",
        operationId: "publish",
        createdAt: 1,
        failures: 0,
      },
    })
    noteRead.note = activeNote(escrowAmount)
    vi.useFakeTimers()
    const d = deps()
    const { session } = d as unknown as { session: { page: { sponsors: object } } }
    Object.assign(session.page, { now: () => Date.now() })
    Object.assign(session.page.sponsors, {
      rail: async () => ({ sponsor: { fpcAddress: {}, railId: 1, policy: {} } }),
    })
    Object.assign(session, {
      account: fixed("account", { getAddress: () => ({ toString: () => registration.l2Address }) }),
    })
    let settled = false
    const claim = claimSponsoredLink(d, "frag", undefined, { fundRegistration: true }).catch(
      (e: unknown) => e,
    )
    void claim.then(() => (settled = true))
    await vi.advanceTimersByTimeAsync(PUBLISH_SETTLE_MS - 1_000)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await claim).toMatchObject({ code: "registration.publishUnsettled" })
    expect(sends.claimSponsoredPaylink).not.toHaveBeenCalled()
  })

  it("fails with the unpublished registration's words while its broadcast waits for an unlock", async () => {
    const registration = pendingRecord({ broadcast: false, terms: ticketBoundTerms() })
    await seedRegistration(registration)
    await seedRegistrationRail(registration, { phase: "broadcast" })
    noteRead.note = activeNote(escrowAmount)
    const d = deps()
    const { session } = d as unknown as { session: { page: { sponsors: object } } }
    Object.assign(session.page, { now: () => Date.now() })
    Object.assign(session.page.sponsors, {
      rail: async () => ({ sponsor: { fpcAddress: {}, railId: 1, policy: {} } }),
    })
    Object.assign(session, {
      account: fixed("account", { getAddress: () => ({ toString: () => registration.l2Address }) }),
      // A locked wallet: the broadcast cannot be built yet.
      auth: { sessionKeys: async () => undefined },
    })
    const failure = await claimSponsoredLink(d, "frag", undefined, {
      fundRegistration: true,
    }).catch((e: unknown) => e)
    expect(failure).toMatchObject({ code: "registration.fundingUnpublished" })
    expect(errorMessage(failure)).toBe(catalogCopy["registration.fundingUnpublished"])
    expect(sends.claimSponsoredPaylink).not.toHaveBeenCalled()
  })

  it("fails with a step's own error inside the budget", async () => {
    const refused = registrationPendingError({ pending: "message" })
    const d = deps()
    const { page } = (d as unknown as { session: { page: { sponsors: object } } }).session
    Object.assign(page, { now: () => Date.now() })
    Object.assign(page.sponsors, { context: () => Promise.reject(refused) })
    expect(await claimSponsoredLink(d, "frag").catch((e: unknown) => e)).toMatchObject({
      code: "paylink.voucherUnread",
    })
  })
})

const ESCROW_NOTE = {
  hash: Fr.ZERO,
  sender_hash: Fr.ZERO,
  data: Fr.ZERO,
  refundable_until: Fr.ZERO,
  oidc_key_registry: AztecAddress.ZERO,
  vkey_hash: Fr.ZERO,
  token_address: AztecAddress.ZERO,
}

describe("a claim after its link's view", () => {
  it("takes the note the view read, though the escrow no longer answers", async () => {
    const amount = parseUnits("7", 18)
    const d = deps()
    const { page } = (
      d as unknown as {
        session: { page: { sponsors: object; escrowRead: ReturnType<typeof escrowReads> } }
      }
    ).session
    let answers = true
    // As the SDK does while the funding tx stays mined: a read again keeps what the view read.
    page.escrowRead = escrowReads(openTestSession().page.query, async (_fragment, held) => {
      if (!answers) return held ?? Promise.reject(new Error("PXE busy"))
      return {
        note: {
          ...ESCROW_NOTE,
          data: packPaylinkData(amount, 0n, 2_000_000_000n),
          token_address: AztecAddress.fromStringUnsafe(SWAP_TUPLE.l2Token),
        },
        deposit: { from: "0xcreator", meta: [], memo: "lunch" },
      }
    })
    await page.escrowRead("frag").read()
    answers = false
    Object.assign(page.sponsors, { context: () => Promise.reject(new Error("rail refused")) })
    await claimSponsoredLink(d, "frag").catch(() => {})
    const [record] = openTestSession().operations.view.get().records
    expect(record).toMatchObject({ payload: { amountAtomic: String(amount) } })
  })
})

// Every send of a link saves its hash before the node takes it; one it cannot save is never sent.
describe("a link's submit boundary", () => {
  const node = {
    getBlockData: async () => ({ header: { globalVariables: { timestamp: 1000n } } }),
    getTxReceipt: vi.fn(async () => ({ status: TxStatus.PENDING })),
  }
  const run = (send: () => Promise<unknown>) => send().catch((e: unknown) => e)
  const flows = [
    {
      name: "a create",
      key: "operations",
      sdk: sends.createSponsoredPaylink,
      at: 2,
      prepared,
      result: L2_TX,
      send: () => createSponsoredLink(on(), "25"),
    },
    {
      name: "a claim",
      key: "operations",
      sdk: sends.claimSponsoredPaylink,
      at: 2,
      result: L2_TX,
      send: () => claimSponsoredLink(on(), "frag"),
    },
    {
      name: "a recovery",
      key: "operations",
      sdk: sends.refundSponsoredPaylink,
      at: 2,
      result: L2_TX,
      send: () => recoverSponsoredLink(on(), "frag"),
    },
    {
      name: "a claim to Ethereum",
      key: "withdrawals",
      sdk: claimToL1,
      at: 4,
      result: { txHash: L2_TX, blockNumber: 42 },
      send: () => claimLinkToL1(on(), "frag-direct", RECIPIENT, screener, vi.fn()),
    },
  ]
  function on() {
    return deps(node)
  }

  beforeEach(() => localStorage.clear())

  it.each(flows)("$name holds its hash when the node takes it", async (flow) => {
    const { key, sdk, at, result, send } = flow
    const db = watchWalletDb()
    let heldAtNode: boolean | undefined
    sdk.mockImplementationOnce(async (...args: unknown[]) => {
      const options = args[at] as WalletSendOptions
      const prepared = "prepared" in flow ? flow.prepared : undefined
      await sendLikeTheWallet(options, L2_TX, () => (heldAtNode = db.holds(key, L2_TX)), prepared)
      return result as never
    })
    await run(send)
    expect(heldAtNode).toBe(true)
  })

  it.each(flows)("$name that cannot save its hash is not sent", async (flow) => {
    const { key, sdk, at, result, send } = flow
    watchWalletDb().refuse(key, L2_TX)
    const sent = vi.fn()
    sdk.mockImplementationOnce(async (...args: unknown[]) => {
      const prepared = "prepared" in flow ? flow.prepared : undefined
      await sendLikeTheWallet(args[at] as WalletSendOptions, L2_TX, sent, prepared)
      return result as never
    })
    const err = await run(send)
    expect(sent).not.toHaveBeenCalled()
    expect(err).toMatchObject({ message: "quota exceeded" })
    expect(err).not.toBeInstanceOf(TxInFlightError)
  })
})

describe("a funding claim whose send a passkey refuses", () => {
  afterEach(() => {
    noteRead.note = undefined
  })

  it("fails the registration's burn as withdrawal.failed, the refusal's code kept as the detail", async () => {
    const registration = pendingRecord({ terms: ticketBoundTerms() })
    await seedRegistration(registration)
    noteRead.note = activeNote(escrowAmount)
    const d = deps({ getTxReceipt: async () => ({ status: TxStatus.PENDING }) })
    const { session } = d as unknown as { session: { page: { sponsors: object } } }
    Object.assign(session.page.sponsors, {
      rail: async () => ({ sponsor: { fpcAddress: {}, railId: 1, policy: {} } }),
    })
    Object.assign(session, {
      account: fixed("account", { getAddress: () => ({ toString: () => registration.l2Address }) }),
    })
    sends.claimSponsoredPaylink.mockRejectedValueOnce(new WalletError("passkey.relatedOrigin"))

    await claimSponsoredLink(d, "frag", undefined, { fundRegistration: true }).catch(() => {})

    const burns = withdrawals()
      .list.get()
      .records.filter((r) => r.intent === "registration")
    expect(burns).toHaveLength(1)
    expect(burns[0]).toMatchObject({
      phase: "failed",
      failure: { code: "withdrawal.failed", detail: "passkey.relatedOrigin" },
    })
  })
})

describe("a claim of a link whose note names its own token", () => {
  const HISTORIC = {
    ...PORTAL_ONLY,
    portal: `0x${"0e".repeat(20)}`,
    l2Token: `0x${"0c".repeat(32)}`,
  }
  /** A token no deployment lists. */
  const LOOK_ALIKE = `0x${"0d".repeat(32)}`
  const claimRecords = () =>
    testOperations()
      .view.get()
      .records.filter((r) => r.flow === "paylink-claim")
  beforeEach(() => sends.claimSponsoredPaylink.mockClear())
  afterEach(() => {
    vi.useRealTimers()
    noteRead.note = undefined
    vi.mocked(findHistoricTuple).mockReset()
  })

  it("refuses a token no deployment lists before its row names an amount or anything is sent", async () => {
    noteRead.note = {
      amount: 1_000_000n * 10n ** 18n,
      tokenAddress: { toString: () => LOOK_ALIKE },
    }
    vi.mocked(findHistoricTuple).mockResolvedValue(null)
    const before = new Set(claimRecords().map((r) => r.operationId))
    const err = await claimSponsoredLink(deps(), "frag-look-alike").catch((e: unknown) => e)
    expect(err).toMatchObject({ code: "paylink.deploymentUnavailable" })
    expect(sends.claimSponsoredPaylink).not.toHaveBeenCalled()
    const [record] = claimRecords().filter((r) => !before.has(r.operationId))
    expect(record).toMatchObject({
      summary: "Paylink",
      state: "failed",
      failure: { code: "paylink.deploymentUnavailable" },
      payload: { amountAtomic: "0", token: { hasUnknownAmount: true } },
    })
  })

  it("claims a link in a historic deployment's token, found among the historic deployments", async () => {
    noteRead.note = { amount: escrowAmount, tokenAddress: { toString: () => HISTORIC.l2Token } }
    vi.mocked(findHistoricTuple).mockResolvedValue(HISTORIC as never)
    sends.claimSponsoredPaylink.mockRejectedValueOnce(new WalletError("passkey.relatedOrigin"))
    const before = new Set(claimRecords().map((r) => r.operationId))
    await claimSponsoredLink(deps(), "frag-historic").catch(() => {})
    expect(sends.claimSponsoredPaylink).toHaveBeenCalledTimes(1)
    const [record] = claimRecords().filter((r) => !before.has(r.operationId))
    expect(record).toMatchObject({
      summary: `$${formatUnits(escrowAmount, 18)} paylink`,
      payload: { amountAtomic: escrowAmount.toString() },
    })
  })

  it.each([
    ["fails", () => Promise.reject(new Error("l1 down"))],
    ["never answers", () => new Promise<never>(() => {})],
  ])(
    "fails a claim whose token check %s, as a failure a later try may get past, before its budget runs out",
    async (_case, lookup) => {
      vi.useFakeTimers()
      noteRead.note = { amount: escrowAmount, tokenAddress: { toString: () => HISTORIC.l2Token } }
      vi.mocked(findHistoricTuple).mockImplementation(lookup)
      const d = deps()
      Object.assign((d as unknown as { session: { page: object } }).session.page, {
        now: () => Date.now(),
      })
      const claim = claimSponsoredLink(d, "frag-unread").catch((e: unknown) => e)
      await vi.advanceTimersByTimeAsync(16_000)
      const err = await claim
      expect(err).toMatchObject({ code: "paylink.tokenUnread" })
      expect(retryable(err)).toBe(true)
      expect(sends.claimSponsoredPaylink).not.toHaveBeenCalled()
    },
  )
})

describe("a funding claim's registration burn", () => {
  afterEach(() => {
    noteRead.note = undefined
  })

  it("keeps the gross it burns and the return the sweep sends back", async () => {
    // 0.50 fee over a 0.15 minimum: the address gets 0.65 and sends 0.15 back.
    const registration = pendingRecord({
      terms: ticketBoundTerms({ minDeposit: String(dai(0.15)) }),
    })
    await seedRegistration(registration)
    noteRead.note = activeNote(escrowAmount)
    const d = deps({ getTxReceipt: async () => ({ status: TxStatus.PENDING }) })
    const { session } = d as unknown as { session: { page: { sponsors: object } } }
    Object.assign(session.page.sponsors, {
      rail: async () => ({ sponsor: { fpcAddress: {}, railId: 1, policy: {} } }),
    })
    Object.assign(session, {
      account: fixed("account", { getAddress: () => ({ toString: () => registration.l2Address }) }),
    })
    sends.claimSponsoredPaylink.mockRejectedValueOnce(new WalletError("passkey.relatedOrigin"))

    await claimSponsoredLink(d, "frag", undefined, { fundRegistration: true }).catch(() => {})

    const [burn] = withdrawals()
      .list.get()
      .records.filter((r) => r.intent === "registration")
    expect(burn?.returned).toBe(String(dai(0.15)))
    expect(BigInt(burn!.rawAmount!)).toBeGreaterThan(dai(0.65))
  })
})

describe("a claim its link's window refuses", () => {
  const node = { getTxReceipt: async () => ({ status: TxStatus.PENDING }) }

  it.each([
    ["Assertion failed: window not open", "paylink.windowNotOpen"],
    ["Invalid expiration timestamp", "paylink.windowClosed"],
  ] as const)(
    "fails with %j as %s, which its record keeps and the bell words",
    async (text, code) => {
      sends.claimSponsoredPaylink.mockImplementationOnce(
        async (_params: unknown, _sponsor: unknown, { operationId }: { operationId: string }) => {
          await testOperations().apply(operationId, { type: "handedOff", at: Date.now() })
          throw new Error(text)
        },
      )
      const err = await claimSponsoredLink(deps(node), "frag").catch((e: unknown) => e)
      expect(err).toMatchObject({ code, cause: { message: text } })
      expect(claimWindowRevertCode(paylinkWindowRevert(err))).toBe(code)
      const { operationId } = sends.claimSponsoredPaylink.mock.lastCall![2] as {
        operationId: string
      }
      const record = operationRecord(operationId)!
      expect(record).toMatchObject({ flow: "paylink-claim", state: "failed", failure: { code } })
      expect(operationEntry(record)).toMatchObject({ description: errorCatalog[code].words })
    },
  )
})
