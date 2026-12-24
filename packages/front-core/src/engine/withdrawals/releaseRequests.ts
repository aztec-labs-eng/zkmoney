/**
 * Requests a burn's release again. A burn's own tx requests its release, and a relayer runs it once
 * the burn is proven. A later sponsored batch requests it again when that request expired unrun,
 * when the release under it is late, or when the burn's record keeps no request: its tx made none,
 * or a rescan rebuilt the record.
 */
import { TxHash } from "@aztec-labs/stdlib/tx"
import { withdrawalGasLimit } from "@obsidion/l1-contracts/relay_gas.js"
import {
  MAX_SPONSORED_CALLS,
  withdrawalReleaseRelay,
  type PlannedRelay,
  type ReleaseDeployment,
  type RequestedRelay,
} from "@obsidion/sdk"
import {
  decodeFinalizationData,
  type WithdrawalFinalizationData,
} from "@oxide/oxide-lib/withdrawal_finalization_data.js"
import { getAddress, isAddressEqual, type Address, type Hex } from "viem"
import type { WithdrawalRecord, WithdrawalRelay } from "../../core/services/bridge/types"
import {
  canBuildRelease,
  WITHDRAWAL_DELAYED_THRESHOLD_MS,
} from "../../core/services/bridge/withdrawalPhases"
import { RELAY_EXPIRY_MARGIN_MS } from "../deposits/broadcastRelays"
import type { BroadcastTxState } from "../deposits/sipaBroadcasts"
import { WalletError } from "../errors"
import { RELAYER_MAX_PENDING_AGE_MS } from "../moves/moveState"
import type { PageChainCore } from "../page/pageChain"
import { task, within, type Needs, type Ready, type Task } from "../runtime/runtime"
import type { Database } from "../store/database"
import type { TrackerRails } from "./withdrawalTracker"
import type { Withdrawals } from "./withdrawals"

/** How long a proven burn with no request on record waits for a relayer before one is requested. */
export const UNREQUESTED_RELEASE_WAIT_MS = 20 * 60_000

/** How often the burns are checked for a request they are owed. */
export const RELEASE_REQUESTS_MS = 60_000

/** What decides whether a burn's release is owed a request. */
export interface ReleaseFacts {
  /** The release's latest request. Absent where no tx made one. */
  relay?: Pick<WithdrawalRelay, "deadline" | "attempt">
  /** When the burn was mined, in ms. */
  burnedAtMs: number
  /** Since when the burn is proven and unreleased, in ms. Absent before its proof. */
  provenAtMs?: number
  /** Whether the burn's finalization data is on record or can be read: a request needs it. */
  hasFinalizationData: boolean
}

/**
 * The request a proven, unreleased burn is owed at `now`, in ms, as the attempt it is. A request
 * that can still run owes nothing, and an expired one owes the next attempt. A first request owes
 * a second while it can still run, once the release is `WITHDRAWAL_DELAYED_THRESHOLD_MS` late: no
 * read tells a request that cannot run from one no relayer has run yet. A burn with no request
 * owes its first after `UNREQUESTED_RELEASE_WAIT_MS`. Nothing is owed from
 * `RELAYER_MAX_PENDING_AGE_MS` after the burn.
 */
export function releaseOwed(burn: ReleaseFacts, now: number): { attempt: number } | undefined {
  if (burn.provenAtMs === undefined || !burn.hasFinalizationData) return undefined
  if (now - burn.burnedAtMs >= RELAYER_MAX_PENDING_AGE_MS) return undefined
  const { relay } = burn
  if (!relay)
    return now - burn.provenAtMs >= UNREQUESTED_RELEASE_WAIT_MS ? { attempt: 0 } : undefined
  const expired = now > relay.deadline * 1000 + RELAY_EXPIRY_MARGIN_MS
  const late = relay.attempt === 0 && now - burn.provenAtMs >= WITHDRAWAL_DELAYED_THRESHOLD_MS
  return expired || late ? { attempt: relay.attempt + 1 } : undefined
}

/** A record whose release this wallet can request: one of a proven burn. */
export type RequestableWithdrawal = WithdrawalRecord & { l2TxHash: Hex; withdrawalId: Hex }

/** Proven, with no request in flight and no release or recovery of the user's own sent. */
const requestable = (record: WithdrawalRecord): record is RequestableWithdrawal =>
  record.phase === "finalizing_l1" &&
  !!record.l2TxHash &&
  !!record.withdrawalId &&
  !record.sentRelay &&
  !record.finalizeTxHash &&
  !record.recoveryTxHash

/**
 * A withdrawal record as {@link releaseOwed} reads it. A rebuilt record's proof counts from when
 * this device saw it, as its burn's own request may still run.
 */
export function releaseFacts(record: WithdrawalRecord): ReleaseFacts {
  return {
    relay: record.relay,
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

/** A sponsored batch that requests releases, priced and ready to send. */
export interface ReleaseBatch {
  /** The burns it requests: those the allowance covers together. */
  burns: readonly OwedRelease[]
  /** The request of each burn, in the burns' order. */
  requests: readonly RequestedRelay[]
  /**
   * Proves and sends the batch behind the user's own transactions, and resolves once it is mined.
   * `onTxHash` must resolve before the node takes the tx.
   */
  send(onTxHash: (txHash: string) => Promise<void>): Promise<void>
}

export interface ReleaseRequestsDeps<N extends Needs> {
  /** The services a pass runs over: the wallet, and whatever `plan` builds its batch with. */
  needs: N
  /** The session's database: a batch's requests are saved in one write. */
  db: Pick<Database, "write">
  store: Pick<Withdrawals, "ready" | "list" | "apply">
  /** The manifest's withdrawal rails; null where it has none. */
  rails(): Promise<Pick<
    TrackerRails,
    "finalizationReader" | "deployment" | "readerForDeployment"
  > | null>
  /** Where a burn that left `portal` is released; undefined where no relayer serves it. */
  releaseDeployment(portal: Address): Promise<ReleaseDeployment | undefined>
  /**
   * The finalization data of a burn whose record keeps none, from its owner's recovery events.
   * Undefined while they do not hold the withdrawal. It reads a fixed number of things per burn.
   */
  recoveredData(
    services: Ready<N>,
    burn: Pick<OwedRelease, "record" | "deployment">,
  ): Promise<WithdrawalFinalizationData | undefined>
  /** Where a sent tx stands. An unreachable node reads as `pending`. */
  txState(services: Ready<N>, txHash: string): Promise<BroadcastTxState>
  /** True while the user's own transaction, or another background proof, runs. */
  busy(): boolean
  /**
   * The batch that requests the releases of `burns` on the account's registered rail, priced at the
   * L1 fees read now. Undefined while the account has no such rail or its allowance covers none of
   * them. Throws `sponsorship.feesTooHigh` at fees above the rail's caps, which refuse every
   * request alike.
   */
  plan(services: Ready<N>, burns: readonly OwedRelease[]): Promise<ReleaseBatch | undefined>
  now(): number
}

/**
 * Requests the release of each burn that {@link releaseOwed} says is owed one, at most
 * `MAX_SPONSORED_CALLS` a pass in one sponsored batch, oldest first. One the allowance does not
 * cover waits, and holds up no other. A request is saved as sent before the node takes its tx, and
 * the chain decides it from there: it becomes the record's request once the tx lands, and is owed
 * again once the tx drops. No batch is sent while one is in flight.
 */
export function releaseRequests<const N extends Needs>(deps: ReleaseRequestsDeps<N>): Task {
  const { store, db, now } = deps
  const records = () => store.list.get().records
  /** The pass that last looked at each burn. One looks first at those not looked at the longest. */
  const lookedAt = new Map<string, number>()
  let passes = 0

  /** Saves where the batch `txHash` ended on every record it requested for. */
  const settle = (txHash: string, landed: boolean) =>
    db.write(async (w) => {
      for (const record of records())
        if (record.sentRelay?.txHash === txHash)
          await store.apply(record.localId, { type: "relaySettled", txHash, landed }, w)
    })

  /** The burns owed a request at `at`, each with where it is released, oldest first. */
  const owedBurns = async (at: number, signal: AbortSignal): Promise<OwedBurn[]> => {
    const owed = records()
      .filter(requestable)
      .flatMap((record) => {
        const need = releaseOwed(releaseFacts(record), at)
        return need ? [{ record, attempt: need.attempt }] : []
      })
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
    const burns = owed
      .flatMap((burn): OwedBurn[] => {
        const deployment = deployments.get(portalOf(burn.record))
        return deployment ? [{ ...burn, deployment }] : []
      })
      .sort(
        ({ record: a }, { record: b }) =>
          (lookedAt.get(a.localId) ?? 0) - (lookedAt.get(b.localId) ?? 0) ||
          a.startTime - b.startTime,
      )
      .slice(0, MAX_SPONSORED_CALLS)
    passes += 1
    for (const { record } of burns) lookedAt.set(record.localId, passes)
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

  /** Each burn with its finalization data: its record's, else its owner's recovery events'. */
  const withData = async (
    services: Ready<N>,
    burns: readonly OwedBurn[],
    signal: AbortSignal,
  ): Promise<OwedRelease[]> => {
    const data = await within(
      Promise.all(
        burns.map((burn) => {
          const { finalizationRequest } = burn.record
          return finalizationRequest
            ? decodeFinalizationData(Buffer.from(finalizationRequest.slice(2), "hex"))
            : deps.recoveredData(services, burn)
        }),
      ),
      "release data",
      { signal },
    )
    return burns.flatMap((burn, i) => {
      const finalizationData = data[i]
      return finalizationData ? [{ ...burn, finalizationData }] : []
    })
  }

  /** Saves the batch `txHash` on each record it requests for, or on none of them. */
  const saveSent = ({ burns, requests }: ReleaseBatch, txHash: string) =>
    db.write(async (w) => {
      for (const [i, { record, attempt }] of burns.entries()) {
        const { requestId, deadline } = requests[i]!
        const saved = await store.apply(
          record.localId,
          {
            type: "relaySent",
            txHash,
            relay: { requestId, deadline: Number(deadline), attempt },
            reorgEpoch: record.reorgEpoch,
          },
          w,
        )
        // Released, or taken back by a reorg, while the batch was proven.
        if (!saved) throw new WalletError("withdrawal.recordMoved", record.localId)
      }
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
      // One batch is in flight at a time, so one hash names every request that is.
      const sent = records().find((record) => record.sentRelay)?.sentRelay
      if (sent) {
        const state = await within(deps.txState(services, sent.txHash), "release request", {
          signal,
        })
        if (state === "pending") return
        await settle(sent.txHash, state === "included")
      }
      if (deps.busy()) return
      const burns = await withData(services, await owedBurns(now(), signal), signal)
      const batch = burns.length > 0 ? await deps.plan(services, burns) : undefined
      await batch?.send((txHash) => saveSent(batch, txHash))
    },
  })
}
