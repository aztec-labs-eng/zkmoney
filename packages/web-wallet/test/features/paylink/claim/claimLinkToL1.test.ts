// @vitest-environment node
// The release request hashes its selectors in one realm, which jsdom splits.
/**
 * What the paylink L1 claim hands to the burn and persists. An ETH claim mirrors a balance
 * withdrawal: the burn pays the MultiStepExecutor, whose release swaps to ETH. The record carries
 * the route plus the confirm-time quote the detail sheet renders. Also the submit boundary every
 * send of a link crosses, and a claim of a link whose note names a retired deployment's token.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { formatUnits, getAddress, parseUnits, type Hex } from "viem"
import { TxStatus } from "@aztec-labs/stdlib/tx"
import { DEFAULT_CONTRACTS, WITHDRAWAL_FEES } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import { TxInFlightError } from "@obsidion/front-core"
import { decodeMultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import {
  decodeExecutorSwap,
  decodeSwappedExecutorPayout,
  stablecoinPayoutMinOut,
} from "@obsidion/sdk"
import { retryable } from "@obsidion/wallet-features/flows/paylink/claimFlow"
import {
  claimLinkToL1,
  claimSponsoredLink,
  createSponsoredLink,
  recoverSponsoredLink,
} from "@obsidion/wallet-features/flows/paylink/sponsoredPaylink"
import { findHistoricTuple } from "../../../../../wallet-features/src/flows/migration/historicTokenContext"
import { EXECUTOR } from "../../../support/executor"
import { operationRecord, testOperations } from "../../../support/operations"
import { LIMIT, LIMIT_USD } from "../../../support/publicLimit"
import { portalDomain } from "../../../support/releaseReads"
import {
  sendLikeTheWallet,
  watchWalletDb,
  type WalletSendOptions,
} from "../../../support/submitBoundary"
import {
  BURNS,
  clearWithdrawals,
  closeLinkSession,
  deps,
  openLinkSession,
  PORTAL,
  RECIPIENT,
  screener,
  SWAP_TUPLE,
  withdrawals,
} from "./linkClaimSession"
import { allowance, claimToL1, escrow, L2_TX, noteRead, sends } from "./linkSdkFakes"

const SWAP_COMMIT = { amountOut: 1n, decimals: 18 }
const FEE = WITHDRAWAL_FEES.dai!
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
// A create builds its link on the page's origin.
vi.stubGlobal("location", { origin: "https://wallet.zk.money" })

vi.mock("../../../../../wallet-features/src/flows/migration/historicTokenContext", () => ({
  findHistoricTuple: vi.fn(),
  historicTokenContext: vi.fn(),
}))
vi.mock("@obsidion/sdk", async (load) => (await import("./linkSdkFakes")).sdkFakes(load))

beforeEach(openLinkSession)
afterEach(closeLinkSession)

const burnArgs = () => {
  const [, recipient, opts] = claimToL1.mock.calls[0]! as unknown as [
    unknown,
    { toString(): string },
    {
      proverTip: bigint
      withdrawal: {
        tuple: unknown
        executorPayout?: { fee: bigint }
        release?: { latency?: { tip: bigint } }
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
    escrow.amount = parseUnits("120", 18)
    claimToL1.mockClear()
    BURNS.add.mockClear()
  })

  it("pays a DAI claim to its recipient through the MultiStepExecutor, with no swap fields", async () => {
    const record = await claimLinkToL1(deps(), "frag-direct", RECIPIENT, screener, vi.fn())

    expect(record.source).toBe("paylink")
    expect(record.phase).toBe("l2_mined")
    expect(record.swapOutput).toBeUndefined()
    // The fee is on the record, and the display amount is net of it. The burn tips no relayer.
    expect(record.relayerTip).toBeUndefined()
    expect(record.withdrawalFee).toBe(FEE.toString())
    expect(record.deployment?.executor).toBe(EXECUTOR.address)
    expect(record.proverTip).toBeUndefined()
    expect(record.amount).toBe(formatUnits(escrow.amount - FEE, 18))
    const { recipient, opts } = burnArgs()
    expect(recipient).toBe(RECIPIENT.toLowerCase())
    // The sdk builds the release request and the meta; the flow passes where the burn settles and
    // the offer its release rides.
    expect(opts).toEqual({
      proverTip: 0n,
      withdrawal: {
        tuple: SWAP_TUPLE,
        executorPayout: { deployment: expect.objectContaining({ executor: EXECUTOR }), fee: FEE },
        release: expect.objectContaining({ domain: portalDomain(PORTAL), latency: undefined }),
      },
    })
  })

  it("refuses a claim whose release the allowance cannot pay, before any record exists", async () => {
    allowance.spendable = 1n
    await expect(
      claimLinkToL1(deps(), "frag-spent", RECIPIENT, screener, vi.fn()),
    ).rejects.toMatchObject({ code: "sponsorship.allowanceExhausted" })
    expect(await withdrawals().all()).toHaveLength(0)
    expect(claimToL1).not.toHaveBeenCalled()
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

  it("pays the fee jar a faster claim's price, tips its release's prover, and nets it off the amount", async () => {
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
    // The portal tips no prover: the price rides the fee cut, and the release offers a latency tip.
    const { opts } = burnArgs()
    expect(opts.proverTip).toBe(0n)
    expect(opts.withdrawal.executorPayout?.fee).toBe(FEE + tip)
    expect(opts.withdrawal.release?.latency?.tip).toBeGreaterThan(0n)
    expect(record.proverTip).toBe(tip.toString())
    expect(record.amount).toBe(formatUnits(escrow.amount - FEE - tip, 18))
    expect(BURNS.add).toHaveBeenCalledTimes(1)
    expect(BURNS.add.mock.calls[0]![0]).toBeGreaterThan(0)
  })

  it("refuses a link the fee and the tip would consume, before any record exists", async () => {
    const tip = parseUnits("0.5", 18)
    escrow.amount = FEE + tip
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
    escrow.amount = parseUnits(String(LIMIT), 18)
    await claimLinkToL1(deps(), "frag-at-limit", RECIPIENT, screener, vi.fn())
    expect(claimToL1).toHaveBeenCalledTimes(1)
    await clearWithdrawals()

    escrow.amount = parseUnits(String(LIMIT), 18) + 1n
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

  it.each(["USDC", "USDT"] as const)(
    "burns a %s claim to the MultiStepExecutor, whose release converts it for the recipient",
    async (output) => {
      const amountOut = 100_000_000n
      const record = await claimLinkToL1(
        deps(),
        `frag-${output}`,
        RECIPIENT,
        screener,
        vi.fn(),
        undefined,
        output,
        { amountOut, decimals: 6 },
      )

      const { recipient, opts } = burnArgs()
      expect(recipient).toBe(EXECUTOR.address.toLowerCase())
      const minOut = stablecoinPayoutMinOut(amountOut)
      const payload = decodeMultiStepPayload(opts.withdrawal.multiStep!.operation.userPayload)
      expect(
        decodeSwappedExecutorPayout(payload, getAddress(SWAP_TUPLE.feeJar), escrow.amount),
      ).toEqual({ recipient: getAddress(RECIPIENT), output, minOut, fee: WITHDRAWAL_FEES.dai })
      expect(record).toMatchObject({
        recipient: RECIPIENT,
        amount: formatUnits(escrow.amount - WITHDRAWAL_FEES.dai, 18),
        withdrawalFee: WITHDRAWAL_FEES.dai.toString(),
        deployment: { executor: EXECUTOR.address },
        stablecoinPayout: { executor: EXECUTOR.address, output, minOut: minOut.toString() },
      })
    },
  )

  it("burns an ETH claim to the MultiStepExecutor, whose release swaps to ETH for the recipient", async () => {
    const record = await claimLinkToL1(
      deps(),
      "frag-swap",
      RECIPIENT,
      screener,
      vi.fn(),
      "Rainbow",
      "ETH",
      { amountOut: parseUnits("0.03", 18), decimals: 18 },
    )

    // The burn pays the executor; the link's destination stays on the record and in the route.
    const { recipient, opts } = burnArgs()
    expect(recipient).toBe(EXECUTOR.address.toLowerCase())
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
    // The fee jar takes its fee, and the release pays no tip out of the burn.
    expect(stored).toMatchObject({
      recipient: RECIPIENT,
      recipientAlias: "Rainbow",
      phase: "l2_mined",
      amount: formatUnits(escrow.amount - FEE, 18),
      swapOutput: "ETH",
      swapEstimatedOut: parseUnits("0.03", 18).toString(),
      executorSwap: {
        executor: EXECUTOR.address,
        minOut: parseUnits("0.0294", 18).toString(),
        wethAdapter: EXECUTOR.adapters.weth,
      },
    })
  })

  it.each([
    ["no prover tip", 0n],
    ["the prover tip the burn carries", parseUnits("0.5", 18)],
  ])(
    "refuses an ETH claim whose fee and %s leave nothing to swap, before any record exists",
    async (_, tip) => {
      escrow.amount = FEE + tip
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

describe("a claim of a link whose note names its own token", () => {
  const HISTORIC = {
    ...SWAP_TUPLE,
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
    noteRead.note = { amount: escrow.amount, tokenAddress: { toString: () => HISTORIC.l2Token } }
    vi.mocked(findHistoricTuple).mockResolvedValue(HISTORIC as never)
    sends.claimSponsoredPaylink.mockRejectedValueOnce(new WalletError("passkey.relatedOrigin"))
    const before = new Set(claimRecords().map((r) => r.operationId))
    await claimSponsoredLink(deps(), "frag-historic").catch(() => {})
    expect(sends.claimSponsoredPaylink).toHaveBeenCalledTimes(1)
    const [record] = claimRecords().filter((r) => !before.has(r.operationId))
    expect(record).toMatchObject({
      summary: `$${formatUnits(escrow.amount, 18)} paylink`,
      payload: { amountAtomic: escrow.amount.toString() },
    })
  })

  it.each([
    ["fails", () => Promise.reject(new Error("l1 down"))],
    ["never answers", () => new Promise<never>(() => {})],
  ])(
    "fails a claim whose token check %s, as a failure a later try may get past, before its budget runs out",
    async (_case, lookup) => {
      vi.useFakeTimers()
      noteRead.note = { amount: escrow.amount, tokenAddress: { toString: () => HISTORIC.l2Token } }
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
