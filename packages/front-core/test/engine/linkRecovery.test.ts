// @vitest-environment node
// The link codec's byte checks need one realm, which jsdom splits.
/**
 * A creator takes an unclaimed link back: a cancel inside its refund window, a reclaim once it
 * expires. A link spent before the refund lands, and a cancel whose window closed under it, refund
 * nothing and leave the link as it was.
 */
import { describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Grumpkin } from "@aztec-labs/foundation/crypto/grumpkin"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { encodePaylinkInline, type PaylinkParams, type TxHashCallback } from "@obsidion/sdk"
import {
  isPaylinkAlreadySpentRevert,
  PaylinkWindowClosedError,
} from "../../src/core/services/paylink/refundRevert"
import { openDatabase } from "../../src/engine/database"
import {
  recoverSponsoredLinkFlow,
  type LinkRecoveryDeps,
  type RecoveryOperation,
} from "../../src/engine/linkRecovery"
import { memoryBackend } from "../../src/engine/memoryBackend"
import { createOperations } from "../../src/engine/operations"
import { createPaylinks, linkIdFor } from "../../src/engine/paylinks"
import type { PaylinkRecord } from "../../src/engine/paylinkTransition"
import type { ProvingProgress } from "../../src/engine/prover"
import { memoryStore } from "../../src/engine/store"

const ME = "0x" + "11".repeat(32)
const REFUND = "0x" + "77".repeat(32)
const OP = "paylink-refund-1"
/** Cancellable until an hour in, claimable for a day. */
const MADE = 1_800_000_000
const WINDOW = { refundableUntil: MADE + 3_600, untilClaimable: MADE + 86_400 }
const SPONSOR = { fpcAddress: "0xfpc" }

const params: PaylinkParams = {
  secret: new Fr(7n),
  paylinkType: DEFAULT_CONTRACTS.paylinkDirect,
  classId: new Fr(2n),
  chainId: 31337,
  fallbackKeyHash: new Fr(3n),
  rollupVersion: 1,
  escrowTagSecret: Grumpkin.generator,
}
const fragment = encodePaylinkInline(params)

const link = {
  id: linkIdFor(params),
  timestamp: 1,
  txHash: "0xfund",
  amountAtomic: 25n,
  token: {
    symbol: "DAI",
    name: "Dai",
    address: "0xtoken",
    logo: "",
    amount: 25,
    decimals: 18,
    price: 1,
  },
  flavor: "direct",
  payToEmailSecret: params.secret.toString(),
  obsidionAccountAddress: ME,
  ...WINDOW,
} as PaylinkRecord

/** The proof the sdk submits: it reaches the submit boundary, or rejects before it. */
type Refund = (onTxHash: TxHashCallback) => Promise<string>
const submits: Refund = async (onTxHash) => {
  await onTxHash(REFUND, { expiresAtMs: 0 })
  return REFUND
}

/** The creator's refund at chain time `now`, over stores that hold the link and its operation. */
async function refundAt(now: number, refund: Refund = submits) {
  const db = openDatabase(memoryBackend()).scoped("ns.")
  const paylinks = createPaylinks({ db, transfers: { ready: Promise.resolve() } })
  const operations = createOperations({ db, now: () => Date.now() })
  await Promise.all([paylinks.ready, operations.ready])
  await paylinks.put(link)
  await operations.begin({ operationId: OP, flow: "paylink-reclaim", summary: "Paylink" })

  const proofs = vi.fn((_: PaylinkParams, __: unknown, opts?: { onTxHash?: TxHashCallback }) =>
    refund(opts!.onTxHash!),
  )
  const landed = vi.fn()
  const refunded = vi.fn()
  const deps = {
    wallet: {
      networkId: "0xNET",
      node: {
        getBlockData: async () => ({ header: { globalVariables: { timestamp: BigInt(now) } } }),
      },
    },
    account: { getAddress: () => ({ toString: () => ME }) },
    tokenService: {
      tokenAddressOrNull: undefined,
      fetchTokenInformation: async () => ({
        address: "0xtoken",
        name: "Dai",
        symbol: "DAI",
        decimals: 18,
      }),
    },
    contractService: {},
    teeSigner: {},
    links: { paylinks, operations, db },
    progress: memoryStore<ProvingProgress>({
      stages: {},
      waitingForLastSend: false,
      signing: { started: 0, ended: 0, failed: false },
    }).readonly,
    paylinks: () => ({ refundSponsoredPaylink: proofs }),
    sponsor: async () => SPONSOR,
    landed,
    historic: async () => undefined,
  } as unknown as LinkRecoveryDeps
  const op: RecoveryOperation = {
    operationId: OP,
    describe: () => {},
    transfer: async (transfer) => {
      await operations.apply(OP, { type: "transfer", transfer })
    },
  }
  const outcome = recoverSponsoredLinkFlow(op, deps, fragment, params, { onRefunded: refunded })
  const settled = await outcome.then(
    (txHash) => ({ txHash, error: undefined }),
    (error: unknown) => ({ txHash: undefined, error }),
  )
  return {
    ...settled,
    proofs,
    landed,
    refunded,
    link: await paylinks.get(link.id),
    operation: await operations.get(OP),
  }
}

describe("recoverSponsoredLinkFlow", () => {
  it("cancels a link inside its refund window, and the link and operation carry the refund", async () => {
    const out = await refundAt(MADE + 60)
    expect(out.error).toBeUndefined()
    expect(out.txHash).toBe(REFUND)
    expect(out.proofs).toHaveBeenCalledWith(params, SPONSOR, expect.anything())
    expect(out.link).toMatchObject({ isRefunded: true, refundTxHash: REFUND, refundKind: "cancel" })
    expect(out.operation).toMatchObject({ state: "sent", txHash: REFUND, kind: "paylink-refund" })
    expect(out.landed).toHaveBeenCalledWith(SPONSOR)
    expect(out.refunded).toHaveBeenCalledWith(25)
  })

  it("reclaims a link once it expires", async () => {
    const out = await refundAt(WINDOW.untilClaimable + 1)
    expect(out.txHash).toBe(REFUND)
    expect(out.link).toMatchObject({
      isRefunded: true,
      refundTxHash: REFUND,
      refundKind: "reclaim",
    })
    expect(out.refunded).toHaveBeenCalledWith(25)
  })

  it("surfaces the spent-note revert of a link claimed first, and refunds nothing", async () => {
    const out = await refundAt(MADE + 60, async () => {
      throw new Error("Existing nullifier")
    })
    expect(isPaylinkAlreadySpentRevert(out.error)).toBe(true)
    expect(out.link?.isRefunded).toBeFalsy()
    expect(out.link?.refundTxHash).toBeUndefined()
    expect(out.operation?.txHash).toBeUndefined()
    expect(out.landed).not.toHaveBeenCalled()
    expect(out.refunded).not.toHaveBeenCalled()
  })

  it("refuses a cancel whose window closed under the offer, before anything is proven", async () => {
    const out = await refundAt(WINDOW.refundableUntil - 1)
    expect(out.error).toBeInstanceOf(PaylinkWindowClosedError)
    expect(out.proofs).not.toHaveBeenCalled()
    expect(out.link).toMatchObject({ refundableUntil: WINDOW.refundableUntil })
    expect(out.link?.refundKind).toBeUndefined()
    expect(out.operation?.kind).toBeUndefined()
    expect(out.refunded).not.toHaveBeenCalled()
  })
})
