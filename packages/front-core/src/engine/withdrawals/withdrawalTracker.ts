/**
 * The withdrawal tracker: drives a withdrawal record through its phases by WATCHING chain, not by
 * talking to a relayer. oxide's relayer finalizes L2→L1 withdrawals headlessly (no status
 * endpoint), so the client only observes:
 *
 *   submitting → l2_mined → awaiting_proven → finalizing_l1 → done
 *                                                           → recovered (the stablecoin executor's `Recovered` in the
 *                                                             release: its recovery account took the withdrawal)
 *
 * A swap-on-withdraw has one more leg: the release funds a counterfactual escrow and a relayer
 * runs the swap. The relayer is headless here too (it drops an operation whose `deployAndExecute` keeps
 * reverting and says nothing), so the tracker watches the escrow through the injected
 * `SwapEscrowReader`:
 *
 *   finalizing_l1 → swapping → done            (the escrow's first run after the release: its log)
 *                 → swapping → recoverable       (funded, and `deployAndExecute` reverts: the route cannot deliver)
 *                            → recovered         (the user's recoverERC20 before any run: the escrow's recovery log)
 *
 * A bridge-out's escrow run deposits to the bridge, so it waits once more, on the bridge's report:
 *
 *   swapping → bridging → done                 (filled on the other chain)
 *                       → recoverable          (the bridge refunded the escrow its input token)
 *                                  → recovered (the user's recoverERC20 emptied it)
 *                       → swapping             (a run an earlier build kept, with no run after the release)
 *
 * The flow (`runBurn`) writes the pre-mine `submitting` row, submits the burn, marks it mined and
 * wakes the tracker. The stamp of the burn's hash binds each message to its `withdrawalId`. Each
 * pass reads chain for every record past submit:
 *   - derive + stamp the `withdrawalId` of a burn's one message that its send left unbound (needs
 *     the burn's tx effect, which lags mining by a moment — a missing effect is retryable, never
 *     a failure),
 *   - poll `node.getTxReceipt` until the burn is proven-or-later (`isAtLeastProven`),
 *   - poll the injected `WithdrawalFinalizationReader` for whether each message is spent, all in one
 *     read (`readSpent`) — the authoritative L1 release signal — until all are released, then
 *     best-effort resolve each L1 tx hash for the explorer link,
 *   - on a swap record, poll the escrow's DAI balance and code, and simulate `deployAndExecute`
 *     while it stays funded.
 *
 * `failed` is reachable from a pre-mine local error (owned by the flow),
 * from a sent burn whose receipt says it failed and can no longer land (`droppedMayLand`),
 * or from a reorg-dropped burn (a `demoted` event
 * with `droppedBurn`, owned by the reorg layer). A post-mine stall (relayer not running, dry subsidy reserve,
 * gas spike) surfaces as the derived, non-terminal `delayed` presentation (see
 * `isWithdrawalDelayed`) — never a false failure notification. Every write
 * here carries the record's `reorgEpoch`, so a demote racing a pass fences
 * the pass's stale write.
 *
 * Layering: `node.getTxReceipt` and `fetchWithdrawalIds` are node RPC (fine
 * in front-core); the L1 CONTRACT read comes only through the injected
 * `WithdrawalFinalizationReader` (sdk layer), so front-core originates no contract
 * call. RPC reads fail loud (logged) and retry next pass; the authoritative
 * spent read never silently stalls.
 */

import { TxHash, TxStatus } from "@aztec-labs/stdlib/tx"
import type { AztecNode } from "@aztec-labs/stdlib/interfaces/client"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  fetchWithdrawalIds,
  loggedBefore,
  type L1LogPosition,
  type ObsidionWallet,
  type SpentRead,
  type SwapEscrowReader,
  type WithdrawalFinalizationReader,
  type WithdrawalIdentity,
} from "@obsidion/sdk"
import type { BridgeOutProviderId } from "@obsidion/sdk"
import type { Address, Hex } from "viem"
import type { BridgeOutTracking } from "../../core/services/bridge/bridgeOutProvider"
import {
  escrowLeg,
  escrowRelease,
  escrowRunCall,
  escrowRunPayee,
  isBridgeRefund,
} from "../../core/services/bridge/escrowLeg"
import { withdrawalRecipients } from "../../core/services/bridge/withdrawalRecipients"
import type {
  WithdrawalDeployment,
  WithdrawalPhase,
  WithdrawalRecord,
} from "../../core/services/bridge/types"
import {
  withdrawalMessageFacts,
  withdrawalMessages,
  type WithdrawalMessage,
} from "./withdrawalMessage"
import { burnSeen, type BurnSeen, type MessageIdentity } from "./withdrawalMessageEvents"
import {
  droppedMayLand,
  isAtLeastProven,
  isPostMineNonTerminal,
  isTerminalPhase,
} from "../../core/services/bridge/withdrawalPhases"
import {
  isFailedSubmission,
  trackSubmission,
} from "../../core/services/transactions/trackSubmission"
import { makeLimiter } from "../../utils/makeLimiter"
import type { Database, Write } from "../store/database"
import type { Operations } from "../operations/operations"
import type { OperationRecord } from "../operations/operationTransition"
import type { ProvingProgress } from "../runtime/prover"
import type { ReadonlyStore } from "../store/store"
import { bestEffort, WalletError } from "../errors"
import type { Service } from "../runtime/service"
import { task, within, type Task } from "../runtime/runtime"
import type { Withdrawals } from "./withdrawals"
import { anyReleased, type WithdrawalEvent, type WithdrawalPatch } from "./withdrawalTransition"

/** What the sdk reports of a burn's tx before the node takes it. */
export interface BurnTx {
  /** Each withdrawal the tx makes. */
  withdrawals?: readonly WithdrawalIdentity[]
  /** When the tx can no longer be included, ms. */
  expiresAtMs?: number
}

/** A burn's one message keeps its record's own amount, which the mined burn corrects. */
const identitiesOf = (withdrawals: readonly WithdrawalIdentity[]): MessageIdentity[] =>
  withdrawals.map(({ amount, ...identity }) =>
    withdrawals.length === 1 ? identity : { ...identity, amount: amount.toString() },
  )

/**
 * Saves a burn's hash and its messages' IDs on its withdrawal and, when `operations` is given, the
 * hash on its operation too. It throws where either refuses the hash, so neither is ever stamped
 * alone and nothing is sent.
 */
async function stampRecord(
  store: Withdrawals,
  localId: string,
  operationId: string | undefined,
  operations: Pick<Operations, "apply"> | undefined,
  txHash: string,
  w?: Write,
  tx?: BurnTx,
): Promise<void> {
  const { withdrawals = [], expiresAtMs } = tx ?? {}
  const event = { type: "stamped", l2TxHash: txHash as Hex, expiresAtMs } as const
  const stamped = await store.apply(localId, event, w)
  if (!stamped)
    throw new WalletError("invariant", `withdrawal: no submitting record ${localId} to stamp`)
  const identities = identitiesOf(withdrawals)
  const bound = await store.apply(localId, { type: "bound", identities, ...burnSeen(stamped) }, w)
  // The tracker can bind a burn's one message later, but not say which of several an ID is for.
  if (!bound && (withdrawalMessages(stamped).length > 1 || identities.length > 1))
    throw new WalletError("invariant", `withdrawal: ${localId} does not hold what its burn makes`)
  if (!operations) return
  if (!operationId || !(await operations.apply(operationId, { type: "sent", txHash }, w)))
    throw new WalletError("invariant", `withdrawal: no operation ${operationId} to stamp`)
}

/** Saves a burn's hash on its withdrawal and on the operation the record names, in one write. */
export function stampWithdrawal(
  own: { db: Database; withdrawals: Withdrawals; operations: Pick<Operations, "apply"> },
  localId: string,
  txHash: string,
): Promise<void> {
  return own.db.write(async (w) => {
    const operationId = (await own.withdrawals.get(localId, w))?.operationId
    await stampRecord(own.withdrawals, localId, operationId, own.operations, txHash, w)
  })
}

/** Where a flow whose send failed asks whether its burn went out, and saves a release L1 shows. */
export interface BurnChain {
  node: Pick<AztecNode, "getTxReceipt">
  /** The database the withdrawals are in. */
  db: Database
  /** The tracker's L1 readers, asked for only once a node answered the burn dropped. */
  rails(): Promise<TrackerRails | null>
}

/**
 * {@link trackSubmission} over a withdrawal record. `stamp` is the burn's `onTxHash`: it saves the
 * hash onto the record and, given `own`, onto its operation, strictly and in one write, so
 * a stamp that did not persist sends nothing. A rejection is answered with the record whenever the
 * burn may still land, so a lost connection never fails a withdrawal that is already on chain. A
 * record riding another's tx takes no `own`: that tx's write sends its operation.
 */
export function trackWithdrawalSubmission(
  progress: ReadonlyStore<ProvingProgress>,
  store: Withdrawals,
  localId: string,
  operationId: string,
  own?: { db: Database; operations: Pick<Operations, "apply"> },
) {
  const submission = trackSubmission(progress, operationId)
  const stampIn = (txHash: string, w?: Write, tx?: BurnTx): Promise<void> =>
    stampRecord(store, localId, operationId, own?.operations, txHash, w, tx)
  return {
    /**
     * The burn as its record holds it, whoever saved its hash. A flow reads it as the send ends,
     * before what else it reads of the burn, and its result names it.
     */
    async seen(): Promise<BurnSeen> {
      const { l2TxHash, reorgEpoch } = (await store.get(localId)) ?? {}
      return { l2TxHash, reorgEpoch }
    },
    /** The hash emitted at the submit boundary; undefined until then. */
    get txHash() {
      return submission.txHash
    },
    stamp: (txHash: string, tx?: BurnTx) =>
      own ? own.db.write((w) => stampIn(txHash, w, tx)) : stampIn(txHash, undefined, tx),
    /** The stamp inside the caller's transaction. */
    stampIn,
    /**
     * The record while its burn waits on the chain, as {@link waitsOnChain} says, else null. The
     * tracker reads it again, so one L1 cannot be asked about waits too.
     */
    async recover({ node, db, rails }: BurnChain, askedAt: number) {
      const record = await store.get(localId)
      if (!record) return null
      const read = async () => {
        const wired = await rails()
        const reader = wired && bindingsFor(wired, record).reader
        return reader ? readSpent({ save: (fn) => db.write(fn), store, reader }, record) : undefined
      }
      const mayLand = async (receipt: { status: TxStatus }) =>
        (await bestEffort(
          "withdraw.releaseUnread",
          waitsOnChain(record, receipt, askedAt, read),
        )) !== false
      return (await submission.survived(node, mayLand)) ? record : null
    },
    stop: () => submission.stop(),
  }
}

/**
 * The withdrawal whose burn a node still holds, named by its refusal of a later burn of the same
 * notes. Its record can read `failed`: a node answered its receipt as dropped while another kept
 * it. Such a record goes back to `submitting` for the tracker. Null when no withdrawal sent it.
 */
export async function revivePendingWithdrawal(
  store: Withdrawals,
  txHash: string,
): Promise<WithdrawalRecord | null> {
  await store.ready
  const record = await store.byHash(txHash)
  if (!record || record.phase !== "failed") return record ?? null
  const revived = await store.apply(record.localId, { type: "stillPending", ...burnSeen(record) })
  return revived ?? record
}

/**
 * Whether the withdrawal `op` sent still waits for its burn after `receipt`, asked for at `askedAt`:
 * its operation then waits with it, and one only L1 can settle waits for the tracker to ask. False
 * when no withdrawal of `op` holds its hash.
 */
export async function withdrawalMayLand(
  store: Pick<Withdrawals, "byHash">,
  op: Pick<OperationRecord, "operationId" | "txHash">,
  receipt: { status: TxStatus },
  askedAt: number,
): Promise<boolean> {
  const record = op.txHash ? await store.byHash(op.txHash) : undefined
  if (record?.operationId !== op.operationId || record.phase === "failed") return false
  return mayLandYet(record, receipt, askedAt) !== false
}

/** A record the tracker steps. A pre-mine record without a hash is the flow's. */
const tracked = (record: WithdrawalRecord) => !isTerminalPhase(record.phase) && !!record.l2TxHash

/** Records stepped at once. A restored device settles its whole history, each with several L1 reads. */
const STEP_CONCURRENCY = 4

/**
 * Structural view of the Aztec node the tracker needs: receipts, and the burn's tx effect for the
 * `withdrawalId` derivation.
 */
export type WithdrawalTrackerNode = AztecNode

/** The L1 readers the manifest's withdrawal rails give the tracker. */
export interface TrackerRails {
  finalizationReader: WithdrawalFinalizationReader
  /**
   * The live deployment: its L1 portal, and its L2 token, whose burn DA attests the withdrawal
   * message hashes `withdrawalId` derives from.
   */
  deployment: WithdrawalDeployment
  /** Reader for a record stamped with another deployment (a retired portal). */
  readerForDeployment?: (deployment: WithdrawalDeployment) => WithdrawalFinalizationReader
  /**
   * Escrow reads for swap records. Without one a swap record settles `done` at the release, the
   * way a direct withdrawal does, and the swap leg goes unwatched.
   */
  swapEscrowReader?: SwapEscrowReader
  /**
   * The withdrawn token, DAI, given with a swap escrow reader. A recovery of another token is not
   * the withdrawal's.
   */
  dai?: Address
  /** The bridge a bridge-out record names, for its deposit's report; null where the page has none. */
  bridgeOut?: (provider: BridgeOutProviderId) => BridgeOutTracking | null
  /** The first L1 block at or after a time (ms). The release search starts at the burn's, not the
   *  reader's default look-back, which misses an older release. */
  l1BlockAt?: (ms: number) => Promise<bigint | undefined>
}

export interface TrackerWiring extends TrackerRails {
  /** The database the withdrawals are in. */
  db: Database
  node: WithdrawalTrackerNode
  /** The operations a flow in this page runs: their `submitting` records are the flow's. */
  live: ReadonlyStore<ReadonlySet<string>>
  /** A burn's withdrawal ids; `fetchWithdrawalIds` unless given. */
  withdrawalIds?: typeof fetchWithdrawalIds
  /** The run's. A pass its run abandoned saves nothing: a later one may have read otherwise. */
  signal?: AbortSignal
}

/** Runs one write alone, as `Database.write` does. */
type Save = <T>(fn: (w: Write) => Promise<T>) => Promise<T>

/** The reader and L2 token of the deployment `record` burned on; the live pair when unstamped. */
function bindingsFor(
  { finalizationReader, deployment, readerForDeployment }: TrackerRails,
  { deployment: stamped }: WithdrawalRecord,
) {
  if (
    !stamped ||
    !readerForDeployment ||
    stamped.portal.toLowerCase() === deployment.portal.toLowerCase()
  )
    return { reader: finalizationReader, l2Token: deployment.l2Token }
  return { reader: readerForDeployment(stamped), l2Token: stamped.l2Token }
}

/** A release log's place as the record keeps it. */
const keptRelease = (at: L1LogPosition) => ({
  blockNumber: at.blockNumber.toString(),
  logIndex: at.logIndex,
})

/**
 * Asks L1 which of the record's messages are spent, all at one block, and saves the release of every
 * one newly read so before any other read, which can fail: no reorg may take back what L1 released.
 * The record as it then stands, and whether L1 shows all of them now. Undefined once the burn moved
 * meanwhile. A message L1 did not answer for fails the read, once what the others said is saved.
 */
async function readSpent(
  { save, store, reader }: { save: Save; store: Withdrawals; reader: WithdrawalFinalizationReader },
  record: WithdrawalRecord,
): Promise<{ record: WithdrawalRecord; allSpent: boolean } | undefined> {
  const messages = withdrawalMessages(record)
  const ids = messages.flatMap((m) => m.withdrawalId ?? [])
  const reads: readonly SpentRead[] =
    ids.length > 1
      ? await reader.spentMany(ids)
      : await Promise.all(
          ids.map(async (id) => ({ status: "success", result: await reader.isSpent(id) } as const)),
        )
  const spent = new Set(ids.filter((_, i) => reads[i].status === "success" && reads[i].result))
  const isSpent = (m: WithdrawalMessage) => !!m.withdrawalId && spent.has(m.withdrawalId)
  const fresh = messages.filter((m) => isSpent(m) && !m.released)
  let saved: WithdrawalRecord | undefined = record
  if (fresh.length)
    await save(async (w) => {
      for (const { withdrawalId } of fresh) {
        const event = { type: "messageReleased", withdrawalId, ...burnSeen(record) } as const
        saved = await store.apply(record.localId, event, w)
      }
    })
  const unread = reads.find((read) => read.status === "failure")
  if (unread) throw unread.error
  return saved && { record: saved, allSpent: messages.every(isSpent) }
}

/**
 * What `record` alone says of its sent burn after a receipt failed it, asked for at `askedAt`. True
 * while it waits: it can still land ({@link droppedMayLand}), or L1 released any of it, which L1 does
 * only for a burn that landed. "askL1" of one a node answered dropped whose messages have IDs L1 can
 * be asked for. False once it is gone.
 */
function mayLandYet(
  record: WithdrawalRecord,
  receipt: { status: TxStatus },
  askedAt: number,
): boolean | "askL1" {
  if (anyReleased(record) || droppedMayLand(record, receipt, askedAt)) return true
  const bound = withdrawalMessages(record).some((m) => m.withdrawalId)
  return receipt.status === TxStatus.DROPPED && bound && "askL1"
}

/**
 * Whether that burn waits on the chain once `read`, a {@link readSpent}, has asked L1 where only L1
 * can tell. It waits too where it moved during the read. Throws while L1 cannot be asked.
 */
async function waitsOnChain(
  record: WithdrawalRecord,
  receipt: { status: TxStatus },
  askedAt: number,
  read: () => ReturnType<typeof readSpent>,
): Promise<boolean> {
  const lands = mayLandYet(record, receipt, askedAt)
  if (lands !== "askL1") return lands
  const seen = await read()
  return !seen || anyReleased(seen.record)
}

/**
 * `endTime` for a record rebuilt from chain that settles on this device. Its settlement was never
 * observed, so the burn time dates it; the wall clock would date it at discovery. Undefined for a
 * live record, whose settlement the store stamps as it happens.
 */
function rebuiltSettledAt(record: WithdrawalRecord): number | undefined {
  return record.rebuilt ? record.startTime : undefined
}

/**
 * One pass over every record past submit, 4 at a time. Each step is isolated so one record's RPC
 * error (logged loud) doesn't abort the others; the failing record stays non-terminal and retries
 * next pass.
 */
export function withdrawalStepper(
  store: Withdrawals,
  wiring: TrackerWiring,
  now: () => number,
): () => Promise<void> {
  const {
    db,
    node,
    live,
    swapEscrowReader,
    dai,
    bridgeOut,
    l1BlockAt,
    withdrawalIds = fetchWithdrawalIds,
    signal,
  } = wiring
  /** Every write of the pass: none once its run abandoned it. */
  const save: Save = (fn) =>
    db.write(async (w) => {
      signal?.throwIfAborted()
      return fn(w)
    })
  const apply = (keyOrHash: string, event: WithdrawalEvent) =>
    save((w) => store.apply(keyOrHash, event, w))

  /** `fields` on the record, or the record as it stands when the transition refused them. */
  const patch = async (keyOrHash: string, fields: WithdrawalPatch): Promise<WithdrawalRecord> => {
    const record =
      (await apply(keyOrHash, { type: "patch", fields })) ?? (await store.get(keyOrHash))
    if (!record) throw new WalletError("invariant", `withdrawal: no record for ${keyOrHash}`)
    return record
  }

  const advancePhase = (record: WithdrawalRecord, phase: WithdrawalPhase) =>
    patch(record.l2TxHash!, { phase, phaseEnteredAt: now(), reorgEpoch: record.reorgEpoch })

  /** A post-mine record's delayed timer starts at its first pass, not its `startTime`. */
  const backfillPhaseEnteredAt = async (record: WithdrawalRecord): Promise<void> => {
    if (!isPostMineNonTerminal(record.phase)) return
    if (record.phaseEnteredAt !== undefined) return
    if (!record.l2TxHash) return
    await patch(record.l2TxHash, {
      phase: record.phase,
      phaseEnteredAt: now(),
      reorgEpoch: record.reorgEpoch,
    })
  }

  /**
   * Advance one record as far as chain allows. A sent burn is mined once its receipt says so. Past
   * that, an unbound message gates the rest of the step: until the burn's tx effect is indexed we
   * cannot bind the finalization poll, and the tx is far too fresh to be proven anyway, so
   * deferring the rest is harmless and keeps the record cleanly parked at its phase.
   */
  const step = async (mutableRecord: WithdrawalRecord): Promise<void> => {
    let record = mutableRecord
    const l2TxHash = record.l2TxHash!
    const txHash = TxHash.fromString(l2TxHash)
    const { reader, l2Token } = bindingsFor(wiring, record)

    if (record.phase === "submitting") {
      // Mining publishes the hash before sendTx; don't race the flow that sends it.
      if (record.operationId && live.get().has(record.operationId)) return
      // The answer is as old as the request: a suspended tab can read it long after.
      const askedAt = now()
      const receipt = await node.getTxReceipt(txHash)
      if (isFailedSubmission(receipt)) {
        const read = () => readSpent({ save, store, reader }, record)
        if (await waitsOnChain(record, receipt, askedAt, read)) return
        await apply(record.localId, {
          type: "submissionFailed",
          failure: {
            code: "withdrawal.dropped",
            ...(receipt.error ? { detail: receipt.error } : {}),
          },
          ...burnSeen(record),
        })
        return
      }
      if (receipt.blockNumber === undefined) return
      const mined = await apply(record.localId, {
        type: "mined",
        l2TxHash,
        blockNumber: receipt.blockNumber,
        reorgEpoch: record.reorgEpoch,
      })
      if (!mined) return // the burn moved meanwhile: the next pass reads it as it stands
      record = mined
    }

    if (withdrawalMessages(record).some((m) => !m.withdrawalId)) {
      // Burn effect not yet indexed (or transient RPC): the throw defers the rest of the step to
      // the next pass.
      const [withdrawal] = await withdrawalIds(node, txHash, AztecAddress.fromStringUnsafe(l2Token))
      if (!withdrawal) return // no withdrawal log yet — defer
      const withdrawalId = withdrawal.withdrawalId.toString()
      const messageHash = withdrawal.messageHash.toString()
      const bound = await apply(l2TxHash, {
        type: "bound",
        identities: [{ withdrawalId, messageHash }],
        ...burnSeen(record),
      })
      if (!bound) return
      record = bound
    }

    if (record.phase === "l2_mined" || record.phase === "awaiting_proven") {
      const receipt = await node.getTxReceipt(txHash)
      if (!isAtLeastProven(receipt.status)) {
        if (record.phase === "l2_mined") await advancePhase(record, "awaiting_proven")
        return
      }
      // A burn proven long ago is likely released too, so read L1 in this step.
      record = await advancePhase(record, "finalizing_l1")
    }

    if (record.phase === "finalizing_l1") {
      // Every message is read on every attempt: a release an L1 reorg took away stays on its
      // message, and settles nothing until L1 shows one again.
      const read = await readSpent({ save, store, reader }, record)
      if (!read) return
      record = read.record
      if (!read.allSpent) {
        if (withdrawalMessages(record).some((m) => !m.released))
          await apply(l2TxHash, { type: "unspent", reorgEpoch: record.reorgEpoch })
        return
      }
      // Each release tx. The search starts at the burn's time, unless a rebuild stamped its own
      // clock there: a release before that would be missed, so the reader's own look-back stands.
      // A release outside the window never blocks `done`. Through an executor a failed read
      // retries next pass, since the release tells a recovered payout from a paid one.
      const fromBlock =
        record.startTimeEstimated || !l1BlockAt
          ? undefined
          : await bestEffort("unknown", l1BlockAt(record.startTime))
      const executor = record.deployment?.executor
      const releases = await Promise.all(
        withdrawalMessages(record).map(async ({ withdrawalId }) => {
          const release =
            fromBlock === undefined
              ? reader.resolveL1TxHash(withdrawalId!)
              : reader.resolveL1TxHash(withdrawalId!, { fromBlock })
          const l1TxHash = executor ? await release : await bestEffort("unknown", release)
          return { withdrawalId, l1TxHash }
        }),
      )
      // What a release paid is read for a burn of one alone: one tx can release several messages,
      // and the sums below are of the whole tx.
      const only = releases.length === 1 ? releases[0] : undefined
      const l1TxHash = only?.l1TxHash
      const recovery =
        l1TxHash && executor
          ? await reader.recoveryIn?.(l1TxHash, executor as Address, only!.withdrawalId!)
          : undefined
      const phase = recovery
        ? "recovered"
        : withdrawalRecipients(record).viaEscrow && swapEscrowReader
        ? "swapping"
        : "done"
      const received = recovery
        ? recovery.amount
        : phase === "done" && l1TxHash
        ? await reader.receivedIn?.(l1TxHash, record.recipient)
        : undefined
      const payout = record.stablecoinPayout
      const gas =
        phase === "done" && l1TxHash && executor && payout?.daiForGas
          ? await reader.gasShareIn?.(l1TxHash, executor as Address)
          : undefined
      const endTime =
        phase === "swapping"
          ? undefined
          : (l1TxHash && (await reader.l1TxTimestampMs?.(l1TxHash))) || rebuiltSettledAt(record)
      const payment = received === undefined ? {} : { payout: received.toString() }
      // One event, so no crash keeps a release's figures without the phase they settle.
      const settled = await apply(l2TxHash, {
        type: "settled",
        spent: releases.map(({ withdrawalId, l1TxHash }) => ({
          withdrawalId: withdrawalId!,
          outcome: { kind: "unknown", ...(l1TxHash ? { l1TxHash, ...payment } : {}) },
        })),
        fields: {
          phase,
          phaseEnteredAt: now(),
          ...(recovery ? { recoveryTxHash: l1TxHash, recoveryTarget: recovery.recipient } : {}),
          ...(endTime === undefined ? {} : { endTime }),
          ...(gas === undefined
            ? {}
            : { stablecoinPayout: { ...payout!, gasDelivered: gas.toString() } }),
          failure: undefined,
        },
        ...burnSeen(record),
      })
      if (settled?.phase === "swapping") await stepSwap(settled)
      return
    }

    if (record.phase === "swapping" || record.phase === "recoverable") {
      await stepSwap(record)
    } else if (record.phase === "bridging") {
      const anchored = await anchoredBridge(record)
      if (!anchored) return // the burn moved meanwhile: the next pass reads it as it stands
      await (anchored.phase === "swapping" ? stepSwap(anchored) : stepBridge(anchored))
    }
  }

  /**
   * A bridge-out left bridging without its release's place, as a build that took the first run in
   * the window left it: that run may be a stranger's, so the run after the release replaces it.
   * The reader's windows can miss a run long after an old release, so the kept run's own tx is read
   * too. With no run after the release in either, the record drops the run it kept and watches its
   * escrow again. Undefined when the record moved while L1 was read.
   */
  const anchoredBridge = async (
    record: WithdrawalRecord,
  ): Promise<WithdrawalRecord | undefined> => {
    const factory = escrowLeg(record)?.factory ?? record.swapEscrowFactory
    if (escrowRelease(record) || !swapEscrowReader || !record.swapEscrow || !factory) return record
    const at = await readRelease(record)
    if (!at) return record
    const found = await swapEscrowReader.executedLog(factory, record.swapEscrow, at)
    const kept =
      found || !record.swapExecuteTxHash
        ? undefined
        : (await swapEscrowReader.logsIn(record.swapExecuteTxHash, factory, record.swapEscrow))
            .executed
    const run = found ?? (kept && loggedBefore(at, kept) ? kept : undefined)
    const fields = {
      ...(run ? { phase: record.phase } : { phase: "swapping" as const, phaseEnteredAt: now() }),
      swapExecuteTxHash: run?.txHash,
      reorgEpoch: record.reorgEpoch,
    }
    // Saved with its run: a record that holds its release's place never checks its run again.
    return save(async (w) => {
      const patched = await store.apply(record.localId, { type: "patch", fields }, w)
      return patched && store.apply(record.localId, releasePlaced(record, at), w)
    })
  }

  /** A bridge-out's deposit, once its escrow ran: filled on the other chain, or refunded to the escrow. */
  const stepBridge = async (record: WithdrawalRecord): Promise<void> => {
    if (!record.swapExecuteTxHash || !record.bridgeOut) return
    const provider = bridgeOut?.(record.bridgeOut.provider)
    if (!provider) return
    const status = await provider.status(record.swapExecuteTxHash)
    if (status?.status === "filled") {
      // A failed read throws: the record stays bridging and the next pass reads it again.
      const filled = await provider.fill(
        record.bridgeOut.chainId,
        status.fillTxHash,
        record.recipient,
      )
      await patch(record.l2TxHash!, {
        phase: "done",
        bridgeOut: {
          ...record.bridgeOut,
          fillTxHash: status.fillTxHash,
          ...(filled === undefined ? {} : { filledAmount: filled.toString() }),
        },
        endTime: rebuiltSettledAt(record),
        reorgEpoch: record.reorgEpoch,
      })
    } else if (status?.status === "refunded") {
      await advancePhase(record, "recoverable")
    }
  }

  /** Says where the release that funded a leg logged. A burn that funds one has one message. */
  const releasePlaced = (record: WithdrawalRecord, at: L1LogPosition): WithdrawalEvent => ({
    type: "messageOutcome",
    withdrawalId: withdrawalMessageFacts(record).withdrawalId,
    outcome: { kind: "unknown", releasedIn: keptRelease(at) },
    ...burnSeen(record),
  })

  /** Where the record's release logged, read from its tx. */
  const readRelease = async (record: WithdrawalRecord): Promise<L1LogPosition | undefined> => {
    const { l1TxHash, withdrawalId } = withdrawalMessageFacts(record)
    if (!l1TxHash || !withdrawalId) return undefined
    return bindingsFor(wiring, record).reader.releaseIn?.(l1TxHash, withdrawalId)
  }

  /** Where the record's release logged: read once from its tx, then kept on the record. */
  const releaseOf = async (record: WithdrawalRecord): Promise<L1LogPosition | undefined> => {
    const kept = escrowRelease(record)
    if (kept) return kept
    const at = await readRelease(record)
    if (!at) return undefined
    await apply(record.localId, releasePlaced(record, at))
    return at
  }

  /**
   * The escrow leg of a swap record. Whoever runs or recovers a deployed escrow first after the
   * release takes what the release paid, and the logs say which it was: DAI that reaches the escrow
   * later, even 1 wei, is someone else's. Nobody can run an escrow that holds no more than its tip.
   * One the release funded that nobody has run waits on a relayer, and a `deployAndExecute`
   * simulation says whether anybody can run it.
   */
  const stepSwap = async (record: WithdrawalRecord): Promise<void> => {
    const reader = swapEscrowReader
    const leg = escrowLeg(record)
    const escrow = record.swapEscrow
    if (!reader || !escrow) return
    const l2TxHash = record.l2TxHash!
    const factory = leg?.factory ?? record.swapEscrowFactory
    const tip = leg?.relayerTip ?? 0n
    if (record.phase === "recoverable" && isBridgeRefund(record)) return stepRefund(record)
    const [balance, deployed] = await Promise.all([
      reader.daiBalance(escrow),
      reader.isDeployed(escrow),
    ])
    if (!deployed && balance === 0n) return // release not indexed yet, or balance read raced it — defer

    // Without the release's place, a run in the window may predate the release, so only an escrow
    // no longer funded past its tip is read off its logs.
    const release = deployed ? await releaseOf(record) : undefined
    if (deployed && (release || balance <= tip)) {
      // A failed log read throws and the step retries: read as "no log" it would misreport. A run
      // or recovery logged before the release moved someone else's DAI, and a recovery of another
      // token left the release's DAI where it was.
      const [executed, recovered] = await Promise.all([
        factory ? reader.executedLog(factory, escrow, release) : undefined,
        reader.recoveredLog(escrow, { after: release, token: dai }),
      ])
      if (recovered && !(executed && loggedBefore(executed, recovered))) {
        await patch(l2TxHash, {
          phase: "recovered",
          recoveryTxHash: recovered.txHash,
          recoveryTarget: recovered.target,
          reorgEpoch: record.reorgEpoch,
        })
        return
      }
      // A bridge-out's run only deposits to the bridge; its fill is read off the run's tx.
      if (executed && record.bridgeOut) {
        const bridging = await patch(l2TxHash, {
          phase: "bridging",
          phaseEnteredAt: now(),
          swapExecuteTxHash: executed.txHash,
          reorgEpoch: record.reorgEpoch,
        })
        await stepBridge(bridging)
        return
      }
      if (executed || balance <= tip) {
        // Without a log in the window, a swap escrow nobody can run any more ran outside it.
        if (!executed && record.bridgeOut) return
        await patch(l2TxHash, {
          phase: "done",
          swapExecuteTxHash: executed?.txHash ?? record.swapExecuteTxHash,
          endTime: rebuiltSettledAt(record),
          reorgEpoch: record.reorgEpoch,
        })
        return
      }
    }

    // Funded. Without a rebuildable leg nothing can be simulated: the record waits on a relayer.
    if (!leg) return
    const fillable = await reader.deploySimulates(
      leg.factory,
      escrowRunCall(leg).data,
      escrowRunPayee(leg),
    )
    if (!fillable && record.phase === "swapping") {
      await advancePhase(record, "recoverable")
    } else if (fillable && record.phase === "recoverable") {
      // The route can fill again (the pool price moved back): let a relayer or the user run it.
      await advancePhase(record, "swapping")
    }
  }

  /**
   * A bridge-out whose bridge refunded the escrow, which holds the refund in the bridge's input token
   * until the user recovers it. Only a recovery of that token after the release ends it: the escrow
   * holds it only once its run's deposit came back, and DAI that reaches it later is someone else's.
   */
  const stepRefund = async (record: WithdrawalRecord): Promise<void> => {
    const leg = escrowLeg(record)
    const recovered = await swapEscrowReader!.recoveredLog(record.swapEscrow!, {
      after: await releaseOf(record),
      token: leg?.kind === "bridge" ? leg.args.acrossInputToken : undefined,
    })
    if (!recovered) return
    await patch(record.l2TxHash!, {
      phase: "recovered",
      recoveryTxHash: recovered.txHash,
      recoveryTarget: recovered.target,
      reorgEpoch: record.reorgEpoch,
    })
  }

  return async () => {
    await store.ready
    const limit = makeLimiter(STEP_CONCURRENCY)
    await Promise.all(
      store.list
        .get()
        .records.filter(tracked)
        .map((record) =>
          // Fail loud, stay non-terminal, retry next pass. A mined burn is
          // never failed by a transient read error.
          bestEffort(
            "withdrawal.stepUnfinished",
            limit(async () => {
              if (signal?.aborted) return
              await backfillPhaseEnteredAt(record)
              await step(record)
            }).catch((err: unknown) => {
              if (signal?.aborted) return
              throw new WalletError("withdrawal.stepUnfinished", record.l2TxHash, { cause: err })
            }),
          ),
        ),
    )
  }
}

export interface WithdrawalTrackerDeps {
  wallet: Service<Pick<ObsidionWallet, "node">>
  /** The database `store` is in. */
  db: Database
  store: Withdrawals
  operations: Pick<Operations, "live">
  /** The manifest's withdrawal rails; null where it has none. */
  rails(): Promise<TrackerRails | null>
  now: () => number
}

/**
 * Steps the session's withdrawals every 20 s, and every minute while hidden: a burn already on L2
 * keeps advancing with nobody watching.
 */
export function withdrawalTracker(deps: WithdrawalTrackerDeps): Task {
  const { wallet, db, store, operations, rails, now } = deps
  return task("withdrawalTracker", {
    needs: { wallet },
    every: 20_000,
    whenHidden: 60_000,
    backoff: { baseMs: 20_000, maxMs: 300_000 },
    async run({ wallet, signal }) {
      await within(store.ready, "withdrawals", { signal })
      // The rails read the manifest and build L1 clients: only for a record to step.
      if (!store.list.get().records.some(tracked)) return
      const wired = await within(rails(), "withdrawal rails", { signal })
      if (!wired) return
      const wiring = { ...wired, db, node: wallet.node, live: operations.live, signal }
      await within(withdrawalStepper(store, wiring, now)(), "withdrawal pass", { signal })
    },
  })
}
