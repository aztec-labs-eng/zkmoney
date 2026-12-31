/**
 * Sends the broadcast of one of the account's own deposit addresses once it holds funds: a
 * sponsored L2 batch that sends this wallet the address's `SIPA` event and requests the relay of a
 * sweep for each token the address holds. It needs no user signature: the account's allowance is
 * the eligibility, and a first-ever broadcast opens the allowance in the same tx.
 */
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { BlockNumber, Fr } from "@aztec-labs/aztec.js/fields"
import { getAddress, type Address, type Hex, type PublicClient } from "viem"
import { sipaFactoryFor, sipaGenerationOf } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  MAX_SPONSORED_CALLS,
  RAIL_REGISTERED,
  assertFactoryDeploysSipa,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  buildDepositIntent,
  buildSipaEvent,
  depositSweepGasLimit,
  fetchSipaEvents,
  isIntentDeployArgs,
  OxideSipaIntent,
  readSipaBroadcastTxHashes,
  sipaFactoryOf,
  type ClaimSponsorContext,
  type ObsidionWallet,
  type SipaIntent,
} from "@obsidion/sdk"
import {
  balanceMovingNow,
  BROADCAST_WAIT_MS,
  broadcastDeferral,
  relayOpen,
  relaysOwed,
  readRelays,
  requestSipaSweeps,
  sipaDeployArgCandidates,
  WalletError,
  type BroadcastDeferral,
  type BroadcastExecutor,
  type BroadcastJobOf,
  type BroadcastRelay,
  type BroadcastSentHook,
  type SipaDeposit,
  type SipaRecoverCandidate,
  type Service,
  readSipaDeployed,
  getSipaSweepTokens,
  heldSipaSweepTokens,
  predictSipaCandidate,
  type SipaKeys,
  noteSubscribed,
  getOxideToken,
  requireTupleField,
} from "@obsidion/front-core/headless"
import type { ExecutorSession } from "./rotationBroadcastExecutor"
import { deriveSipa, type SipaPage } from "../deposit/sipaAddresses"

/** What a broadcast publishes for one address. */
export interface SipaPublishInputs {
  address: Address
  user: AztecAddress
  messageSecret: Fr
  intent: SipaIntent
  sipaArgs: SipaRecoverCandidate["args"]
  /** The factory the address deploys through: its SIPA set's. */
  sipaFactory: Address
}

/** Publish inputs read back from a record, with the CREATE2 origin they came from. */
export interface RecordedPublishInputs extends SipaPublishInputs {
  candidate: SipaRecoverCandidate
}

/**
 * The publish inputs an address's record holds, written when the address was derived. An address
 * derived under an earlier key no longer re-derives from `(day, nonce)`, but the user may already
 * have shared it, so it publishes from its record. Null when the record lacks its identity or its
 * intent does not hash to what the address commits to.
 */
export function publishInputsFromRecord(
  record: SipaDeposit | null | undefined,
): RecordedPublishInputs | null {
  if (!record?.origin || !record.messageSecret || !record.recipientHash) return null
  if (!record.recipientL2Address) return null
  const [candidate] = sipaDeployArgCandidates(record, [])
  if (!candidate) return null
  const intent = buildDepositIntent({
    implementation: candidate.args.implementation,
    recipientCommitment: record.recipientHash as Hex,
  })
  if (intent.intentHash.toLowerCase() !== candidate.args.intentHash.toLowerCase()) return null
  return {
    address: getAddress(record.sipaAddress),
    user: AztecAddress.fromStringUnsafe(record.recipientL2Address),
    messageSecret: Fr.fromHexString(record.messageSecret),
    intent,
    sipaArgs: candidate.args,
    sipaFactory: candidate.sipaFactory,
    candidate,
  }
}

/** Whether `sipaFactory` is the deployment's own, and not one of an earlier SIPA set. */
const isCurrentFactory = (sipaFactory: string, tuple: OxideEnvTuple): boolean =>
  sipaFactory.toLowerCase() === sipaFactoryFor(tuple, "deposit")?.toLowerCase()

/**
 * Whether `candidate` deploys through the deployment's factory, or is of one of its earlier SIPA
 * sets.
 */
export function isKnownSipaSet(candidate: SipaRecoverCandidate, tuple: OxideEnvTuple): boolean {
  if (isCurrentFactory(candidate.sipaFactory, tuple)) return true
  const forwardingTable = isIntentDeployArgs(candidate.args)
    ? candidate.args.forwardingTable
    : undefined
  return !!sipaGenerationOf(tuple, {
    sipaFactory: candidate.sipaFactory,
    forwardingTable,
    implementation: candidate.args.implementation,
  })
}

/**
 * What an address that no longer re-derives still publishes: its record, provided the record's args
 * deploy exactly that address under one of the deployment's SIPA sets. An address of another set is
 * not this deployment's to publish; its record stays for recovery.
 */
async function recordedPublishInputs(
  l1: PublicClient,
  record: SipaDeposit | undefined,
  tuple: OxideEnvTuple,
): Promise<SipaPublishInputs | null> {
  const recorded = publishInputsFromRecord(record)
  if (!recorded || !record) return null
  if (!isKnownSipaSet(recorded.candidate, tuple)) return null
  const predicted = await predictSipaCandidate(l1, recorded.candidate)
  return predicted.toLowerCase() === record.sipaAddress.toLowerCase() ? recorded : null
}

/**
 * Whether the address's broadcast mined: its record's recipient, else the account, holds the `SIPA`
 * event its salt names, from `sinceBlock` on when the address is being published again.
 */
async function broadcastLanded(
  session: SlotSession,
  wallet: ObsidionWallet,
  address: string,
  sinceBlock?: number,
): Promise<boolean> {
  const { sipaDeposits, sipaKeys, sipaDiscovery } = session
  const record = await sipaDeposits.get(address)
  const keys = sipaKeys?.get()
  const salt = record?.messageSecret
  if (!salt || keys?.status !== "ready") return false

  await sipaDiscovery().ready()
  const tuple = await session.page.chain.oxideTuple.read()
  // At the chain head, so a broadcast in the last block counts and is not sent again.
  const { value: events } = await wallet.atAnchor(
    () =>
      fetchSipaEvents(
        wallet,
        AztecAddress.fromStringUnsafe(requireTupleField(tuple, "l2Token")),
        record.recipientL2Address
          ? AztecAddress.fromStringUnsafe(record.recipientL2Address)
          : keys.value.recipient,
        sinceBlock === undefined ? undefined : { fromBlock: BlockNumber(sinceBlock) },
      ),
    { fresh: true },
  )
  const wanted = salt.toLowerCase()
  return events.some((event) => event.sharedSecretSalt.toString().toLowerCase() === wanted)
}

/** What an address publishes, and the tokens it holds that a sweep moves. */
async function publishState(
  session: Pick<SlotSession, "page">,
  wallet: ObsidionWallet,
  tuple: OxideEnvTuple,
  keys: SipaKeys,
  record: SipaDeposit,
): Promise<{ inputs: SipaPublishInputs; held: Address[] }> {
  const publicClient = session.page.chain.l1Client()
  const { slot } = record
  // Re-derived from the slot: the second derivation is independent, which makes the equality
  // check below a real check. The user already holds the address and may have shared it, so
  // broadcasting anything else strands whatever they were sent.
  const derived =
    slot && (await deriveSipa(session.page, wallet, tuple, keys, slot.day, slot.nonce))
  const inputs: SipaPublishInputs | null =
    derived && derived.address.toLowerCase() === record.sipaAddress.toLowerCase()
      ? {
          ...derived,
          messageSecret: derived.resolution.messageSecret,
          sipaFactory: sipaFactoryOf(tuple, OxideSipaIntent.Deposit),
        }
      : await recordedPublishInputs(publicClient, record, tuple)
  if (!inputs) throw new WalletError("deposit.addressRetired")
  const all = await getSipaSweepTokens(
    session.page,
    tuple,
    inputs.sipaArgs,
    "deposit",
    requireTupleField(tuple, "token"),
    inputs.sipaFactory,
  )
  return { inputs, held: await heldSipaSweepTokens(publicClient, inputs.address, all) }
}

/**
 * Whether every token the address holds has an awaited request: nothing is left to ask.
 * A broadcast with no requests on record never reads as covered.
 */
async function sweepsCovered(
  session: SlotSession,
  wallet: ObsidionWallet,
  job: BroadcastJobOf<"slot">,
): Promise<boolean> {
  const keys = session.sipaKeys?.get()
  const record = await session.sipaDeposits.get(job.address)
  if (!job.relays || !record || keys?.status !== "ready") return false
  const tuple = await session.page.chain.oxideTuple.read()
  const { chain, now } = session.page
  const [{ held }, read] = await Promise.all([
    publishState(session, wallet, tuple, keys.value, record),
    readRelays(chain.l1Client(), tuple, job.relays, now()),
  ])
  return relaysOwed(job.relays, held, read.ran, read.now).length === 0
}

/**
 * Sponsors the L2 broadcast that publishes the address and requests its sweeps. An address that
 * no longer re-derives, or has no slot on this device, publishes from its record instead; nothing
 * else is published under it. A token whose earlier request is open is not asked again, and one
 * whose request expired is asked with a higher gas limit and tip.
 */
async function broadcastSipa(
  wallet: ObsidionWallet,
  tuple: OxideEnvTuple,
  keys: SipaKeys,
  record: SipaDeposit,
  opts: {
    session: Pick<
      SlotSession,
      "sipaDiscovery" | "subscriptionChecks" | "page" | "contractService" | "oweFpcRefuel"
    >
    sponsor: ClaimSponsorContext
    /** The latest request of each token that an earlier broadcast of the address made. */
    relays: readonly BroadcastRelay[] | undefined
    operationId?: string
    onTxHash: BroadcastSentHook
  },
): Promise<string | BroadcastDeferral> {
  const { session, sponsor, onTxHash } = opts
  const { config, now } = session.page
  const publicClient = session.page.chain.l1Client()

  const contractService = await session.contractService.ready()
  const { inputs, held } = await publishState(session, wallet, tuple, keys, record)
  const { address, user, messageSecret, intent, sipaArgs, sipaFactory } = inputs
  // The funds left since the broadcast was owed: nothing is left to sweep.
  if (held.length === 0) throw new WalletError("deposit.addressRetired")
  const [deployed, read] = await Promise.all([
    readSipaDeployed(publicClient, address),
    readRelays(publicClient, tuple, opts.relays, now()),
  ])
  const owed = relaysOwed(opts.relays, held, read.ran, read.now)
  const deployAndSweep = isCurrentFactory(sipaFactory, tuple)
  // Without `deployAndSweep`, the first request's batch deploys the address and sweeps one token:
  // the others are asked once it ran, since no second batch can deploy it.
  const deploying =
    !deployed &&
    !deployAndSweep &&
    (opts.relays ?? []).some((relay) => relayOpen(relay, read.ran, read.now))
  if (owed.length === 0 || deploying) return broadcastDeferral(now() + BROADCAST_WAIT_MS, "relay")
  if (!deployed && !("recoveryAddress" in sipaArgs)) {
    await assertFactoryDeploysSipa(publicClient, {
      sipaFactory,
      deployArgs: sipaArgs,
      intentData: intent.intentData,
      sipa: address,
    })
  }
  const chainId = BigInt(config.l1ChainId)
  const requested = await requestSipaSweeps(
    session.page,
    { wallet, account: keys.account },
    sponsor,
    {
      sipa: address,
      deployed,
      sipaFactory,
      deployAndSweep,
      deployArgs: sipaArgs,
      intentData: intent.intentData,
      proofs: intent.proofs,
      feeJar: requireTupleField(tuple, "feeJar") as Address,
      gasLimit: (sweep) => depositSweepGasLimit({ chainId, ...sweep }),
      // The `SIPA` event takes one of the batch's calls.
      maxRelays: MAX_SPONSORED_CALLS - 1,
    },
    owed,
  )

  const { fpcAddress, fpcArtifact, railId, subscribe } = sponsor
  // The payer's note pays, else the session account's. The event is still sent to, and read as,
  // the address's account, which a previous account's record names.
  const payer = sponsor.payer ?? keys.recipient
  const scopes = payer.equals(user) ? [user] : [payer, user]
  // The event rides the pinned bridge's token, where this wallet reads its own SIPA events.
  const token = await getOxideToken(wallet, contractService, requireTupleField(tuple, "l2Token"))
  const event = await buildSipaEvent(token, {
    recipient: user,
    sharedSecretSalt: messageSecret,
    resweepable: sipaArgs.resweepable,
    intentHash: intent.intentHash,
  }).request()
  // A first-ever broadcast opens the allowance in this very tx. Later ones spend it.
  const common = {
    fpcAddress,
    fpcArtifact,
    railId,
    user: payer,
    innerCalls: [...event.calls, ...requested.calls],
    charge: requested.charge,
  }
  const payload = subscribe
    ? await buildClaimSubscribePayload({ ...common, gate: subscribe.gate })
    : await buildClaimSponsorPayload(common)
  // NO_FROM: the entrypoint's allowance is the eligibility. The `SIPA` event is sent to this
  // account, so this PXE discovers what it just broadcast. Resolves once mined.
  const { receipt } = await wallet.sendTx(payload, {
    from: NO_FROM,
    sendMessagesAs: user,
    additionalScopes: scopes,
    operationId: opts.operationId,
    onTxHash: (txHash: string) => onTxHash(txHash, requested.tokens, requested.relays),
  })
  if (subscribe) noteSubscribed({ ...opts, account: keys.account }, sponsor)
  session.oweFpcRefuel({ address: fpcAddress, artifact: fpcArtifact })
  return receipt.txHash.toString()
}

/**
 * The session's stores, its SIPA services and the page its addresses derive over: a visitor has
 * no keys.
 */
// Spelled out: a `Pick<Session, "sipaKeys">` here types the services by the tasks that build them.
type SlotSession = ExecutorSession & {
  page: SipaPage
  sipaKeys: Service<SipaKeys> | null
  sipaDiscovery: () => Service<void>
}

/** What the broadcasts task runs for the account's own deposit addresses. */
export function slotExecutor(
  wallet: ObsidionWallet,
  session: SlotSession,
): BroadcastExecutor<BroadcastJobOf<"slot">> {
  return {
    landed: async (job) =>
      (await broadcastLanded(session, wallet, job.address, job.republishSince)) ||
      sweepsCovered(session, wallet, job),
    send: async (job, attempt) => {
      const { sipaDeposits, sipaKeys } = session
      const record = await sipaDeposits.get(job.address)
      if (!record) throw new WalletError("deposit.addressRetired")
      const keys = sipaKeys?.get()
      if (keys?.status !== "ready")
        return broadcastDeferral(session.page.now() + BROADCAST_WAIT_MS, "unlock")
      // The broadcast pays with the note a backup passkey's balance move spends.
      if (await balanceMovingNow(session.backupRotations, keys.value.recipient.toString()))
        return broadcastDeferral(session.page.now() + BROADCAST_WAIT_MS, "balanceMove")
      const tuple = await session.page.chain.oxideTuple.read()

      const contractService = await session.contractService.ready()
      let sponsor: ClaimSponsorContext
      try {
        sponsor = await session.page.sponsors.context(
          { session, wallet, account: keys.value.account, contractService },
          RAIL_REGISTERED,
        )
      } catch (err) {
        if (!(err instanceof WalletError && err.code === "registration.pending")) throw err
        return broadcastDeferral(session.page.now() + BROADCAST_WAIT_MS, "registration")
      }
      return broadcastSipa(wallet, tuple, keys.value, record, {
        session,
        sponsor,
        relays: job.relays,
        operationId: attempt.operationId,
        onTxHash: attempt.onTxHash,
      })
    },
  }
}

/** Txs from `fromBlock` on that broadcast one of `user`'s deposit addresses. */
export async function broadcastTxHashes(
  session: Pick<SlotSession, "sipaDiscovery" | "page">,
  wallet: ObsidionWallet,
  user: AztecAddress,
  fromBlock: number,
): Promise<Set<string>> {
  const tuple = await session.page.chain.oxideTuple.read()

  await session.sipaDiscovery().ready()
  const token = AztecAddress.fromStringUnsafe(requireTupleField(tuple, "l2Token"))
  return readSipaBroadcastTxHashes(wallet, token, user, fromBlock)
}
