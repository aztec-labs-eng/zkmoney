// @vitest-environment node
// The release request hashes its selectors in one realm, which jsdom splits.
/**
 * A burn's release, as the withdraw rail requests it: the offer its batch carries, what a faster
 * withdrawal pays and to whom, the request its record keeps, and what refuses a burn before its
 * record exists. The session, its withdrawals, the burn sequence and the sdk's route builders are
 * real. The chain reads, the node, the L1 client, the token service and the wallet are fakes.
 */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { WITHDRAWAL_FEES } from "@obsidion/core/constants"
import { fixed, withdrawalAmounts, type AddressScreener } from "@obsidion/front-core"
import { decodeMultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import {
  decodeExecutorSwap,
  priceLatencyTip,
  type ClaimSponsorContext,
  type RequestedRelay,
  type WithdrawalOptions,
} from "@obsidion/sdk"
import {
  submitSponsoredWithdrawal,
  type SwapCommit,
} from "@obsidion/wallet-features/flows/withdraw/withdrawGateway"
import { getAddress, parseUnits, type Hex } from "viem"
import { afterEach, describe, expect, it } from "vitest"
import { pageSessionDeps } from "../../../src/app/sessionDeps"
import { activeNamespace, switchSession } from "../../../src/session/session"
import { EXECUTOR, EXECUTOR_TUPLE } from "../../support/executor"
import { fakeReads } from "../../support/fakeReads"
import { closeTestSession, testCore, testPage } from "../../support/page"
import { openTestSession } from "../../support/session"
import { sendLikeTheWallet, type WalletSendOptions } from "../../support/submitBoundary"
import { allowanceReads, l1Reads, relaySponsor } from "../../support/relayBatches"
import { OXIDE_WITHDRAWER, portalDomain, releaseL1, releaseNode } from "../../support/releaseReads"

const PORTAL = getAddress(`0x${"70".repeat(20)}`)
const RECIPIENT = getAddress(`0x${"dd".repeat(20)}`)
/** The wallet's Oxide account, as the fake account factory predicts it. */
const ACCOUNT = getAddress(`0x${"ac".repeat(20)}`)
const L2_TX = `0x${"0a".repeat(32)}` as Hex
const USER = AztecAddress.fromStringUnsafe(`0x${"1b".repeat(32)}`)
const MASTER_SECRET = { toString: () => `0x${"11".repeat(32)}` }
const FEE = WITHDRAWAL_FEES.dai!
const D120 = parseUnits("120", 18)
/** What a faster withdrawal costs in these tests, in DAI. */
const PRICE = parseUnits("2", 18)
const SWAP_COMMIT: SwapCommit = { amountOut: parseUnits("0.05", 18), decimals: 18 }
const TUPLE = {
  ...EXECUTOR_TUPLE,
  portal: PORTAL,
  l2Token: `0x${"2a".repeat(32)}`,
  accountFactory: `0x${"af".repeat(20)}`,
  oxideWithdrawer: OXIDE_WITHDRAWER,
}
/** The rail that pays each burn's batch and its release request, a faster one's latency tip included. */
const SPONSOR = relaySponsor({ maxLatencyTip: 400n * 10n ** 18n })
/** The node's clock, which dates a release request. */
const CHAIN_NOW = 2_000_000_000
/** Where a faster burn lands: its checkpoint, and a standard proof 45 minutes after the node's clock. */
const FASTER = { checkpointIndex: 3, standardAt: CHAIN_NOW + 2_700 }
/** What the rail has left to pay a batch. */
const allowance = { spendable: SPONSOR.allowance }
const CLEARS: AddressScreener = { screen: async () => ({ compliant: true }) }

/** What a test's page has in place of the defaults. */
interface Over {
  /** The rail the page's sponsor reads answer. */
  sponsor?: ClaimSponsorContext
  /** Fields of the deployment the burn leaves. */
  tuple?: Partial<typeof TUPLE>
  /** What the wallet hands the burn's hash callback beside its expiry. */
  tx?: { finalizationRequests: Hex[]; relays: RequestedRelay[] }
}

/** A burn the node took: who it pays, and how the token service was asked to settle it. */
interface Burn {
  pays: string
  proverTip: bigint
  withdrawal: WithdrawalOptions
}

/** A signed-in session on a page whose deployment releases through aztec-relay. */
function open(over: Over = {}) {
  allowance.spendable = SPONSOR.allowance
  const sent: Burn[] = []
  const token = {
    fetchTokenInformation: async () => ({ symbol: "oxDAI", decimals: 18 }),
    exitToL1PrivateSponsored: async (
      l1Recipient: { toString(): string },
      amount: string,
      _sponsor: unknown,
      options: WalletSendOptions & { proverTip?: bigint; withdrawal: WithdrawalOptions },
    ) => {
      const { onTxHash } = options
      const stamped = {
        ...options,
        onTxHash: (txHash: string, tx: { expiresAtMs: number }) =>
          onTxHash?.(txHash, { ...tx, ...over.tx }) ?? Promise.resolve(),
      }
      await sendLikeTheWallet(stamped, L2_TX, () => {
        sent.push({
          pays: getAddress(l1Recipient.toString()),
          proverTip: options.proverTip ?? 0n,
          withdrawal: options.withdrawal,
        })
      })
      return { txHash: L2_TX, blockNumber: 42, amount: BigInt(amount) }
    },
  }
  const page = testPage({ getSecretKey: async () => MASTER_SECRET })
  Object.assign(
    page.chain,
    fakeReads({
      oxideTuple: () => ({ ...TUPLE, ...over.tuple }),
      currentTxAmountCap: () => 10n * D120,
      tokenMetadata: () => ({ symbol: "DAI", decimals: 18 }),
      portalDomain: () => portalDomain(PORTAL),
      multiStepExecutor: async () => EXECUTOR,
      withdrawalRails: () => null,
      ...l1Reads(releaseL1(ACCOUNT)),
    }),
  )
  Object.assign(page, {
    speedupEstimator: fixed("speedupEstimator", { estimate: async () => FASTER }),
    sponsors: { ...page.sponsors, context: async () => over.sponsor ?? SPONSOR },
  })
  void switchSession(activeNamespace(testCore().device), pageSessionDeps(page))
  const node = releaseNode({ getTxReceipt: async () => ({ blockNumber: 42 }) })
  const session = openTestSession({
    wallet: {
      networkId: "0xnet",
      node,
      pxe: {},
      advance: async () => {},
      ...allowanceReads(() => allowance.spendable),
    },
    account: { getAddress: () => USER },
    contractService: {},
    token,
  })
  const deps = { screener: CLEARS, session } as unknown as Parameters<
    typeof submitSponsoredWithdrawal
  >[0]
  return {
    session,
    sent,
    /** Burns `D120` for `RECIPIENT`, as `asset`, at `price` for a faster withdrawal. */
    withdraw: (price = 0n, asset: "DAI" | "ETH" = "DAI") =>
      submitSponsoredWithdrawal(
        deps,
        RECIPIENT,
        D120,
        () => {},
        undefined,
        asset,
        asset === "ETH" ? SWAP_COMMIT : undefined,
        price,
      ),
    /** The node took no burn, and no withdrawal is on record. */
    async expectNothingSent() {
      expect(sent).toEqual([])
      expect(await session.withdrawals.all()).toEqual([])
    },
  }
}

afterEach(closeTestSession)

describe("a burn's release request", () => {
  it("offers the L1 fees and chain time read now, on its portal's domain, at no latency tip", async () => {
    const { sent, withdraw } = open()

    await withdraw()

    const { release } = sent[0]!.withdrawal
    expect(release.domain).toEqual(portalDomain(PORTAL))
    expect(release.quote.chainNow).toBe(BigInt(CHAIN_NOW))
    expect(release.latency).toBeUndefined()
  })

  it("is saved on the record with the burn's hash, as its first attempt", async () => {
    const requestId = `0x${"5e".repeat(32)}` as Hex
    const finalizationRequest = `0x${"f1".repeat(40)}` as Hex
    const { session, withdraw } = open({
      tx: {
        finalizationRequests: [finalizationRequest],
        relays: [{ requestId, deadline: BigInt(CHAIN_NOW + 85_800), maxCost: 7n }],
      },
    })

    const record = await withdraw()

    expect(await session.withdrawals.get(record.localId)).toMatchObject({
      l2TxHash: L2_TX,
      finalizationRequest,
      relay: { requestId, deadline: CHAIN_NOW + 85_800, attempt: 0 },
    })
  })

  it.each<[string, Over, bigint, string]>([
    ["an allowance that cannot pay it", {}, 1n, "sponsorship.allowanceExhausted"],
    [
      "a deployment that names no release contract",
      { tuple: { oxideWithdrawer: "" as never } },
      SPONSOR.allowance,
      "config.invalid",
    ],
  ])(
    "refuses %s before a record exists or anything is signed",
    async (_name, over, spendable, code) => {
      const { withdraw, expectNothingSent } = open(over)
      allowance.spendable = spendable

      await expect(withdraw()).rejects.toMatchObject({ code })
      await expectNothingSent()
    },
  )
})

describe("a faster withdrawal", () => {
  it("pays its price to the fee jar with the fee, tips the portal nothing, and offers the prover a latency tip", async () => {
    const { sent, withdraw } = open()

    const record = await withdraw(PRICE)

    const [burn] = sent
    expect(burn!.proverTip).toBe(0n)
    const { executorPayout, release } = burn!.withdrawal
    expect(executorPayout!.fee).toBe(FEE + PRICE)
    expect(release.latency).toEqual({
      tip: priceLatencyTip(release.quote.inputs, BigInt(FASTER.checkpointIndex)),
      // A minute ahead of the standard proof: a proof that comes anyway earns nothing.
      deadline: BigInt(FASTER.standardAt - 60),
    })
    expect(release.latency!.tip).toBeGreaterThan(0n)
    // The record keeps the fee and the price apart, and the recipient is left with neither.
    expect(record).toMatchObject({ withdrawalFee: FEE.toString(), proverTip: PRICE.toString() })
    expect(withdrawalAmounts(record).netAtomic).toBe(D120 - PRICE - FEE)
  })

  it("burns a standard withdrawal at the fee alone, with no price on its record", async () => {
    const { sent, withdraw } = open()

    const record = await withdraw()

    expect(sent[0]!.withdrawal.executorPayout!.fee).toBe(FEE)
    expect(record.proverTip).toBeUndefined()
    expect(withdrawalAmounts(record).netAtomic).toBe(D120 - FEE)
  })

  it("pays a swap's price in the route's fee, with no tip to the portal or a relayer", async () => {
    const { sent, withdraw } = open()

    const record = await withdraw(PRICE, "ETH")

    const { multiStep, release } = sent[0]!.withdrawal
    expect(sent[0]!.proverTip).toBe(0n)
    expect(multiStep!.operation.proverTip).toBe(0n)
    const payload = decodeMultiStepPayload(multiStep!.operation.userPayload)
    expect(payload.relayerTip).toBe(0n)
    expect(decodeExecutorSwap(payload)?.fee).toBe(FEE + PRICE)
    expect(release.latency?.deadline).toBe(BigInt(FASTER.standardAt - 60))
    expect(record).toMatchObject({ withdrawalFee: FEE.toString(), proverTip: PRICE.toString() })
  })

  it("refuses a price that leaves the swap nothing, before a record exists", async () => {
    const { withdraw, expectNothingSent } = open()

    await expect(withdraw(D120 - FEE, "ETH")).rejects.toThrow(/must be below amount/)
    await expectNothingSent()
  })

  it("refuses a latency tip the rail does not take, before a record exists", async () => {
    const { withdraw, expectNothingSent } = open({ sponsor: { ...SPONSOR, maxLatencyTip: 0n } })

    await expect(withdraw(PRICE)).rejects.toMatchObject({ code: "sponsorship.feesTooHigh" })
    await expectNothingSent()
  })
})
