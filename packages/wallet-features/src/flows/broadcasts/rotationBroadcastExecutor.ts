/**
 * A backup passkey rotation's deposit-address broadcast on the ledger: the `SIPA` event to the
 * two-key account, the recovery entries for the two-key set and a relay request for the sweep of
 * each token the address holds, sponsored on the registered rail. The funding goes out after the
 * first one lands, so that one requests no sweep: the rotation flow publishes again once the
 * funding is at the address. A token whose earlier request is awaited is not asked again. Each
 * attempt is counted on the rotation's record, with its hash, before the node takes it, and each
 * landing written back; the flow's bound on that count decides when a funded, unswept address is
 * given up on. An attempt that dies before its hash sent nothing and is not counted. An address of
 * another SIPA set is not published: no sweep through this deployment's factory moves its funds.
 */
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { TxHash } from "@aztec-labs/aztec.js/tx"
import { bridgeUnderlying } from "@obsidion/core/oxide"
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
  recordPublishDropped,
  recordPublishLanded,
  recordPublishSend,
  type BackupRotationRecord,
  type BackupRotations,
  type BroadcastDeferral,
  type BroadcastExecutor,
  type BroadcastJobOf,
  type BroadcastRelay,
  type Session,
  type Task,
  readSipaDeployed,
  getSipaSweepTokens,
  requestSipaSweeps,
  sipaSweepsOwed,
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
  MAX_SPONSORED_CALLS,
  RAIL_REGISTERED,
  addPasskeyGasLimit,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  buildSipaEvent,
  encodeAddPasskeyIntentData,
  encodeAddPasskeyProofs,
  isIntentDeployArgs,
  noticeboardPostInteractions,
  OxideSipaIntent,
  predictSipaAddress,
  type RecoveryEntry,
  sipaFactoryOf,
  type ObsidionWallet,
  type PersistedRotation,
} from "@obsidion/sdk"
import type { Address, PublicClient } from "viem"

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
 * `funded`: the address was funded at `at`, and only a landing at or past block `since` settles it.
 */
export async function oweRotationBroadcast(
  session: RotationSession,
  owner: string,
  sipaAddress: string,
  funded?: { since: number; at: number },
): Promise<void> {
  const { sipaDeposits, tasks, wake } = session
  await sipaDeposits.oweBroadcast(sipaAddress, {
    kind: "deposit",
    source: { type: "rotation", owner },
    ...(funded && { republishSince: funded.since, fundedAt: funded.at }),
  })
  void wake(tasks.sipaBroadcasts)
}

const ended = () => new WalletError("deposit.addressRetired", "backup passkey attempt ended")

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

/** Whether `sipaFactory`, a factory of clones, deploys the rotation's address. */
async function deploysRotation(
  l1: PublicClient,
  sipaFactory: Address,
  { deployArgs, sipa }: PersistedRotation,
): Promise<boolean> {
  if (isIntentDeployArgs(deployArgs)) return false
  const predicted = await predictSipaAddress(l1, sipaFactory, deployArgs)
  return predicted.toLowerCase() === sipa.toLowerCase()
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
  /** The tokens the rotation's address holds that no request of `relays` is awaited for. */
  const sweepsOwed = async (
    tuple: OxideEnvTuple,
    rotation: PersistedRotation,
    relays: readonly BroadcastRelay[] | undefined,
  ) =>
    sipaSweepsOwed(
      session.page,
      tuple,
      rotation.sipa,
      await getSipaSweepTokens(
        session.page,
        tuple,
        rotation.deployArgs,
        "add-passkey",
        bridgeUnderlying(tuple),
      ),
      relays,
    )
  return {
    landed: async (job) => {
      const record = await recordOf(store(), job, now)
      if (!record || "deferred" in record) return false
      if (publishLanded(record, job.republishSince ?? 0)) return true
      // An awaited request for every token the address holds: nothing is left to ask.
      // A job with no requests on record never reads as covered.
      if (!job.relays) return false
      const tuple = await session.page.chain.feeTokenBridgeTuple.read()
      return (await sweepsOwed(tuple, signedRotation(record), job.relays)).length === 0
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
      const tuple = await chain.feeTokenBridgeTuple.read()
      const l1 = chain.l1Client()
      const sipaFactory = sipaFactoryOf(tuple, OxideSipaIntent.AddPasskey)
      // Another SIPA set minted the address: this factory's sweep would move nothing.
      if (!(await deploysRotation(l1, sipaFactory, rotation)))
        throw new WalletError("deposit.addressRetired", "the address is another SIPA set's")
      const owed = await sweepsOwed(tuple, rotation, job.relays)
      // The first broadcast publishes the address ahead of its funding. A later one only requests
      // sweeps: with none to request, it waits for funds, or for a request to run or expire.
      if (owed.length === 0 && publishLanded(record, 0))
        return broadcastDeferral(now() + BROADCAST_WAIT_MS, "relay")

      const contractService = await session.contractService.ready()
      const sponsorDeps = { session, wallet, account: keys.account, contractService }
      const sipa = rotation.sipa
      const [sponsor, token, deployed] = await Promise.all([
        sponsorDeps.session.page.sponsors.context(sponsorDeps, RAIL_REGISTERED),
        getOxideToken(wallet, contractService, requireTupleField(tuple, "l2Token")),
        readSipaDeployed(l1, sipa),
      ])
      const event = buildSipaEvent(token, {
        recipient: AztecAddress.fromStringUnsafe(record.plan.address),
        sharedSecretSalt: rotation.sharedSecretSalt,
        resweepable: rotation.deployArgs.resweepable,
        intentHash: rotation.deployArgs.intentHash,
      })
      const recovery = await noticeboardPostInteractions(
        wallet,
        contractService,
        await rotationEntries(session, keys.secretKey, record, rotation),
      )
      const requests = await Promise.all([event, ...recovery].map((call) => call.request()))
      const calls = requests.flatMap((request) => request.calls)
      const chainId = BigInt(config.l1ChainId)
      const requested = await requestSipaSweeps(
        session.page,
        { wallet, account: keys.account },
        sponsor,
        {
          sipa,
          deployed,
          sipaFactory,
          deployAndSweep: true,
          deployArgs: rotation.deployArgs,
          intentData: encodeAddPasskeyIntentData(rotation.intent),
          proofs: encodeAddPasskeyProofs(rotation.signature),
          feeJar: requireTupleField(tuple, "feeJar") as Address,
          gasLimit: ({ token }) => addPasskeyGasLimit({ chainId, token }),
          // The event and the recovery entries take the batch's other calls.
          maxRelays: MAX_SPONSORED_CALLS - calls.length,
        },
        owed,
      )
      const { fpcAddress, fpcArtifact, railId, subscribe } = sponsor
      const user = keys.account.getAddress()
      const payer = sponsor.payer ?? user
      const common = {
        fpcAddress,
        fpcArtifact,
        railId,
        user: payer,
        innerCalls: [...calls, ...requested.calls],
        charge: requested.charge,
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
          await attempt.onTxHash(txHash, requested.tokens, requested.relays)
        },
        from: NO_FROM,
        sendMessagesAs: user,
        additionalScopes: sponsor.payer ? [payer, user] : [user],
      })
      if (subscribe) noteSubscribed({ session, account: keys.account }, sponsor)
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
    // No landing at or past the job's floor came before this send, so any there is the dropped one.
    onDropped: async (job) => {
      const record = await recordOf(store(), job, now)
      const since = job.republishSince ?? 0
      if (!record || "deferred" in record || !publishLanded(record, since)) return
      await recordPublishDropped(bookkeeping(), record, since)
    },
  }
}
