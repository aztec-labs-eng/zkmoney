import type { Address, Hex } from "viem"
import type {
  BridgeInProvider,
  BridgeInRecord,
  BridgeInStatus,
} from "../core/services/crossChain/types"
import { logger } from "../utils/logger"
import { isBridgeInPending, type BridgeIns } from "./bridgeIns"
import { task, within, type Task } from "./runtime"

/** A mined transaction on the origin chain. */
export interface OriginTx {
  hash: Hex
  to: Address | null
  input: Hex
}

/** Reads on a bridge-in's origin chain. Each throws when its read fails. */
export interface OriginChain {
  /** The call's receipt; undefined while the chain has none. */
  receipt(chainId: number, hash: Hex): Promise<"success" | "reverted" | undefined>
  /** The call's nonce; undefined while the RPC has not seen it. */
  nonce(chainId: number, hash: Hex): Promise<number | undefined>
  /** The latest block's number, and its timestamp in ms. */
  head(chainId: number): Promise<{ number: bigint; time: number }>
  /** How many transactions `from` has mined by `block`, or by the latest one. */
  minedCount(chainId: number, from: Address, block?: bigint): Promise<number>
  /** The transaction `from` mined with `nonce` in `block`. */
  minedIn(
    chainId: number,
    block: bigint,
    from: Address,
    nonce: number,
  ): Promise<OriginTx | undefined>
  /** An ERC-20's symbol and decimals. */
  token(chainId: number, address: Address): Promise<{ symbol: string; decimals: number }>
}

export interface BridgeInReadDeps {
  provider: BridgeInProvider
  origin: OriginChain
}

/** A read's status, and the record as now known: its nonce learned, or moved to a resend's hash. */
export interface BridgeInRead {
  record: BridgeInRecord
  status: BridgeInStatus
}

const PENDING: BridgeInStatus = { status: "pending" }
const FAILED: BridgeInStatus = { status: "failed" }
const same = (a: string | null | undefined, b: string) => a?.toLowerCase() === b.toLowerCase()
/** How many nonces past a missed hint a resend is looked for. */
const HINT_REACH = 4

/**
 * A pending bridge-in's status now. The provider's word comes first. With none, it failed when:
 * - its origin call reverted;
 * - another call took its nonce;
 * - its quote expired on the origin chain's clock, the RPC does not know its hash, and nothing
 *   mined at its nonce: the call reverts once mined after expiry, so nothing can leave.
 * A resend of the same call, at its nonce or within a few past a send-time hint, takes the record
 * to its hash. Throws when a read fails.
 */
export async function readBridgeIn(
  record: BridgeInRecord,
  deps: BridgeInReadDeps,
): Promise<BridgeInRead> {
  const { provider, origin } = deps
  const { originChainId: chainId, originTxHash: hash, depositor, call } = record
  const reported = await provider.status(chainId, hash)
  if (reported) return { record, status: reported }
  const receipt = await origin.receipt(chainId, hash)
  if (receipt === "reverted") return { record, status: FAILED }
  if (receipt === "success" || !call) return { record, status: PENDING }
  const seen = record.nonce === undefined ? await origin.nonce(chainId, hash) : undefined
  const nonce = record.nonce ?? seen
  const known = nonce === undefined || nonce === record.nonce ? record : { ...record, nonce }
  const at = nonce ?? record.nonceHint
  if (at === undefined) return { record: known, status: PENDING }
  const head = await origin.head(chainId)
  const expired = record.quoteExpiresAt !== undefined && head.time > record.quoteExpiresAt
  const unseen = async () =>
    (record.nonce === undefined ? seen : await origin.nonce(chainId, hash)) === undefined
  const mined = await origin.minedCount(chainId, depositor, head.number)
  if (mined <= at) return { record: known, status: expired && (await unseen()) ? FAILED : PENDING }
  const resends = (tx: OriginTx) => same(tx.to, call.to) && same(tx.input, call.data)
  const follow = (tx: OriginTx, taken: number) => {
    const resent = unhinted(known)
    resent.originTxHash = tx.hash
    resent.nonce = taken
    resent.replacedHashes = [...(record.replacedHashes ?? []), hash]
    return readBridgeIn(resent, deps)
  }
  const used = await minedAt(origin, chainId, depositor, at, head.number)
  // Ours, its receipt not yet served.
  if (!used || same(used.hash, hash)) return { record: known, status: PENDING }
  if (resends(used)) return follow(used, at)
  if (nonce !== undefined) return { record: known, status: FAILED }
  // The hint named another call's nonce; a resend of ours may sit just past it.
  for (let n = at + 1; n <= Math.min(at + HINT_REACH, mined - 1); n++) {
    const tx = await minedAt(origin, chainId, depositor, n, head.number)
    if (tx && resends(tx)) return follow(tx, n)
  }
  if (expired && (await unseen())) return { record: known, status: FAILED }
  // With no expiry to end the search, the hint is dropped.
  return { record: record.quoteExpiresAt === undefined ? unhinted(known) : known, status: PENDING }
}

function unhinted(record: BridgeInRecord): BridgeInRecord {
  const next = { ...record }
  delete next.nonceHint
  return next
}

/**
 * The transaction `from` mined with `nonce`, which its count at `head` has passed: found in the
 * first block whose count passed it, searched back from `head`.
 */
async function minedAt(
  origin: OriginChain,
  chainId: number,
  from: Address,
  nonce: number,
  head: bigint,
): Promise<OriginTx | undefined> {
  const passed = async (block: bigint) => (await origin.minedCount(chainId, from, block)) > nonce
  let hi = head
  let lo = -1n
  for (let step = 1n; hi - step >= 0n; step *= 2n) {
    if (!(await passed(hi - step))) {
      lo = hi - step
      break
    }
    hi -= step
  }
  while (hi - lo > 1n) {
    const mid = (lo + hi) / 2n
    if (await passed(mid)) hi = mid
    else lo = mid
  }
  return origin.minedIn(chainId, hi, from, nonce)
}

export interface BridgeInTrackerDeps {
  store: BridgeIns
  /** The profile's bridge provider; undefined where this build has none. */
  provider(): BridgeInProvider | undefined
  origin: OriginChain
  now?: () => number
}

/**
 * Reads every pending bridge-in every 10 s, and every minute while hidden: a bridge fills or comes
 * back with nobody watching. A read that fails leaves its record pending; a pass where every read
 * failed backs off.
 */
export function bridgeInTracker({
  store,
  provider,
  origin,
  now = Date.now,
}: BridgeInTrackerDeps): Task {
  return task("bridgeInTracker", {
    needs: {},
    every: 10_000,
    whenHidden: 60_000,
    backoff: { baseMs: 10_000, maxMs: 300_000 },
    async run({ signal }) {
      const pending = (await within(store.all(), "bridge-ins", { signal })).filter(
        isBridgeInPending,
      )
      if (!pending.length) return
      const bridge = provider()
      if (!bridge) return
      const reads = await within(
        Promise.allSettled(
          pending.map(async (record) => {
            const read = await readBridgeIn(record, { provider: bridge, origin })
            if (read.record !== record) await store.revise(record.originTxHash, read.record)
            await store.report(read.record.originTxHash, read.status, now())
          }),
        ),
        "bridge-in pass",
        { signal },
      )
      const failed = reads.filter((r): r is PromiseRejectedResult => r.status === "rejected")
      for (const { reason } of failed) logger.warn("[bridgeInTracker] status read failed:", reason)
      if (failed.length === reads.length) throw failed[0].reason
    },
  })
}
