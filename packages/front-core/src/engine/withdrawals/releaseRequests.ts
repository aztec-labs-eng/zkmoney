/**
 * Requests a burn's release again. A burn's own tx requests its release, and a relayer runs it once
 * the burn is proven. A later sponsored batch requests it again when that request expired unrun, or
 * when the burn's record keeps no request: its tx made none, or a rescan rebuilt the record. A burn
 * never has two requests that can run.
 */
import { TxHash } from "@aztec-labs/stdlib/tx"
import { withdrawalGasLimit } from "@obsidion/l1-contracts/relay_gas.js"
import {
  relayClock,
  relayExpired,
  withdrawalReleaseRelay,
  type PlannedRelay,
  type ReleaseDeployment,
  type RequestedRelay,
} from "@obsidion/sdk"
import {
  decodeFinalizationData,
  type WithdrawalFinalizationData,
} from "@oxide/oxide-lib/withdrawal_finalization_data.js"
import { getAddress, isAddressEqual, type Address, type Hex, type PublicClient } from "viem"
import type { WithdrawalRecord, WithdrawalRelay } from "../../core/services/bridge/types"
import { canBuildRelease } from "../../core/services/bridge/withdrawalPhases"
import { UNRECORDED_REQUEST_WAIT_MS } from "../deposits/broadcastRelays"
import { bestEffort, WalletError } from "../errors"
import { RELAYER_MAX_PENDING_AGE_MS } from "../moves/moveState"
import {
  operationIndex,
  withOperation,
  type OperationIndex,
  type Operations,
} from "../operations/operations"
import type { OperationState } from "../operations/operationTransition"
import type { PageChainCore } from "../page/pageChain"
import { task, within, type Needs, type Ready, type Task } from "../runtime/runtime"
import type { Database } from "../store/database"
import { loadRecords } from "../store/persistentStore"
import type { TrackerRails } from "./withdrawalTracker"
import type { Withdrawals } from "./withdrawals"

/** How often the burns are checked for a request they are owed. */
export const RELEASE_REQUESTS_MS = 60_000

/** The most owed burns a pass looks at. */
export const OWED_BURNS_PER_PASS = 5

/** What decides whether a burn's release is owed a request. */
export interface ReleaseFacts {
  /** The release's latest request. Absent where no tx made one. */
  relay?: Pick<WithdrawalRelay, "deadline" | "attempt"> & {
    /**
     * Where the batch that made it stands. Absent for a request that landed: the burn's own, or
     * that of a batch settled so long ago that its Operation is gone.
     */
    batch?: OperationState
  }
  /** When the burn was mined, in ms. */
  burnedAtMs: number
  /** Since when the burn is proven and unreleased, in ms. Absent before its proof. */
  provenAtMs?: number
  /** Whether the burn's finalization data is on record or can be read: a request needs it. */
  hasFinalizationData: boolean
}

/** Whether a batch may still land, so its request may still come to run. */
const mayLand = (batch: OperationState | undefined) => batch === "local" || batch === "sent"

/**
 * The request a proven, unreleased burn is owed at `now`, the device's time, as the attempt it is.
 * A request that can still run at `relayNow` (`relayClock`), or whose batch may still land, owes
 * nothing. An expired one owes the next attempt, and one whose batch failed never landed and owes
 * the same attempt. A burn with no request on record owes its first after
 * `UNRECORDED_REQUEST_WAIT_MS`. Nothing is owed from `RELAYER_MAX_PENDING_AGE_MS` after the burn.
 * Both times are in ms.
 */
export function releaseOwed(
  burn: ReleaseFacts,
  now: number,
  relayNow: number,
): { attempt: number } | undefined {
  if (burn.provenAtMs === undefined || !burn.hasFinalizationData) return undefined
  if (now - burn.burnedAtMs >= RELAYER_MAX_PENDING_AGE_MS) return undefined
  const { relay } = burn
  if (!relay)
    return now - burn.provenAtMs >= UNRECORDED_REQUEST_WAIT_MS ? { attempt: 0 } : undefined
  if (mayLand(relay.batch)) return undefined
  if (relay.batch === "failed") return { attempt: relay.attempt }
  return relayExpired(relay, relayNow) ? { attempt: relay.attempt + 1 } : undefined
}

/** A record whose release this wallet can request: one of a proven burn. */
export type RequestableWithdrawal = WithdrawalRecord & { l2TxHash: Hex; withdrawalId: Hex }

/** Proven, with no release or recovery of the user's own sent. */
const requestable = (record: WithdrawalRecord): record is RequestableWithdrawal =>
  record.phase === "finalizing_l1" &&
  !!record.l2TxHash &&
  !!record.withdrawalId &&
  !record.finalizeTxHash &&
  !record.recoveryTxHash

/**
 * A withdrawal record, joined to the Operation of its request's batch, as {@link releaseOwed} reads
 * it. A rebuilt record's proof counts from when this device saw it, as its burn's own request may
 * still run.
 */
export function releaseFacts(record: WithdrawalRecord, operations: OperationIndex): ReleaseFacts {
  const { relay } = record
  return {
    relay: relay && { ...relay, batch: withOperation(relay, operations).op?.state },
    burnedAtMs: record.minedAt ?? record.startTime,
    provenAtMs:
      record.phase === "finalizing_l1" ? record.phaseEnteredAt ?? record.startTime : undefined,
    hasFinalizationData: canBuildRelease(record),
  }
}

/** A burn that is owed a request, as the attempt the request is, and where its release runs. */
export interface OwedRelease {
  record: RequestableWithdrawal
  attempt: number
  deployment: ReleaseDeployment
  /** The burn's, which the request is built from. */
  finalizationData: WithdrawalFinalizationData
}

/** An owed burn before its finalization data is read. */
type OwedBurn = Omit<OwedRelease, "finalizationData">

/** Whether the batch of the burn's latest request failed, so the same attempt is owed again. */
const batchFailed = ({ record, attempt }: OwedBurn) => record.relay?.attempt === attempt

/**
 * Where a burn that left `portal` is released; undefined for a portal the page's deployment does
 * not list, or one whose bridge names no release contracts.
 */
export async function releaseDeploymentOf(
  chain: Pick<PageChainCore, "oxideDeployment" | "portalDomain">,
  portal: Address,
): Promise<ReleaseDeployment | undefined> {
  const { deployment } = await chain.oxideDeployment.read()
  const tuple = deployment.bridges.find((bridge) =>
    isAddressEqual(bridge.portal as Address, portal),
  )?.tuple
  if (!tuple?.oxideWithdrawer || !tuple.feeJar) return undefined
  return {
    oxideWithdrawer: getAddress(tuple.oxideWithdrawer),
    domain: await chain.portalDomain(portal).read(),
    feeJar: getAddress(tuple.feeJar),
  }
}

/**
 * The relay that releases `burn`. It takes the gas limit its release was measured at, or the cap
 * where the record names none.
 */
export function releaseRelay(burn: OwedRelease): PlannedRelay {
  const { l2TxHash, measuredRelease } = burn.record
  return withdrawalReleaseRelay(
    burn.deployment,
    burn.finalizationData,
    TxHash.fromString(l2TxHash),
    { gasLimit: withdrawalGasLimit(measuredRelease), attempt: burn.attempt },
  )
}

/** A sponsored batch that requests one burn's release and holds nothing else, ready to send. */
export interface ReleaseBatch {
  /** The background Operation it is sent as. */
  operationId: string
  burn: OwedRelease
  request: RequestedRelay
  /**
   * Proves and sends the batch as its Operation, behind the user's own transactions. Resolves once
   * it is mined, or once the wait for that ends and the chain is left to settle the Operation.
   * `onTxHash` must resolve before the node takes the tx.
   */
  send(onTxHash: (txHash: string) => Promise<void>): Promise<void>
}

export interface ReleaseRequestsDeps<N extends Needs> {
  /** The services a pass runs over: the wallet, and whatever `plan` builds its batch with. */
  needs: N
  /** The session's database: a batch's hash and its request are saved in one write. */
  db: Pick<Database, "write">
  store: Pick<Withdrawals, "ready" | "list" | "apply">
  /** The session's Operations, which hold each batch's fate. */
  operations: Pick<Operations, "view" | "apply">
  /** The manifest's withdrawal rails; null where it has none. */
  rails(): Promise<Pick<
    TrackerRails,
    "finalizationReader" | "deployment" | "readerForDeployment"
  > | null>
  /** Where a burn that left `portal` is released; undefined where no relayer serves it. */
  releaseDeployment(portal: Address): Promise<ReleaseDeployment | undefined>
  /** L1, whose time says whether a request expired. */
  l1(): Pick<PublicClient, "getBlock">
  /**
   * The finalization data of a burn whose record keeps none, from its owner's recovery events.
   * Undefined while they do not hold the withdrawal. It reads a fixed number of things per burn.
   */
  recoveredData(
    services: Ready<N>,
    burn: Pick<OwedRelease, "record" | "deployment">,
  ): Promise<WithdrawalFinalizationData | undefined>
  /** True while the user's own transaction, or another background proof, runs. */
  busy(): boolean
  /**
   * The batch that requests the release of the first of `burns` that the allowance covers, on the
   * account's registered rail and priced at the L1 fees read now. Undefined while the account has
   * no such rail or its allowance covers none of them. Throws `sponsorship.feesTooHigh` at fees
   * above the rail's caps, which refuse every request alike.
   */
  plan(services: Ready<N>, burns: readonly OwedRelease[]): Promise<ReleaseBatch | undefined>
  now(): number
}

/**
 * Requests the release of each burn that {@link releaseOwed} says is owed one. A request is public,
 * and two in one batch would link the user's withdrawals (PI-2), so a pass sends one at most, in a
 * batch of its own. A burn it cannot request holds up the others only if its last batch failed.
 * Each batch is a background Operation, saved as sent with its request before the node takes its
 * tx. The Operation says from there whether the request landed, and a prune that drops the batch
 * fails it, so the request is owed again. No batch is sent while one may still land.
 */
export function releaseRequests<const N extends Needs>(deps: ReleaseRequestsDeps<N>): Task {
  const { store, operations, db, now } = deps
  const records = () => store.list.get().records
  /** The number of each burn's last turn. The burn that waited the longest for one goes first. */
  const turns = new Map<string, number>()
  let turn = 0
  const takeTurn = ({ record }: OwedBurn) => turns.set(record.localId, ++turn)
  /**
   * A burn's place in line, the lowest first. One whose batch failed goes first, and alone: after
   * a drop the next batch spends the same allowance note, and that nullifier would link another
   * burn to this one (PI-2).
   */
  const placeOf = (burn: OwedBurn) => (batchFailed(burn) ? -1 : turns.get(burn.record.localId) ?? 0)

  /**
   * The burns owed a request at `at` that a pass looks at, in line, each with where it is released.
   * None while a batch may still land.
   */
  const owedBurns = async (at: number, signal: AbortSignal): Promise<OwedBurn[]> => {
    const batches = operationIndex(operations.view.get().records)
    if (records().some((record) => mayLand(releaseFacts(record, batches).relay?.batch))) return []
    const proven = records().filter(requestable)
    const owedAt = (relayNow: number) =>
      proven.flatMap((record) => {
        const need = releaseOwed(releaseFacts(record, batches), at, relayNow)
        return need ? [{ record, attempt: need.attempt }] : []
      })
    const asked = owedAt(at).flatMap(({ record }) => record.relay ?? [])
    const owed = owedAt(await within(relayClock(deps.l1(), asked, at), "L1 time", { signal }))
    if (owed.length === 0) return []
    const rails = await within(deps.rails(), "withdrawal rails", { signal })
    if (!rails) return []
    const portalOf = (record: WithdrawalRecord) =>
      getAddress(record.deployment?.portal ?? rails.deployment.portal)
    // One read per portal the burns left, however many burns left it.
    const portals = [...new Set(owed.map(({ record }) => portalOf(record)))]
    const deployments = new Map(
      await within(
        Promise.all(
          portals.map(async (portal) => [portal, await deps.releaseDeployment(portal)] as const),
        ),
        "release deployments",
        { signal },
      ),
    )
    const line = owed
      .flatMap((burn): OwedBurn[] => {
        const deployment = deployments.get(portalOf(burn.record))
        return deployment ? [{ ...burn, deployment }] : []
      })
      .sort(
        (a, b) =>
          placeOf(a) - placeOf(b) ||
          (a.record.relay?.deadline ?? 0) - (b.record.relay?.deadline ?? 0) ||
          a.record.startTime - b.record.startTime,
      )
    const burns = line.slice(0, line.some(batchFailed) ? 1 : OWED_BURNS_PER_PASS)
    // Before the reads, so a pass that fails holds up no other burn.
    for (const burn of burns) takeTurn(burn)
    // A relayer may have released a burn since the tracker read it.
    const spent = await within(
      Promise.all(
        burns.map(({ record }) => {
          const live = portalOf(record) === getAddress(rails.deployment.portal)
          const reader =
            live || !record.deployment || !rails.readerForDeployment
              ? rails.finalizationReader
              : rails.readerForDeployment(record.deployment)
          return reader.isSpent(record.withdrawalId)
        }),
      ),
      "release spent",
      { signal },
    )
    return burns.filter((_, i) => !spent[i])
  }

  /** The burns whose finalization data can be read: from the record, else from recovery events. */
  const withData = async (
    services: Ready<N>,
    burns: readonly OwedBurn[],
    signal: AbortSignal,
  ): Promise<OwedRelease[]> => {
    const read = async (burn: OwedBurn): Promise<OwedRelease | undefined> => {
      const { finalizationRequest } = burn.record
      const finalizationData = finalizationRequest
        ? decodeFinalizationData(Buffer.from(finalizationRequest.slice(2), "hex"))
        : await deps.recoveredData(services, burn)
      return finalizationData && { ...burn, finalizationData }
    }
    const found = await within(
      Promise.all(
        burns.map((burn) =>
          bestEffort(
            "withdrawal.stepUnfinished",
            read(burn).catch((cause: unknown) => {
              throw new WalletError("withdrawal.stepUnfinished", burn.record.l2TxHash, { cause })
            }),
          ),
        ),
      ),
      "release data",
      { signal },
    )
    return found.filter((burn) => burn !== undefined)
  }

  /** Saves `txHash` on the batch's Operation and the request on its burn's record, or neither. */
  const saveSent = ({ operationId, burn, request }: ReleaseBatch, txHash: string) =>
    db.write(async (w) => {
      if (!(await operations.apply(operationId, { type: "sent", txHash }, w)))
        throw new WalletError("invariant", `release batch: no operation ${operationId} to send`)
      const { record, attempt } = burn
      const { requestId, deadline } = request
      const saved = await store.apply(
        record.localId,
        {
          type: "relaySent",
          relay: { requestId, deadline: Number(deadline), attempt, operationId },
          replaces: record.relay?.requestId,
          reorgEpoch: record.reorgEpoch,
        },
        w,
      )
      // Released, or taken back by a reorg, while the batch was proven.
      if (!saved) throw new WalletError("withdrawal.recordMoved", record.localId)
    })

  return task("releaseRequests", {
    needs: deps.needs,
    after: { firstBalance: true },
    every: RELEASE_REQUESTS_MS,
    whenHidden: RELEASE_REQUESTS_MS,
    backoff: { baseMs: RELEASE_REQUESTS_MS, maxMs: 15 * 60_000 },
    async run(services) {
      const { signal } = services
      await within(store.ready, "withdrawals", { signal })
      // Unloaded, every batch would read as landed.
      await within(loadRecords(operations.view), "operations", { signal })
      if (deps.busy()) return
      const burns = await withData(services, await owedBurns(now(), signal), signal)
      const batch = burns.length > 0 ? await deps.plan(services, burns) : undefined
      if (!batch) return
      // Behind the others: the send can fail, and the request can expire unrun.
      takeTurn(batch.burn)
      await batch.send((txHash) => saveSent(batch, txHash))
    },
  })
}
