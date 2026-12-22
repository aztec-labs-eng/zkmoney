import { TxHash, TxStatus } from "@aztec-labs/stdlib/tx"
import type { AztecNode } from "@aztec-labs/stdlib/interfaces/client"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  fetchWithdrawalIds,
  loggedBefore,
  type L1LogPosition,
  type ObsidionWallet,
  type SwapEscrowReader,
  type WithdrawalFinalizationReader,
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
import type { ProvingProgress } from "../runtime/prover"
import type { ReadonlyStore } from "../store/store"
import { bestEffort, WalletError } from "../errors"
import type { Service } from "../runtime/service"
import { task, within, type Task } from "../runtime/runtime"
import type { Withdrawals } from "./withdrawals"
import type { WithdrawalPatch } from "./withdrawalTransition"

export interface BurnTx {
  finalizationRequests?: readonly Hex[]
  expiresAtMs?: number
}

async function stampRecord(
  store: Withdrawals,
  localId: string,
  operationId: string | undefined,
  operations: Pick<Operations, "apply"> | undefined,
  txHash: string,
  w?: Write,
  tx?: BurnTx,
): Promise<void> {
  if (!(await store.get(localId, w)))
    throw new WalletError("invariant", `withdrawal: no record ${localId} to stamp`)
  const requests = tx?.finalizationRequests
  await store.apply(
    localId,
    {
      type: "patch",
      fields: {
        phase: "submitting",
        l2TxHash: txHash as Hex,
        finalizationRequest: requests?.length === 1 ? requests[0] : undefined,
        expiresAtMs: tx?.expiresAtMs,
      },
    },
    w,
  )
  if (!operations) return
  if (!operationId || !(await operations.apply(operationId, { type: "sent", txHash }, w)))
    throw new WalletError("invariant", `withdrawal: no operation ${operationId} to stamp`)
}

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
    get txHash() {
      return submission.txHash
    },
    stamp: (txHash: string, tx?: BurnTx) =>
      own ? own.db.write((w) => stampIn(txHash, w, tx)) : stampIn(txHash, undefined, tx),
    stampIn,
    async recover(node: Pick<AztecNode, "getTxReceipt">, now: number) {
      const record = await store.get(localId)
      const mayLand = (receipt: { status: TxStatus }) =>
        !!record && droppedMayLand(record, receipt, now)
      return record && (await submission.survived(node, mayLand)) ? record : null
    },
    stop: () => submission.stop(),
  }
}

export async function revivePendingWithdrawal(
  store: Withdrawals,
  txHash: string,
): Promise<WithdrawalRecord | null> {
  await store.ready
  const record = await store.byHash(txHash)
  if (!record || record.phase !== "failed") return record ?? null
  const revived = await store.apply(record.localId, {
    type: "patch",
    fields: {
      phase: "submitting",
      failure: undefined,
      endTime: undefined,
      droppedBurn: undefined,
      burnDroppedAt: undefined,
      withdrawalId: undefined,
      blockNumber: undefined,
      reorgEpoch: record.reorgEpoch,
    },
  })
  return revived ?? record
}

const tracked = (record: WithdrawalRecord) => !isTerminalPhase(record.phase) && !!record.l2TxHash

const STEP_CONCURRENCY = 4

export type WithdrawalTrackerNode = AztecNode

export interface TrackerRails {
  finalizationReader: WithdrawalFinalizationReader
  deployment: WithdrawalDeployment
  readerForDeployment?: (deployment: WithdrawalDeployment) => WithdrawalFinalizationReader
  swapEscrowReader?: SwapEscrowReader
  dai?: Address
  bridgeOut?: (provider: BridgeOutProviderId) => BridgeOutTracking | null
  l1BlockAt?: (ms: number) => Promise<bigint | undefined>
}

export interface TrackerWiring extends TrackerRails {
  node: WithdrawalTrackerNode
  live: ReadonlyStore<ReadonlySet<string>>
  withdrawalIds?: typeof fetchWithdrawalIds
}

const keptRelease = (at: L1LogPosition) => ({
  blockNumber: at.blockNumber.toString(),
  logIndex: at.logIndex,
})

function rebuiltSettledAt(record: WithdrawalRecord): number | undefined {
  return record.rebuilt ? record.startTime : undefined
}

export function withdrawalStepper(
  store: Withdrawals,
  wiring: TrackerWiring,
  now: () => number,
): () => Promise<void> {
  const {
    node,
    live,
    finalizationReader,
    deployment,
    readerForDeployment,
    swapEscrowReader,
    dai,
    bridgeOut,
    l1BlockAt,
    withdrawalIds = fetchWithdrawalIds,
  } = wiring
  const deploymentReaders = new Map<string, WithdrawalFinalizationReader>()

  const patch = async (keyOrHash: string, fields: WithdrawalPatch): Promise<WithdrawalRecord> => {
    const record =
      (await store.apply(keyOrHash, { type: "patch", fields })) ?? (await store.get(keyOrHash))
    if (!record) throw new WalletError("invariant", `withdrawal: no record for ${keyOrHash}`)
    return record
  }

  const advancePhase = (record: WithdrawalRecord, phase: WithdrawalPhase) =>
    patch(record.l2TxHash!, { phase, phaseEnteredAt: now(), reorgEpoch: record.reorgEpoch })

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

  const bindingsFor = (record: WithdrawalRecord) => {
    const stamped = record.deployment
    if (
      !stamped ||
      !readerForDeployment ||
      stamped.portal.toLowerCase() === deployment.portal.toLowerCase()
    ) {
      return { reader: finalizationReader, l2Token: deployment.l2Token }
    }
    const key = stamped.portal.toLowerCase()
    let reader = deploymentReaders.get(key)
    if (!reader) {
      reader = readerForDeployment(stamped)
      deploymentReaders.set(key, reader)
    }
    return { reader, l2Token: stamped.l2Token }
  }

  const step = async (mutableRecord: WithdrawalRecord): Promise<void> => {
    let record = mutableRecord
    const l2TxHash = record.l2TxHash!
    const txHash = TxHash.fromString(l2TxHash)
    const { reader, l2Token } = bindingsFor(record)

    if (record.phase === "submitting") {
      if (record.operationId && live.get().has(record.operationId)) return
      const receipt = await node.getTxReceipt(txHash)
      if (isFailedSubmission(receipt)) {
        if (droppedMayLand(record, receipt, now())) return
        await patch(record.localId, {
          phase: "failed",
          failure: {
            code: "withdrawal.dropped",
            ...(receipt.error ? { detail: receipt.error } : {}),
          },
        })
        return
      }
    }

    if (!record.withdrawalId) {
      const [withdrawal] = await withdrawalIds(node, txHash, AztecAddress.fromStringUnsafe(l2Token))
      const derivedId = withdrawal?.withdrawalId.toString() as Hex | undefined
      if (withdrawal && record.phase === "submitting") {
        const receipt = await node.getTxReceipt(txHash)
        if (receipt.blockNumber === undefined) return
        const mined = await store.apply(record.localId, {
          type: "mined",
          l2TxHash,
          blockNumber: receipt.blockNumber,
        })
        record = mined ?? record
      }
      if (!derivedId) return
      record = await patch(l2TxHash, {
        phase: record.phase,
        withdrawalId: derivedId,
        reorgEpoch: record.reorgEpoch,
      })
    }

    if (record.phase === "l2_mined" || record.phase === "awaiting_proven") {
      const receipt = await node.getTxReceipt(txHash)
      if (!isAtLeastProven(receipt.status)) {
        if (record.phase === "l2_mined") await advancePhase(record, "awaiting_proven")
        return
      }
      record = await advancePhase(record, "finalizing_l1")
    }

    if (record.phase === "finalizing_l1") {
      const withdrawalId = record.withdrawalId!
      const spent = await reader.isSpent(withdrawalId)
      if (!spent) {
        await store.apply(l2TxHash, { type: "unspent", reorgEpoch: record.reorgEpoch })
        return
      }
      const fromBlock =
        record.startTimeEstimated || !l1BlockAt
          ? undefined
          : await bestEffort("unknown", l1BlockAt(record.startTime))
      const release =
        fromBlock === undefined
          ? reader.resolveL1TxHash(withdrawalId)
          : reader.resolveL1TxHash(withdrawalId, { fromBlock })
      const executor = record.deployment?.executor
      const l1TxHash = executor ? await release : await bestEffort("unknown", release)
      const recovery =
        l1TxHash && executor
          ? await reader.recoveryIn?.(l1TxHash, executor as Address, withdrawalId as Hex)
          : undefined
      const phase = recovery
        ? "recovered"
        : record.bridgeOut?.executor && l1TxHash
        ? "bridging"
        : withdrawalRecipients(record).viaEscrow && swapEscrowReader
        ? "swapping"
        : "done"
      const ethFrom = record.executorSwap?.wethAdapter
      const received = recovery
        ? recovery.amount
        : phase === "done" && l1TxHash && !record.executorUnwrap
        ? ethFrom
          ? await reader.ethUnwrappedIn?.(l1TxHash, ethFrom)
          : await reader.receivedIn?.(l1TxHash, record.recipient)
        : undefined
      const payout = record.stablecoinPayout
      const gas =
        phase === "done" && l1TxHash && executor && payout?.daiForGas
          ? await reader.ethUnwrappedIn?.(l1TxHash, executor as Address)
          : undefined
      const endTime =
        phase === "swapping" || phase === "bridging"
          ? undefined
          : (l1TxHash && (await reader.l1TxTimestampMs?.(l1TxHash))) || rebuiltSettledAt(record)
      const released = await patch(l2TxHash, {
        phase,
        phaseEnteredAt: now(),
        l1TxHash,
        ...(recovery ? { recoveryTxHash: l1TxHash, recoveryTarget: recovery.recipient } : {}),
        ...(endTime === undefined ? {} : { endTime }),
        ...(received === undefined ? {} : { receivedAmount: received.toString() }),
        ...(gas === undefined
          ? {}
          : { stablecoinPayout: { ...payout!, gasDelivered: gas.toString() } }),
        failure: undefined,
        reorgEpoch: record.reorgEpoch,
      })
      if (released.phase === "swapping") await stepSwap(released)
      if (released.phase === "bridging") await stepBridge(released)
      return
    }

    if (record.phase === "swapping" || record.phase === "recoverable") {
      await stepSwap(record)
    } else if (record.phase === "bridging") {
      const anchored = await anchoredBridge(record)
      await (anchored.phase === "swapping" ? stepSwap(anchored) : stepBridge(anchored))
    }
  }

  const anchoredBridge = async (record: WithdrawalRecord): Promise<WithdrawalRecord> => {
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
    return patch(record.l2TxHash!, {
      ...(run ? { phase: record.phase } : { phase: "swapping", phaseEnteredAt: now() }),
      releasedIn: keptRelease(at),
      swapExecuteTxHash: run?.txHash,
      reorgEpoch: record.reorgEpoch,
    })
  }

  const stepBridge = async (record: WithdrawalRecord): Promise<void> => {
    const { executor, refundTo } = record.bridgeOut ?? {}
    const depositTx = executor ? record.l1TxHash : record.swapExecuteTxHash
    if (!depositTx || !record.bridgeOut) return
    const provider = bridgeOut?.(record.bridgeOut.provider)
    if (!provider) return
    const status = await provider.status(depositTx)
    if (status?.status === "filled") {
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
      if (executor) {
        await patch(record.l2TxHash!, {
          phase: "recovered",
          recoveryTarget: refundTo,
          ...(status.refundTxHash ? { recoveryTxHash: status.refundTxHash } : {}),
          endTime: rebuiltSettledAt(record),
          reorgEpoch: record.reorgEpoch,
        })
      } else {
        await advancePhase(record, "recoverable")
      }
    }
  }

  const readRelease = async (record: WithdrawalRecord): Promise<L1LogPosition | undefined> => {
    if (!record.l1TxHash || !record.withdrawalId) return undefined
    return bindingsFor(record).reader.releaseIn?.(record.l1TxHash, record.withdrawalId)
  }

  const releaseOf = async (record: WithdrawalRecord): Promise<L1LogPosition | undefined> => {
    const kept = escrowRelease(record)
    if (kept) return kept
    const at = await readRelease(record)
    if (!at) return undefined
    await patch(record.l2TxHash!, {
      phase: record.phase,
      releasedIn: keptRelease(at),
      reorgEpoch: record.reorgEpoch,
    })
    return at
  }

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
    if (!deployed && balance === 0n) return

    const release = deployed ? await releaseOf(record) : undefined
    if (deployed && (release || balance <= tip)) {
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

    if (!leg) return
    const fillable = await reader.deploySimulates(
      leg.factory,
      escrowRunCall(leg).data,
      escrowRunPayee(leg),
    )
    if (!fillable && record.phase === "swapping") {
      await advancePhase(record, "recoverable")
    } else if (fillable && record.phase === "recoverable") {
      await advancePhase(record, "swapping")
    }
  }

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
          bestEffort(
            "withdrawal.stepUnfinished",
            limit(async () => {
              await backfillPhaseEnteredAt(record)
              await step(record)
            }).catch((err: unknown) => {
              throw new WalletError("withdrawal.stepUnfinished", record.l2TxHash, { cause: err })
            }),
          ),
        ),
    )
  }
}

export interface WithdrawalTrackerDeps {
  wallet: Service<Pick<ObsidionWallet, "node">>
  store: Withdrawals
  operations: Pick<Operations, "live">
  rails(): Promise<TrackerRails | null>
  now: () => number
}

export function withdrawalTracker(deps: WithdrawalTrackerDeps): Task {
  const { wallet, store, rails, now } = deps
  let built:
    | { rails: TrackerRails; node: WithdrawalTrackerNode; pass: () => Promise<void> }
    | undefined
  return task("withdrawalTracker", {
    needs: { wallet },
    every: 20_000,
    whenHidden: 60_000,
    backoff: { baseMs: 20_000, maxMs: 300_000 },
    async run({ wallet, signal }) {
      await within(store.ready, "withdrawals", { signal })
      if (!store.list.get().records.some(tracked)) return
      const wired = await within(rails(), "withdrawal rails", { signal })
      if (!wired) return
      if (built?.rails !== wired || built.node !== wallet.node) {
        const wiring = { ...wired, node: wallet.node, live: deps.operations.live }
        const pass = withdrawalStepper(store, wiring, now)
        built = { rails: wired, node: wallet.node, pass }
      }
      await within(built.pass(), "withdrawal pass", { signal })
    },
  })
}
