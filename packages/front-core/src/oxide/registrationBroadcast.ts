/**
 * D3a: publish a registration SIPA to relayers (registration-fee.md §Relayers). It rides the
 * one-shot `registration-broadcast` rail, so the tx that subscribes against the NameClaim also pays
 * for itself and spends the rail's only use.
 *
 * The batch carries no account call and needs no signature: the account has no setup step, and
 * the subscribe leg's eligibility is the NameClaim. A ticket-funded registration's claim sends it,
 * on this rail or in the claim's own batch.
 *
 * The plain-SIPA analogue is `slotExecutor`'s broadcast; registration rides the same `SIPA` event
 * and sweep broadcast — it is just one more intent (the registration record + its
 * consent/domain/waiver proofs) — and caches the fresh claim here so the subscribe leg can find it
 * (it can't be recovered from the `NameClaimed` log before registration).
 */
import type { Address, PublicClient } from "viem"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import type { ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { BlockNumber } from "@aztec-labs/foundation/branded-types"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { WalletError } from "@obsidion/core/errors"
import { bridgeUnderlying } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  assertSubsidySweepsSipa,
  BroadcasterContract,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  buildSipaSweepBroadcasts,
  claimFpcSponsoredFee,
  encodeLegacyRegistrationProofs,
  encodeRegistrationProofs,
  ensureContractRegisteredInPXE,
  fetchSipaEvents,
  OxideSipaIntent,
  type ClaimSponsorContext,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { composeWireNameHash } from "../core/services/wireDomain"
import { RAIL_REGISTRATION_BROADCAST } from "../core/sponsorship/rails"
import type { NameClaims } from "../engine/nameClaims"
import type { PendingRegistrationRecord } from "../engine/registrationRecord"
import type { SipaDeposits } from "../engine/sipaDeposits"
import type { ChainFacts } from "./chainFacts"
import type { ChainReads } from "./chainReads"
import type { RegistrationBroadcaster, RegistrationBroadcastPayload } from "./oxideRegistration"
import { registeredOxideToken } from "./oxideTokenContract"
import { requireTupleField } from "./oxideTupleField"
import { readSipaDeployed } from "./sipaPredict"
import { getSipaSweepRoutes } from "./sipaSweepRoutes"

/** What sends `account`'s registration broadcast. */
export interface RegistrationBroadcasterDeps {
  wallet: ObsidionWallet
  account: ObsidionAccount
  contractService: ContractService
  /** The bare tag being registered — names the cached NameClaim so the subscribe leg resolves it. */
  handle: string
  /** The page's chain, and the L1 the registration's SIPA lives on. */
  page: {
    config: { l1ChainId: number }
    chain: Pick<ChainFacts, "oxideTuple" | "feeTokenBridgeTuple" | "sipaDeploymentTable"> &
      Pick<ChainReads, "broadcasterArtifact">
    /** A public client on that L1. */
    client(): PublicClient
  }
  /** The NameClaims that cache the fresh claim. */
  nameClaims: Pick<NameClaims, "put">
  /** The named rail's sponsor for `account`, with the subscribe leg its gate takes. */
  sponsor(railName: string): Promise<ClaimSponsorContext>
}

/**
 * Cache the fresh claim so the sponsor's subscribe leg finds it: the name is not yet registered, so
 * it cannot be recovered from the Registry's NameClaimed log. Runs ahead of the registration's
 * broadcast, wherever it is sent.
 */
export async function cacheFreshClaim(
  deps: Pick<RegistrationBroadcasterDeps, "account" | "handle" | "nameClaims" | "page">,
  payload: RegistrationBroadcastPayload,
): Promise<void> {
  const tuple = await deps.page.chain.oxideTuple.read()
  await deps.nameClaims.put({
    address: deps.account.getAddress().toString(),
    handle: deps.handle,
    nameHash: composeWireNameHash(deps.handle, requireTupleField(tuple, "ensDomain")),
    nonce: String(payload.domainAuth.nonce),
    deadline: String(payload.domainAuth.deadline),
    signature: payload.domainAuth.signature,
    // The signed terms ride the record so a later manual sweep prices the same floor.
    ...(payload.signedTerms.signature !== "0x"
      ? {
          terms: {
            fee: String(payload.signedTerms.fee),
            minDeposit: String(payload.signedTerms.minDeposit),
            nonce: String(payload.signedTerms.nonce),
            deadline: String(payload.signedTerms.deadline),
            signature: payload.signedTerms.signature,
          },
        }
      : {}),
  })
}

/**
 * The PXE only simulates calls into contracts it holds an instance + artifact for, and at
 * onboarding nothing else has registered the broadcaster yet (the deposit-discovery mount does,
 * but only once the wallet is open). A PXE that already holds it is not asked again.
 */
export async function registeredBroadcaster(
  chain: Pick<ChainReads, "broadcasterArtifact">,
  wallet: ObsidionWallet,
  tuple: OxideEnvTuple,
): Promise<BroadcasterContract> {
  const address = AztecAddress.fromStringUnsafe(requireTupleField(tuple, "l2Broadcaster"))
  const instance = await wallet.node.getContract(address)
  if (!instance)
    throw new WalletError("config.invalid", `Broadcaster instance not found at ${address}`)
  const artifact = await chain.broadcasterArtifact(wallet, address, instance)
  // The instance is read once: the registration takes the one the artifact lookup used.
  await ensureContractRegisteredInPXE(
    wallet.pxe,
    { getContract: async () => instance },
    address,
    async () => artifact,
  )
  return BroadcasterContract.at(address, artifact, wallet as never)
}

/**
 * The calls that publish a registration SIPA: the `SIPA` event to the account and the sweeps the
 * relayer runs. Its own broadcast sends them, and so does a ticket claim batch that carries them.
 * Refuses an address the subsidy would not sweep.
 */
export async function registrationBroadcastCalls(
  deps: Pick<RegistrationBroadcasterDeps, "wallet" | "contractService" | "page">,
  payload: RegistrationBroadcastPayload,
): Promise<ContractFunctionInteraction[]> {
  const { wallet, contractService, page } = deps
  // A registration settles on the fee token's row, so it sweeps through that bridge.
  const tuple = await page.chain.feeTokenBridgeTuple.read()
  const l1 = page.client()
  const routes = getSipaSweepRoutes(
    page,
    tuple,
    payload.sipaArgs,
    "registration",
    bridgeUnderlying(tuple),
  )
  const [deployed, broadcaster, token, sweepRoutes] = await Promise.all([
    readSipaDeployed(l1, payload.sipaAddress).then(async (deployed) => {
      if (!deployed && !("recoveryAddress" in payload.sipaArgs)) {
        await assertSubsidySweepsSipa(l1, {
          routes: await routes,
          sipaFactory: requireTupleField(tuple, "sipaFactory") as Address,
          intent: OxideSipaIntent.Registration,
          deployArgs: payload.sipaArgs,
          intentData: payload.registrationData,
          sipa: payload.sipaAddress,
        })
      }
      return deployed
    }),
    registeredBroadcaster(page.chain, wallet, tuple),
    registeredOxideToken(wallet, contractService, requireTupleField(tuple, "l2Token")),
    routes,
  ])
  return buildSipaSweepBroadcasts(token, broadcaster, {
    recipient: AztecAddress.fromStringUnsafe(payload.recipient),
    sharedSecretSalt: Fr.fromString(payload.sharedSecretSalt),
    resweepable: payload.sipaArgs.resweepable,
    intentHash: payload.sipaArgs.intentHash,
    sipa: payload.sipaAddress,
    deployed,
    sipaFactory: requireTupleField(tuple, "sipaFactory") as Address,
    intent: OxideSipaIntent.Registration,
    deployArgs: payload.sipaArgs,
    intentData: payload.registrationData,
    proofs: ("recoveryAddress" in payload.sipaArgs
      ? encodeLegacyRegistrationProofs
      : encodeRegistrationProofs)({
      consentSig: payload.consentSig,
      bootstrap: payload.bootstrap,
      domainAuth: payload.domainAuth,
      signedTerms: payload.signedTerms,
      r1Install: payload.r1Install,
    }),
    operationExecutor: requireTupleField(tuple, "operationExecutor") as Address,
    chainId: BigInt(page.config.l1ChainId),
    routes: sweepRoutes,
  })
}

/**
 * A {@link RegistrationBroadcaster} bound to a wallet + account. Resolves with the tx hash once the
 * node took it; a throw is the ledger's to retry, so this never swallows failures.
 */
export function createRegistrationBroadcaster(
  deps: RegistrationBroadcasterDeps,
): RegistrationBroadcaster {
  const { wallet, account } = deps
  return async (payload: RegistrationBroadcastPayload, attempt = {}) => {
    const address = account.getAddress()
    await cacheFreshClaim(deps, payload)
    const [sponsor, broadcastCalls] = await Promise.all([
      deps.sponsor(RAIL_REGISTRATION_BROADCAST),
      registrationBroadcastCalls(deps, payload).then(async (interactions) =>
        (
          await Promise.all(interactions.map((call) => call.request()))
        ).flatMap((request) => request.calls),
      ),
    ])
    const { fpcAddress, fpcArtifact, railId, policy, subscribe } = sponsor

    const common = {
      fpcAddress,
      fpcArtifact,
      railId,
      policy,
      user: address,
      innerCalls: broadcastCalls,
      classWitnesses: [],
    }
    const txPayload = subscribe
      ? await buildClaimSubscribePayload({ ...common, gate: subscribe.gate })
      : await buildClaimSponsorPayload(common)

    const { operationId, onTxHash } = attempt
    // NO_FROM: eligibility is the entrypoint's subscription, not a user signature over the
    // broadcast. The subscribe leg reads this account's notes, and the `SIPA` event is sent to it.
    // Resolves once mined, so the next scheduler step finds it included.
    const { receipt } = await wallet.sendTx(txPayload, {
      ...(operationId ? { operationId } : {}),
      ...(onTxHash ? { onTxHash } : {}),
      from: NO_FROM,
      sendMessagesAs: address,
      additionalScopes: [address],
      fee: claimFpcSponsoredFee(policy, common.innerCalls),
    })
    return receipt.txHash.toString()
  }
}

/**
 * `createRegistrationBroadcaster` once the registration rail can sponsor the account. Its caller asks
 * before it picks a payload, so a rail that cannot pay costs no re-signed claim. The sponsor is the
 * check, and the leg it builds is dropped: the send's leg reads the fresh claim the send caches.
 */
export async function readyRegistrationBroadcaster(
  deps: RegistrationBroadcasterDeps,
): Promise<RegistrationBroadcaster> {
  await deps.sponsor(RAIL_REGISTRATION_BROADCAST)
  return createRegistrationBroadcaster(deps)
}

/**
 * Whether the record's broadcast mined, from `sinceBlock` on when given (a republish): the `SIPA`
 * event it sends this wallet is in the PXE, matched by the salt the deposit rail seeded. Throws when
 * it cannot tell (an unseeded record, a failed event read) so the tick spends nothing.
 */
export async function registrationBroadcastSeen(
  deposits: Pick<SipaDeposits, "get">,
  record: PendingRegistrationRecord,
  { chain }: { chain: Pick<ChainFacts, "oxideTuple"> },
  wallet: ObsidionWallet,
  sinceBlock?: number,
): Promise<boolean> {
  const salt = (await deposits.get(record.sipaAddress))?.messageSecret
  if (!salt)
    throw new WalletError("unknown", `registration deposit ${record.sipaAddress} is not seeded`)
  const tuple = await chain.oxideTuple.read()
  const events = await fetchSipaEvents(
    wallet,
    AztecAddress.fromStringUnsafe(requireTupleField(tuple, "l2Token")),
    AztecAddress.fromStringUnsafe(record.l2Address),
    sinceBlock === undefined ? undefined : { fromBlock: BlockNumber(sinceBlock) },
  )
  const wanted = salt.toLowerCase()
  return events.some((event) => event.sharedSecretSalt.toString().toLowerCase() === wanted)
}
