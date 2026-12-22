import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { BlockNumber, Fr } from "@aztec-labs/aztec.js/fields"
import { getAddress, type Address, type Hex, type PublicClient } from "viem"
import { sipaFactoryFor, sipaGenerationOf } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  RAIL_REGISTERED,
  assertSubsidySweepsSipa,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  buildDepositIntent,
  buildSipaSweepBroadcasts,
  claimFpcSponsoredFee,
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
  sipaDeployArgCandidates,
  WalletError,
  type BroadcastExecutor,
  type BroadcastJobOf,
  type SipaDeposit,
  type SipaRecoverCandidate,
  type Service,
  readSipaDeployed,
  getSipaSweepRoutes,
  predictSipaCandidate,
  type SipaDiscovery,
  type SipaKeys,
  noteSubscribed,
  getOxideToken,
  requireTupleField,
} from "@obsidion/front-core/headless"
import type { ExecutorSession } from "./rotationBroadcastExecutor"
import { deriveSipa, sipaPoolDeployment, type SipaPage } from "../deposit/sipaAddresses"

export interface SipaPublishInputs {
  address: Address
  user: AztecAddress
  messageSecret: Fr
  intent: SipaIntent
  sipaArgs: SipaRecoverCandidate["args"]
  sipaFactory: Address
}

export interface RecordedPublishInputs extends SipaPublishInputs {
  candidate: SipaRecoverCandidate
}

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

export function isKnownSipaSet(candidate: SipaRecoverCandidate, tuple: OxideEnvTuple): boolean {
  const current = sipaFactoryFor(tuple, "deposit")
  if (candidate.sipaFactory.toLowerCase() === current?.toLowerCase()) return true
  const forwardingTable = isIntentDeployArgs(candidate.args)
    ? candidate.args.forwardingTable
    : undefined
  return !!sipaGenerationOf(tuple, {
    sipaFactory: candidate.sipaFactory,
    forwardingTable,
    implementation: candidate.args.implementation,
  })
}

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

async function broadcastSipa(
  wallet: ObsidionWallet,
  tuple: OxideEnvTuple,
  keys: SipaKeys,
  record: SipaDeposit,
  slot: { day: number; nonce: number } | undefined,
  opts: {
    session: Pick<
      SlotSession,
      "sipaDiscovery" | "subscriptionChecks" | "page" | "contractService" | "oweFpcRefuel"
    >
    sponsor: ClaimSponsorContext
    operationId?: string
    onTxHash?: (txHash: string, tokens: readonly Address[]) => Promise<void>
  },
): Promise<string> {
  const { config } = opts.session.page
  const publicClient = opts.session.page.chain.l1Client()

  const contractService = await opts.session.contractService.ready()
  const derived =
    slot && (await deriveSipa(opts.session.page, wallet, tuple, keys, slot.day, slot.nonce))
  const inputs: SipaPublishInputs | null =
    derived && derived.address.toLowerCase() === record.sipaAddress.toLowerCase()
      ? {
          ...derived,
          messageSecret: derived.resolution.messageSecret,
          sipaFactory: sipaFactoryOf(tuple, OxideSipaIntent.Deposit),
        }
      : await recordedPublishInputs(publicClient, record, tuple)
  if (!inputs) throw new WalletError("deposit.addressRetired")
  const { address, user, messageSecret, intent, sipaArgs, sipaFactory } = inputs
  const [deployed, routes] = await Promise.all([
    readSipaDeployed(publicClient, address),
    getSipaSweepRoutes(
      opts.session.page,
      tuple,
      sipaArgs,
      "deposit",
      requireTupleField(tuple, "token"),
      sipaFactory,
    ),
  ])
  if (!deployed && !("recoveryAddress" in sipaArgs)) {
    await assertSubsidySweepsSipa(publicClient, {
      routes,
      sipaFactory,
      intent: OxideSipaIntent.Deposit,
      deployArgs: sipaArgs,
      intentData: intent.intentData,
      sipa: address,
    })
  }
  const { sponsor, onTxHash } = opts
  const { fpcAddress, fpcArtifact, railId, policy, subscribe } = sponsor
  const payer = sponsor.payer ?? keys.recipient
  const scopes = payer.equals(user) ? [user] : [payer, user]
  const token = await getOxideToken(wallet, contractService, requireTupleField(tuple, "l2Token"))

  const { broadcaster } = await opts.session.sipaDiscovery().ready()
  const interactions = buildSipaSweepBroadcasts(token, broadcaster, {
    recipient: user,
    sharedSecretSalt: messageSecret,
    resweepable: sipaArgs.resweepable,
    intentHash: intent.intentHash,
    sipa: address,
    deployed,
    sipaFactory,
    intent: OxideSipaIntent.Deposit,
    deployArgs: sipaArgs,
    intentData: intent.intentData,
    proofs: intent.proofs,
    operationExecutor: requireTupleField(tuple, "operationExecutor") as Address,
    chainId: BigInt(config.l1ChainId),
    routes,
  })
  const broadcastCalls = (await Promise.all(interactions.map((call) => call.request()))).flatMap(
    (payload) => payload.calls,
  )
  const common = {
    fpcAddress,
    fpcArtifact,
    railId,
    policy,
    user: payer,
    innerCalls: broadcastCalls,
    classWitnesses: [],
  }
  const payload = subscribe
    ? await buildClaimSubscribePayload({ ...common, gate: subscribe.gate })
    : await buildClaimSponsorPayload(common)
  const { receipt } = await wallet.sendTx(payload, {
    from: NO_FROM,
    sendMessagesAs: user,
    additionalScopes: scopes,
    fee: claimFpcSponsoredFee(policy, common.innerCalls),
    operationId: opts.operationId,
    ...(onTxHash
      ? {
          onTxHash: (txHash: string) =>
            onTxHash(
              txHash,
              routes.map((r) => r.token),
            ),
        }
      : {}),
  })
  if (subscribe) noteSubscribed({ ...opts, account: keys.account }, fpcAddress, railId)
  opts.session.oweFpcRefuel({ address: fpcAddress, artifact: fpcArtifact })
  return receipt.txHash.toString()
}

type SlotSession = ExecutorSession & {
  page: SipaPage
  sipaKeys: Service<SipaKeys> | null
  sipaDiscovery: () => Service<SipaDiscovery>
}

export function slotExecutor(
  wallet: ObsidionWallet,
  session: SlotSession,
): BroadcastExecutor<BroadcastJobOf<"slot">> {
  return {
    landed: (job) => broadcastLanded(session, wallet, job.address, job.republishSince),
    send: async (job, attempt) => {
      const { sipaDeposits, sipaKeys } = session
      const record = await sipaDeposits.get(job.address)
      if (!record) throw new WalletError("deposit.addressRetired")
      const keys = sipaKeys?.get()
      if (keys?.status !== "ready")
        return broadcastDeferral(session.page.now() + BROADCAST_WAIT_MS, "unlock")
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
      if (job.kind === "pool" && record.slot?.deployment !== sipaPoolDeployment(tuple))
        throw new WalletError("deposit.addressRetired")
      return broadcastSipa(wallet, tuple, keys.value, record, record.slot, {
        session,
        sponsor,
        operationId: attempt.operationId,
        onTxHash: attempt.onTxHash,
      })
    },
  }
}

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
