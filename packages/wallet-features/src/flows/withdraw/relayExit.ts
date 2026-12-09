/**
 * The second tx of a relayed withdrawal. A relayed burn broadcasts no finalization request: once its checkpoint is
 * on L1, this Task sends a sponsored L2 tx that requests its release from the deployment's relay. It runs in the
 * background off the saved record, so a reload picks the step up, and nothing on screen waits for it.
 *
 * The request is not the only way out. `selfFinalize` releases a proven burn whose request never ran, and the
 * tracker settles the record from the portal alone, whoever released it.
 *
 * The request's tx makes the TEE's finalization signature public. Anyone can then call the portal first: the
 * recipient is paid all the same, and the request reverts until its deadline.
 */
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import { TxHash, TxStatus } from "@aztec-labs/aztec.js/tx"
import type { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  RAIL_REGISTERED,
  RelayExitNotCheckpointedError,
  RelayExitTippedError,
  RelayNotSponsoredError,
  WithdrawFinalizationError,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  buildRelayExitRequest,
  claimFpcSponsoredFee,
  isBurnCheckpointed,
  registerSponsoredRelay,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
  type PendingRelayExit,
  type RelayExitRequest,
} from "@obsidion/sdk"
import {
  task,
  within,
  type Service,
  type Task,
  type WithdrawalRecord,
  type Withdrawals,
} from "@obsidion/front-core/headless"
import type { Address, Hex } from "viem"
import type { WithdrawSession } from "./withdrawGateway"

/** How often the Task looks for a burn whose checkpoint reached L1. */
const RELAY_EXIT_EVERY_MS = 20_000
const RELAY_EXIT_BACKOFF = { baseMs: 15_000, maxMs: 5 * 60_000 }

/** The phases in which a relayed burn waits for its release. */
const WAITING_PHASES: ReadonlySet<WithdrawalRecord["phase"]> = new Set([
  "l2_mined",
  "awaiting_proven",
  "finalizing_l1",
])

/** A relayed burn that still needs its relay request sent. */
export function awaitsRelayExit(record: WithdrawalRecord): boolean {
  return (
    record.relayExit !== undefined &&
    !record.relayExit.unavailable &&
    !record.relayExit.requestTxHash &&
    !!record.l2TxHash &&
    !!record.deployment?.executor &&
    WAITING_PHASES.has(record.phase)
  )
}

/** The exit of a record that {@link awaitsRelayExit}. */
export function pendingRelayExitOf(record: WithdrawalRecord): PendingRelayExit {
  return {
    adapter: record.relayExit!.adapter,
    portal: record.deployment!.portal as Address,
    executor: record.deployment!.executor as Address,
    burnTxHash: record.l2TxHash as Hex,
    ...(record.finalizationRequest ? { finalizationRequest: record.finalizationRequest } : {}),
  }
}

/** What one pass over the relayed burns reads and sends. */
export interface RelayExitStepDeps {
  store: Pick<Withdrawals, "all" | "get" | "apply">
  /** The receipt status of an L2 tx. */
  status(txHash: Hex): Promise<TxStatus>
  build(record: WithdrawalRecord): Promise<RelayExitRequest>
  /** Sends the request's calls in one sponsored tx. It awaits `onTxHash` before the node takes the tx. */
  send(
    interactions: ContractFunctionInteraction[],
    onTxHash: (txHash: string) => Promise<void>,
  ): Promise<void>
}

/** The failures after which no relay request can release the burn. */
function unavailableReason(err: unknown): string | undefined {
  if (err instanceof RelayExitTippedError) return "tipped"
  if (err instanceof RelayNotSponsoredError) return "notSponsored"
  return undefined
}

/**
 * One pass: for each relayed burn without a request, send the request once the burn's checkpoint is on L1, and
 * forget a request whose tx the node dropped. A burn that is not ready, or already released, is left for a later
 * pass or for the tracker. One burn's failure does not stop the others: the pass throws the first at its end, so the
 * Task backs off and tries again.
 */
export async function requestRelayExits(deps: RelayExitStepDeps): Promise<void> {
  const { store } = deps
  let failure: unknown
  for (const listed of await store.all()) {
    try {
      const record = await forgetDroppedRequest(deps, listed)
      if (!awaitsRelayExit(record)) continue
      if (!isBurnCheckpointed(await deps.status(record.l2TxHash as Hex))) continue
      await requestRelayExit(deps, record)
    } catch (err) {
      failure ??= err
    }
  }
  if (failure) throw failure
}

/** Writes `relayExit` on the record as it stands now, so a tracker write made meanwhile stays. */
async function saveRelayExit(
  store: RelayExitStepDeps["store"],
  record: WithdrawalRecord,
  relayExit: (current: NonNullable<WithdrawalRecord["relayExit"]>) => WithdrawalRecord["relayExit"],
): Promise<WithdrawalRecord> {
  const current = (await store.get(record.localId)) ?? record
  if (!current.relayExit) return current
  const saved = await store.apply(current.localId, {
    type: "patch",
    fields: {
      phase: current.phase,
      relayExit: relayExit(current.relayExit),
      reorgEpoch: current.reorgEpoch,
    },
  })
  return saved ?? current
}

/** A request whose tx the node dropped never reached the relay: the record forgets it, and the pass sends another. */
async function forgetDroppedRequest(
  deps: RelayExitStepDeps,
  record: WithdrawalRecord,
): Promise<WithdrawalRecord> {
  const sent = record.relayExit?.requestTxHash
  if (!sent || !WAITING_PHASES.has(record.phase)) return record
  if ((await deps.status(sent)) !== TxStatus.DROPPED) return record
  return saveRelayExit(deps.store, record, ({ adapter }) => ({ adapter }))
}

async function requestRelayExit(deps: RelayExitStepDeps, record: WithdrawalRecord): Promise<void> {
  let request: RelayExitRequest
  try {
    request = await deps.build(record)
  } catch (err) {
    // The node's receipt ran ahead of its checkpoint data: a later pass builds it.
    if (err instanceof RelayExitNotCheckpointedError) return
    // Someone released it already. The tracker reads that from the portal.
    if (err instanceof WithdrawFinalizationError && err.reason === "already-finalized") return
    const unavailable = unavailableReason(err)
    if (!unavailable) throw err
    await saveRelayExit(deps.store, record, (exit) => ({ ...exit, unavailable }))
    return
  }
  const [sent] = request.requests
  const stamp = (requestTxHash: string) =>
    saveRelayExit(deps.store, record, (exit) => ({
      ...exit,
      requestTxHash: requestTxHash as Hex,
      ...(sent ? { requestId: sent.id, deadline: sent.quote.deadline.toString() } : {}),
    }))
  await deps.send(request.interactions, async (txHash) => {
    await stamp(txHash)
  })
}

/** The relay sponsor's and ledger's artifacts, which the PXE simulates a relay call with. */
export interface RelayArtifacts {
  sponsor: () => Promise<ContractArtifact>
  ledger: () => Promise<ContractArtifact>
}

/** The session a relayed exit's request is built and sent in. */
export type RelayExitSession = Pick<WithdrawSession, "withdrawals" | "page"> &
  Parameters<WithdrawSession["page"]["sponsors"]["context"]>[0]["session"]

export interface RelayExitDeps {
  session: RelayExitSession
  wallet: ObsidionWallet
  account: ObsidionAccount
  contractService: ContractService
  artifacts: RelayArtifacts
}

/** The relay of the deployment `record` burned on. The page's deployment is the only one this wallet relays through. */
function relayOf(tuple: OxideEnvTuple, record: WithdrawalRecord) {
  const { relay } = tuple
  const onTuple = record.deployment?.portal.toLowerCase() === tuple.portal.toLowerCase()
  if (!relay || !onTuple) throw new RelayNotSponsoredError(record.relayExit!.adapter, 0)
  return relay
}

/** Builds a record's request over the session's node, the co-signer of its deployment and the relay sponsor. */
export function relayExitBuilder(deps: RelayExitDeps): RelayExitStepDeps["build"] {
  const { session, wallet, account } = deps
  const { chain } = session.page
  return async (record) => {
    const user: AztecAddress = account.getAddress()
    const l1 = chain.l1Client()
    const exit = pendingRelayExitOf(record)
    const [tuple, portal, signer] = await Promise.all([
      chain.oxideTuple.read(),
      chain.portalDomain(exit.portal).read(),
      chain.teeSignerOfToken(record.deployment!.l2Token),
    ])
    const relay = await registerSponsoredRelay(
      wallet,
      relayOf(tuple, record),
      deps.artifacts,
      user,
      l1,
    )
    return buildRelayExitRequest(
      { node: wallet.node, wallet, signer, portal, executor: exit.executor, l1 },
      exit,
      relay,
      { owner: user },
    )
  }
}

/**
 * Sends relay calls in one ClaimFPC batch on the registered rail, as the burn's own tx rides it. The batch needs no
 * signature: the sponsor's allowance note is nullified with the account's keys, which the PXE holds.
 */
export function relayExitSender(deps: RelayExitDeps): RelayExitStepDeps["send"] {
  const { session, wallet, account, contractService } = deps
  return async (interactions, onTxHash) => {
    const user = account.getAddress()
    const [sponsor, innerCalls] = await Promise.all([
      session.page.sponsors.context({ session, wallet, account, contractService }, RAIL_REGISTERED),
      Promise.all(interactions.map((call) => call.request())).then((requests) =>
        requests.flatMap((request) => request.calls),
      ),
    ])
    const { fpcAddress, fpcArtifact, railId, policy, subscribe } = sponsor
    const common = {
      fpcAddress,
      fpcArtifact,
      railId,
      policy,
      user: sponsor.payer ?? user,
      innerCalls,
      classWitnesses: [],
    }
    const payload = subscribe
      ? await buildClaimSubscribePayload({ ...common, gate: subscribe.gate })
      : await buildClaimSponsorPayload(common)
    await wallet.sendTx(payload, {
      onTxHash,
      from: NO_FROM,
      sendMessagesAs: user,
      additionalScopes: sponsor.payer ? [user, sponsor.payer] : [user],
      fee: claimFpcSponsoredFee(policy, innerCalls),
    })
  }
}

/** The Task that sends each relayed burn's request, while the wallet and its account are ready. */
export function relayExitTask(
  needs: {
    wallet: Service<ObsidionWallet>
    account: Service<ObsidionAccount>
    contractService: Service<ContractService>
  },
  deps: Omit<RelayExitDeps, "wallet" | "account" | "contractService">,
): Task {
  return task("relayExit", {
    needs,
    after: { firstBalance: true },
    every: RELAY_EXIT_EVERY_MS,
    backoff: RELAY_EXIT_BACKOFF,
    async run({ wallet, account, contractService, signal }) {
      const bound = { ...deps, wallet, account, contractService }
      await deps.session.withdrawals.ready
      const pass = requestRelayExits({
        store: deps.session.withdrawals,
        status: async (txHash) =>
          (await wallet.node.getTxReceipt(TxHash.fromString(txHash))).status,
        build: relayExitBuilder(bound),
        send: relayExitSender(bound),
      })
      await within(pass, "relayExit", { signal })
    },
  })
}

/** The exit adapter a burn from `tuple` is relayed through: the deployment names one, and the session requests releases. */
export function relaysExits(
  tuple: Pick<OxideEnvTuple, "relay">,
  deps: { relayExits?: boolean },
): Address | undefined {
  return deps.relayExits ? (tuple.relay?.exitAdapter as Address | undefined) : undefined
}
