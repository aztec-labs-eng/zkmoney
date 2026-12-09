/**
 * A backup passkey rotation's deposit-address broadcast on the ledger: the `SIPA` event to the
 * two-key account, the sweep order the relayer runs and the recovery entries for the two-key set,
 * sponsored on the registered rail. Each
 * attempt is counted on the rotation's record, with its hash, before the node takes it, and each
 * landing written back; the flow's bound on that count decides when a funded, unswept address is
 * given up on. An attempt that dies before its hash sent nothing and is not counted.
 */
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { TxHash } from "@aztec-labs/aztec.js/tx"
import { bridgeUnderlying, deploymentUsesRelay } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  devicePasskeyFacts,
  rotationRecoveryEntries,
  BROADCAST_WAIT_MS,
  broadcastDeferral,
  WalletError,
  isFailedSubmission,
  persistedRotation,
  PUBLISH_BOUND,
  publishLanded,
  recordPublishLanded,
  recordPublishSend,
  type BackupRotationRecord,
  type BackupRotations,
  type BroadcastDeferral,
  type BroadcastExecutor,
  type BroadcastJobOf,
  type Session,
  type Task,
  readSipaDeployed,
  getSipaSweepRoutes,
  registeredBroadcaster,
  sipaSweepPublication,
  noteSubscribed,
  type SponsorParts,
  unlockedSessionKeys,
  getOxideToken,
  requireTupleField,
  type KeyedSession,
  type Page,
  type ReadonlyStore,
} from "@obsidion/front-core/headless"
import {
  RAIL_REGISTERED,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  claimFpcSponsoredFee,
  encodeAddPasskeyIntentData,
  encodeAddPasskeyProofs,
  noticeboardPostInteractions,
  OxideSipaIntent,
  type RecoveryEntry,
  sipaFactoryOf,
  type ObsidionWallet,
  type PersistedRotation,
} from "@obsidion/sdk"
import type { Address } from "viem"

/** The session whose ledger owes a rotation's broadcast, and whose broadcasts task sends it. */
export type RotationSession = Pick<Session, "sipaDeposits" | "wake"> & {
  tasks: { sipaBroadcasts: Task }
}

/** The session's stores its executors send over: a visitor has no rotations. */
export type ExecutorSession = SponsorParts &
  KeyedSession &
  Pick<Session, "backupRotations" | "sipaDeposits" | "contractService" | "identity"> & {
    page: Pick<Page, "platform">
    /** The device's records of its passkeys, which name where each key of the set lives. */
    device: ReadonlyStore<{ passkeyMap: string | null }>
  }

/**
 * Owe a backup passkey rotation's deposit-address broadcast; the record under `owner` rebuilds it.
 * `republishSince`, for an address paid again: only a landing at or past that block settles it.
 */
export async function oweRotationBroadcast(
  session: RotationSession,
  owner: string,
  sipaAddress: string,
  republishSince?: number,
): Promise<void> {
  const { sipaDeposits, tasks, wake } = session
  await sipaDeposits.oweBroadcast(sipaAddress, {
    kind: "deposit",
    source: { type: "rotation", owner },
    ...(republishSince === undefined ? {} : { republishSince }),
  })
  void wake(tasks.sipaBroadcasts)
}

const ended = () => new WalletError("deposit.addressRetired", "backup passkey attempt ended")

/**
 * The sweeps a rotation's broadcast names. The rotation funds its address in the fee token, and a
 * relay takes one call per token, so on a relay deployment the broadcast names that sweep alone and
 * fits a sponsored tx beside its recovery entries.
 */
export function rotationSweepRoutes<R extends { token: string }>(
  tuple: OxideEnvTuple,
  routes: readonly R[],
): R[] {
  if (!deploymentUsesRelay(tuple)) return [...routes]
  const feeToken = bridgeUnderlying(tuple).toLowerCase()
  const funded = routes.filter((route) => route.token.toLowerCase() === feeToken)
  return funded.length > 0 ? funded : [...routes]
}

/**
 * The record whose deposit address the job publishes, or null once it is gone or moved. Records
 * that do not read defer the job until a reload reads them: it never fails or ends over them.
 */
async function recordOf(
  rotations: BackupRotations,
  job: BroadcastJobOf<"rotation">,
  now: () => number,
): Promise<BackupRotationRecord | null | BroadcastDeferral> {
  const record = await rotations.get(job.source.owner).catch((err: unknown) => {
    if (rotations.view.get().failed) return broadcastDeferral(now() + BROADCAST_WAIT_MS)
    throw err
  })
  if (record && "deferred" in record) return record
  return record?.rotation?.sipa.toLowerCase() === job.address ? record : null
}

/** The recovery entries the rotation's broadcast writes, under the account's tag when it has one. */
async function rotationEntries(
  session: Pick<ExecutorSession, "identity" | "page" | "device">,
  masterSecret: Fr,
  record: BackupRotationRecord,
  rotation: PersistedRotation,
): Promise<RecoveryEntry[]> {
  await session.identity.ready
  const handle = session.identity.get().value?.handle
  const { env } = await session.page.chain.oxideEnv.read()
  return rotationRecoveryEntries({
    masterSecret,
    record,
    rotation,
    env: { factory: env.factory as Address, ensDomain: env.ensDomain },
    facts: (key) => devicePasskeyFacts(session.page, session.device, key),
    ...(handle && { tag: handle }),
  })
}

function signedRotation(record: BackupRotationRecord): PersistedRotation {
  try {
    return persistedRotation(record.rotation!)
  } catch (err) {
    if (err instanceof WalletError && err.code === "backupPasskey.recordStripped") throw ended()
    throw err
  }
}

/** A visitor's session owes no rotation broadcast, and sends none. */
export function rotationExecutor(
  wallet: ObsidionWallet,
  session: ExecutorSession,
): BroadcastExecutor<BroadcastJobOf<"rotation">> {
  const store = () => {
    if (!session.backupRotations) throw new WalletError("wallet.notReady", "no account session")
    return session.backupRotations
  }
  const now = () => session.page.now()
  const bookkeeping = () => ({ store: store(), now })
  return {
    landed: async (job) => {
      const record = await recordOf(store(), job, now)
      return record && !("deferred" in record)
        ? publishLanded(record, job.republishSince ?? 0)
        : false
    },
    send: async (job, attempt) => {
      const record = await recordOf(store(), job, now)
      if (record && "deferred" in record) return record
      if (!record?.plan) throw ended()
      // The flow gives a funded, unswept address up at this count; nothing more is proved for it.
      if ((record.publish?.count ?? 0) >= PUBLISH_BOUND) throw ended()
      const rotation = signedRotation(record)
      const keys = await unlockedSessionKeys(session, wallet)
      if (!keys) return broadcastDeferral(now() + BROADCAST_WAIT_MS, "unlock")
      const { config, chain } = session.page

      const contractService = await session.contractService.ready()
      const sponsorDeps = { session, wallet, account: keys.account, contractService }
      const tuple = await chain.feeTokenBridgeTuple.read()
      const sipa = rotation.sipa
      const [sponsor, token, deployed, routes] = await Promise.all([
        sponsorDeps.session.page.sponsors.context(sponsorDeps, RAIL_REGISTERED),
        getOxideToken(wallet, contractService, requireTupleField(tuple, "l2Token")),
        readSipaDeployed(chain.l1Client(), sipa),
        getSipaSweepRoutes(
          session.page,
          tuple,
          rotation.deployArgs,
          "add-passkey",
          bridgeUnderlying(tuple),
        ),
      ])
      const sweep = {
        recipient: AztecAddress.fromStringUnsafe(record.plan.address),
        sharedSecretSalt: rotation.sharedSecretSalt,
        resweepable: rotation.deployArgs.resweepable,
        intentHash: rotation.deployArgs.intentHash,
        sipa,
        deployed,
        sipaFactory: sipaFactoryOf(tuple, OxideSipaIntent.AddPasskey),
        intent: OxideSipaIntent.AddPasskey,
        deployArgs: rotation.deployArgs,
        intentData: encodeAddPasskeyIntentData(rotation.intent),
        proofs: encodeAddPasskeyProofs(rotation.signature),
        chainId: BigInt(config.l1ChainId),
        routes: rotationSweepRoutes(tuple, routes),
      }
      const recovery = await noticeboardPostInteractions(
        wallet,
        contractService,
        await rotationEntries(session, keys.secretKey, record, rotation),
      )
      const user = keys.account.getAddress()
      const payer = sponsor.payer ?? user
      // The address is published before it is funded. On a relay deployment the sweep request
      // reverts until then, and a relayer tries it again until its deadline.
      const { interactions: sweeps, relayRequests } = await sipaSweepPublication(
        session.page,
        wallet,
        tuple,
        {
          notifier: token,
          broadcaster: () => registeredBroadcaster(chain, wallet, tuple),
          payer,
          sweep,
          riding: recovery.length,
        },
      )
      const interactions = [...sweeps, ...recovery]
      const innerCalls = (await Promise.all(interactions.map((call) => call.request()))).flatMap(
        (request) => request.calls,
      )
      const { fpcAddress, fpcArtifact, railId, policy, subscribe } = sponsor
      const common = {
        fpcAddress,
        fpcArtifact,
        railId,
        policy,
        user: payer,
        innerCalls,
        classWitnesses: [],
      }
      const payload = subscribe
        ? await buildClaimSubscribePayload({ ...common, gate: subscribe.gate })
        : await buildClaimSponsorPayload(common)

      // NO_FROM: the entrypoint's subscription is the eligibility. The event is sent to this
      // account, and the two-key account reads it once the wallet runs on it.
      const { receipt } = await wallet.sendTx(payload, {
        ...(attempt.operationId ? { operationId: attempt.operationId } : {}),
        onTxHash: async (txHash) => {
          await recordPublishSend(bookkeeping(), record)
          await attempt.onTxHash(txHash, relayRequests)
        },
        from: NO_FROM,
        sendMessagesAs: user,
        additionalScopes: sponsor.payer ? [payer, user] : [user],
        fee: claimFpcSponsoredFee(policy, innerCalls),
      })
      if (subscribe) noteSubscribed({ session, account: keys.account }, fpcAddress, railId)
      session.oweFpcRefuel({ address: fpcAddress, artifact: fpcArtifact })
      return receipt.txHash.toString()
    },
    // The landing's block is what a republish is judged against; a receipt that no longer shows the
    // broadcast in a block records nothing, and the scheduler asks the chain again.
    onLanded: async (job, txHash) => {
      const record = await recordOf(store(), job, now)
      if (record && "deferred" in record) return record
      if (!record || !txHash) return
      const receipt = await wallet.node.getTxReceipt(TxHash.fromString(txHash))
      if (receipt.blockNumber === undefined || isFailedSubmission(receipt))
        throw new WalletError("deposit.broadcastDropped", "the broadcast is not in a block")
      await recordPublishLanded(bookkeeping(), record, receipt.blockNumber)
    },
  }
}
