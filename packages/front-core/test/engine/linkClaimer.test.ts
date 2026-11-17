// @vitest-environment node
// The link codec's byte checks need one realm, which jsdom splits.
/**
 * A recipient claims a paylink into their account: the claim's operation holds the hash before the
 * node takes it, and the creator's own link on this device turns claimed. A link another claim spent,
 * or whose window has closed, fails in terms its screen words. A claim the app never finished leaves
 * the link claimable for the next try.
 */
import { describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Grumpkin } from "@aztec-labs/foundation/crypto/grumpkin"
import { DEFAULT_CONTRACTS, Network } from "@obsidion/core/constants"
import {
  encodePaylinkInline,
  type ClaimSponsorContext,
  type PaylinkParams,
  type TxHashCallback,
} from "@obsidion/sdk"
import { openDatabase } from "../../src/engine/database"
import { WalletError } from "../../src/engine/errors"
import {
  chooseClaimRail,
  claimFailure,
  createLinkClaimer,
  type ClaimOperation,
  type LinkClaimerDeps,
} from "../../src/engine/linkClaimer"
import { memoryBackend } from "../../src/engine/memoryBackend"
import { createOperations } from "../../src/engine/operations"
import { createPaylinks, linkIdFor } from "../../src/engine/paylinks"
import type { PaylinkRecord } from "../../src/engine/paylinkTransition"
import type { ProvingProgress } from "../../src/engine/prover"
import { memoryStore } from "../../src/engine/store"

const ME = "0x" + "11".repeat(32)
const CLAIM = "0x" + "c1".repeat(32)
const OP = "paylink-claim-1"
const AMOUNT = 25_000_000n
const CLAIMED_AT = 1_800_000_000_000
const SPONSOR = { fpcAddress: "0xfpc", railId: "rail" }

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

/** The link this account made, which its own claim turns claimed. */
const ownLink = {
  id: linkIdFor(params),
  timestamp: 1,
  txHash: "0xfund",
  amountAtomic: AMOUNT,
  token: {
    symbol: "DAI",
    name: "Dai",
    address: "0xtoken",
    logo: "",
    amount: 25,
    decimals: 6,
    price: 1,
  },
  flavor: "direct",
  payToEmailSecret: params.secret.toString(),
  obsidionAccountAddress: ME,
} as PaylinkRecord

/** The proof the sdk sends: it reaches the node, or rejects before it. */
type Proof = (onTxHash: TxHashCallback) => Promise<string>
const sends: Proof = async (onTxHash) => {
  await onTxHash(CLAIM, { expiresAtMs: 0 })
  return CLAIM
}
const reverts =
  (message: string): Proof =>
  async () => {
    throw new Error(message)
  }

type Device = Awaited<ReturnType<typeof device>>

/** A device's stores over `entries`: the same entries are the same device after a restart. */
async function device(entries = new Map<string, string>()) {
  const db = openDatabase(memoryBackend(entries)).scoped("ns.")
  const paylinks = createPaylinks({ db, transfers: { ready: Promise.resolve() } })
  const operations = createOperations({ db, now: () => CLAIMED_AT })
  await Promise.all([paylinks.ready, operations.ready])
  return { db, paylinks, operations }
}

/** The claim of the link as `operationId` on `stores`, with `proof` standing in for the sdk's. */
async function claimOn(
  stores: Device,
  {
    operationId = OP,
    proof = sends,
    gate,
  }: { operationId?: string; proof?: Proof; gate?: () => Promise<void> } = {},
) {
  const { paylinks, operations, db } = stores
  await operations.begin({ operationId, flow: "paylink-claim", summary: "Paylink" })
  const syncNote = vi.fn(async () => ({ amount: AMOUNT }))
  const claimSponsoredPaylink = vi.fn(
    (_: PaylinkParams, __: unknown, opts?: { onTxHash?: TxHashCallback }) => proof(opts!.onTxHash!),
  )
  const sponsor = vi.fn(async () => ({ sponsor: SPONSOR, voucherRail: undefined }))
  const landed = vi.fn()
  const claimed = vi.fn()
  const stages: string[] = []
  const deps = {
    wallet: { networkId: "0xNET", node: { getTxReceipt: async () => undefined } },
    account: { getAddress: () => ({ toString: () => ME }) },
    tokenService: {
      fetchTokenInformation: async () => ({
        address: "0xtoken",
        name: "Dai",
        symbol: "DAI",
        decimals: 6,
      }),
    },
    contractService: {},
    paylinks: { sync_note: syncNote, claimSponsoredPaylink },
    sponsor,
    landed,
    links: { paylinks, operations, db },
    progress: memoryStore<ProvingProgress>({
      stages: {},
      waitingForLastSend: false,
      signing: { started: 0, ended: 0, failed: false },
    }).readonly,
    network: Network.SANDBOX,
    now: () => CLAIMED_AT,
    gate,
  } as unknown as LinkClaimerDeps
  const op: ClaimOperation = {
    operationId,
    describe: () => {},
    transfer: async (transfer) => {
      await operations.apply(operationId, { type: "transfer", transfer })
    },
  }
  const outcome = createLinkClaimer(deps).claim(op, fragment, {
    onStage: (stage) => stages.push(stage),
    onClaimed: claimed,
  })
  return { outcome, syncNote, claimSponsoredPaylink, sponsor, landed, claimed, stages }
}

/** The claim's result once it settles, beside what the device then holds. */
async function settle(stores: Device, run: Awaited<ReturnType<typeof claimOn>>, operationId = OP) {
  const settled = await run.outcome.then(
    (txHash) => ({ txHash, error: undefined }),
    (error: unknown) => ({ txHash: undefined, error }),
  )
  return {
    ...settled,
    link: await stores.paylinks.get(ownLink.id),
    operation: await stores.operations.get(operationId),
  }
}

describe("createLinkClaimer", () => {
  it("claims a link: the operation holds the hash and amount, and the creator's own link turns claimed", async () => {
    const stores = await device()
    await stores.paylinks.put(ownLink)
    const run = await claimOn(stores)
    const out = await settle(stores, run)

    expect(out.error).toBeUndefined()
    expect(out.txHash).toBe(CLAIM)
    expect(run.claimSponsoredPaylink).toHaveBeenCalledWith(
      params,
      SPONSOR,
      expect.objectContaining({ operationId: OP }),
    )
    expect(out.operation).toMatchObject({
      state: "sent",
      txHash: CLAIM,
      kind: "paylink-claim",
      payload: { amountAtomic: String(AMOUNT), flavor: "direct", linkId: ownLink.id },
    })
    expect(out.link).toMatchObject({ isClaimed: true, claimedBy: "self", claimedAt: CLAIMED_AT })
    expect(run.landed).toHaveBeenCalledWith(SPONSOR)
    expect(run.claimed).toHaveBeenCalledWith(params, AMOUNT)
    expect(run.stages).toEqual(["proving", "submitting"])
  })

  it("fails as claimed when another claim or the refund spent the link first, and marks nothing", async () => {
    const stores = await device()
    await stores.paylinks.put(ownLink)
    const run = await claimOn(stores, {
      proof: reverts("Transaction reverted: Existing nullifier"),
    })
    const out = await settle(stores, run)

    expect(claimFailure(out.error)).toBe("claimed")
    expect(out.operation).not.toHaveProperty("txHash")
    expect(out.link).not.toHaveProperty("isClaimed")
    expect(run.landed).not.toHaveBeenCalled()
    expect(run.claimed).not.toHaveBeenCalled()
  })

  it("fails as window closed when the claim expired at the window's end", async () => {
    const stores = await device()
    const run = await claimOn(stores, { proof: reverts("Invalid expiration timestamp") })
    const out = await settle(stores, run)

    expect(claimFailure(out.error)).toBe("windowClosed")
    expect(out.operation).not.toHaveProperty("txHash")
    expect(run.claimed).not.toHaveBeenCalled()
  })

  it("fails as not claimable yet while the window has not opened", async () => {
    const stores = await device()
    const run = await claimOn(stores, { proof: reverts("Assertion failed: window not open") })
    const out = await settle(stores, run)

    expect(claimFailure(out.error)).toBe("notClaimableYet")
    expect(run.claimed).not.toHaveBeenCalled()
  })

  it("names no failure for an error that is not the link's", () => {
    expect(claimFailure(new Error("fee payer out of funds"))).toBeUndefined()
  })

  it("leaves the link claimable when the app dies mid-proof, and the next try claims it", async () => {
    const entries = new Map<string, string>()
    const before = await device(entries)
    await before.paylinks.put(ownLink)
    const proving = Promise.withResolvers<void>()
    const dying = await claimOn(before, {
      proof: () => {
        proving.resolve()
        return new Promise<string>(() => {})
      },
    })
    await proving.promise

    expect(await before.operations.get(OP)).not.toHaveProperty("txHash")
    expect(await before.paylinks.get(ownLink.id)).not.toHaveProperty("isClaimed")
    expect(dying.landed).not.toHaveBeenCalled()

    const after = await device(entries)
    const retry = await claimOn(after, { operationId: "paylink-claim-2" })
    const out = await settle(after, retry, "paylink-claim-2")

    expect(out.txHash).toBe(CLAIM)
    expect(out.operation).toMatchObject({ state: "sent", txHash: CLAIM })
    expect(out.link).toMatchObject({ isClaimed: true, claimedBy: "self", claimedAt: CLAIMED_AT })
  })

  it("refuses before it reads or proves anything when the gate refuses", async () => {
    const stores = await device()
    const refusal = new WalletError("unknown", "the account must upgrade")
    const run = await claimOn(stores, {
      gate: async () => {
        throw refusal
      },
    })
    const out = await settle(stores, run)

    expect(out.error).toBe(refusal)
    expect(run.syncNote).not.toHaveBeenCalled()
    expect(run.sponsor).not.toHaveBeenCalled()
    expect(run.claimSponsoredPaylink).not.toHaveBeenCalled()
    expect(out.operation).not.toHaveProperty("kind")
  })

  it("refuses an email-locked link without its claimer-bound proof before it reads the note", async () => {
    const stores = await device()
    const syncNote = vi.fn()
    const claimer = createLinkClaimer({
      paylinks: { sync_note: syncNote },
      links: stores,
    } as unknown as LinkClaimerDeps)
    const op: ClaimOperation = { operationId: OP, describe: () => {}, transfer: async () => {} }
    const email = encodePaylinkInline({ ...params, paylinkType: DEFAULT_CONTRACTS.paylinkEmail })

    await expect(claimer.claim(op, email)).rejects.toBeInstanceOf(WalletError)
    expect(syncNote).not.toHaveBeenCalled()
  })
})

describe("chooseClaimRail", () => {
  const REGISTERED = SPONSOR as unknown as ClaimSponsorContext
  const VOUCHER = { fpcAddress: "0xvoucher", railId: "voucher" } as unknown as ClaimSponsorContext

  it("rides the registered rail first, and the link's voucher only when the account cannot ride it", async () => {
    const refused = new WalletError("sponsorship.paused")
    const cannotRide = async (): Promise<ClaimSponsorContext> => {
      throw refused
    }
    const voucher = vi.fn(async () => VOUCHER)

    expect(
      await chooseClaimRail({ registered: async () => REGISTERED, voucher }, params, false),
    ).toEqual({ sponsor: REGISTERED, voucherRail: undefined })
    expect(voucher).not.toHaveBeenCalled()
    expect(await chooseClaimRail({ registered: cannotRide, voucher }, params, false)).toEqual({
      sponsor: VOUCHER,
      voucherRail: VOUCHER,
    })
    expect(voucher).toHaveBeenCalledWith(params)
    await expect(
      chooseClaimRail({ registered: cannotRide, voucher: async () => undefined }, params, false),
    ).rejects.toBe(refused)
  })

  it("pays a claim that funds the registration with the voucher alone, and refuses once it is spent", async () => {
    const registered = vi.fn(async () => REGISTERED)
    const unreadable = new WalletError("paylink.voucherUnread")

    expect(
      await chooseClaimRail({ registered, voucher: async () => VOUCHER }, params, true),
    ).toEqual({
      sponsor: VOUCHER,
      voucherRail: VOUCHER,
    })
    await expect(
      chooseClaimRail({ registered, voucher: async () => undefined }, params, true),
    ).rejects.toMatchObject({ code: "paylink.voucherSpent" })
    await expect(
      chooseClaimRail(
        {
          registered,
          voucher: async () => {
            throw unreadable
          },
        },
        params,
        true,
      ),
    ).rejects.toBe(unreadable)
    expect(registered).not.toHaveBeenCalled()
  })
})
