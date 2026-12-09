import { WalletError } from "@obsidion/core/errors"
import { getOxideToken } from "../../oxide/oxideTokenContract"
/**
 * D3a: publish a registration SIPA to relayers. It rides the account's broadcast rail,
 * `registration-broadcast`, which buys two batches. The first subscribes against the NameClaim,
 * pays for itself and posts the `SIPA` event and the recovery entries; the second sends the sweep
 * once the address holds funds.
 *
 * A batch carries no account call and needs no signature: the account has no setup step, and
 * the subscribe leg's eligibility is the NameClaim. A ticket-funded registration's claim sends it,
 * on this rail or in the claim's own batch.
 *
 * The plain-SIPA analogue is `slotExecutor`'s broadcast; registration rides the same `SIPA` event
 * and sweep broadcast — it is just one more intent (the registration record + its
 * consent/domain/waiver proofs) — and caches the fresh claim here so the subscribe leg can find it
 * (it can't be recovered from the `NameClaimed` log before registration).
 */
import type { Address } from "viem"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import type { ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  assertFactoryDeploysSipa,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  buildSipaSweepBroadcasts,
  claimFpcSponsoredFee,
  encodeRegistrationProofs,
  BroadcasterContract,
  OxideSipaIntent,
  noticeboardPostInteractions,
  sipaFactoryOf,
  type ContractService,
  ensureContractRegisteredInPXE,
  RAIL_REGISTRATION_BROADCAST,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { composeWireNameHash } from "../../core/services/wireDomain"
import { requireTupleField, type RegistrationPageChain } from "./registrationFacts"
import type { RegistrationBroadcastPayload } from "../../oxide/oxideRegistration"

import type { ClaimSponsorDeps } from "../sponsorship/claimSponsorship"
import { readSipaDeployed } from "../deposits/sipaSweep"
import {
  BROADCAST_WAIT_MS,
  broadcastDeferral,
  type BroadcastDeferral,
} from "../deposits/sipaBroadcasts"
import { getSipaSweepTokens, heldSipaSweepTokens } from "../deposits/sipaSweepTokens"
import { bridgeUnderlying } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"

export interface RegistrationBroadcasterDeps {
  wallet: ObsidionWallet
  account: ObsidionAccount
  contractService: ContractService
  /** The bare tag being registered — names the cached NameClaim so the subscribe leg resolves it. */
  handle: string
  /** The session whose NameClaims cache the fresh claim. */
  session: ClaimSponsorDeps["session"]
}

/**
 * Cache the fresh claim so `claimSponsorContext`'s subscribe leg finds it: the name is not yet
 * registered, so it cannot be recovered from the Registry's NameClaimed log. Runs ahead of the
 * registration's broadcast, wherever it is sent.
 */
export async function cacheFreshClaim(
  deps: Pick<RegistrationBroadcasterDeps, "account" | "handle" | "session">,
  payload: RegistrationBroadcastPayload,
): Promise<void> {
  const tuple = await deps.session.page.chain.oxideTuple.read()
  await deps.session.nameClaims.put({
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
  chain: Pick<RegistrationPageChain, "broadcasterArtifact">,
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

/** What the address's own broadcast publishes: whether an earlier one `posted` its recovery entries. */
export interface OwnRegistrationBroadcast {
  posted: boolean
}

/**
 * The calls that publish a registration SIPA: the `SIPA` event to the account, the sweeps the
 * relayer runs, and the recovery entries. A ticket claim funds the address in the transaction that
 * carries them, so it sweeps every token. The address's `own` broadcast sweeps only what the
 * address holds, since a relayer runs a sweep as soon as it sees it, and posts the entries once:
 * with the entries posted and nothing held it has no call. Refuses an address the factory would not
 * deploy. `tokens` are the ones the sweeps drain.
 */
export async function registrationBroadcastCalls(
  deps: Omit<RegistrationBroadcasterDeps, "account" | "handle">,
  payload: RegistrationBroadcastPayload,
  own?: OwnRegistrationBroadcast,
): Promise<{ calls: ContractFunctionInteraction[]; tokens: Address[] }> {
  const { wallet, contractService } = deps
  const { config, chain } = deps.session.page
  // A registration settles on the fee token's row.
  const tuple = await chain.feeTokenBridgeTuple.read()
  const l1 = chain.l1Client()
  const sipaFactory = sipaFactoryOf(tuple, OxideSipaIntent.Registration)
  const tokens = getSipaSweepTokens(
    deps.session.page,
    tuple,
    payload.sipaArgs,
    "registration",
    bridgeUnderlying(tuple),
  )
  const [deployed, broadcaster, token, swept, recovery] = await Promise.all([
    readSipaDeployed(l1, payload.sipaAddress).then(async (deployed) => {
      if (!deployed) {
        await assertFactoryDeploysSipa(l1, {
          sipaFactory,
          deployArgs: payload.sipaArgs,
          intentData: payload.registrationData,
          sipa: payload.sipaAddress,
        })
      }
      return deployed
    }),
    registeredBroadcaster(chain, wallet, tuple),
    getOxideToken(wallet, contractService, requireTupleField(tuple, "l2Token")),
    own ? tokens.then((all) => heldSipaSweepTokens(l1, payload.sipaAddress, all)) : tokens,
    own?.posted ? [] : noticeboardPostInteractions(wallet, contractService, payload.recovery),
  ])
  if (own?.posted && swept.length === 0) return { calls: [], tokens: [] }
  const sweeps = buildSipaSweepBroadcasts(token, broadcaster, {
    recipient: AztecAddress.fromStringUnsafe(payload.recipient),
    sharedSecretSalt: Fr.fromString(payload.sharedSecretSalt),
    resweepable: payload.sipaArgs.resweepable,
    intentHash: payload.sipaArgs.intentHash,
    sipa: payload.sipaAddress,
    deployed,
    sipaFactory,
    deployArgs: payload.sipaArgs,
    intentData: payload.registrationData,
    proofs: encodeRegistrationProofs({
      consentSig: payload.consentSig,
      bootstrap: payload.bootstrap,
      domainAuth: payload.domainAuth,
      signedTerms: payload.signedTerms,
      r1Install: payload.r1Install,
    }),
    operationExecutor: requireTupleField(tuple, "operationExecutor") as Address,
    chainId: BigInt(config.l1ChainId),
    tokens: swept,
  })
  return { calls: [...sweeps, ...recovery], tokens: swept }
}

/**
 * Sends a registration SIPA's broadcast as a sponsored L2 transaction from this session's wallet
 * and account. Resolves with the tx hash once the node took it, or with a deferral while the
 * address's `own` broadcast has no call; a throw is the ledger's to retry, so this never swallows
 * failures.
 */
export function createRegistrationBroadcaster(deps: RegistrationBroadcasterDeps) {
  const { session, wallet, account, contractService } = deps
  return async (
    payload: RegistrationBroadcastPayload,
    attempt: {
      operationId?: string
      /** Saves the hash, with the tokens the broadcast sweeps. */
      onTxHash?: (txHash: string, tokens: readonly Address[]) => Promise<void>
    } = {},
    own?: OwnRegistrationBroadcast,
  ): Promise<string | BroadcastDeferral> => {
    const address = account.getAddress()
    await cacheFreshClaim(deps, payload)
    const [sponsor, { broadcastCalls, tokens }] = await Promise.all([
      session.page.sponsors.context(
        { session, wallet, account, contractService },
        RAIL_REGISTRATION_BROADCAST,
      ),
      registrationBroadcastCalls(deps, payload, own).then(async ({ calls, tokens }) => ({
        broadcastCalls: (
          await Promise.all(calls.map((call) => call.request()))
        ).flatMap((request) => request.calls),
        tokens,
      })),
    ])
    // Its entries are posted and its funds have not arrived: its sweep waits for them.
    if (own?.posted && broadcastCalls.length === 0)
      return broadcastDeferral(session.page.now() + BROADCAST_WAIT_MS)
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
      ...(onTxHash ? { onTxHash: (txHash: string) => onTxHash(txHash, tokens) } : {}),
      from: NO_FROM,
      sendMessagesAs: address,
      additionalScopes: [address],
      fee: claimFpcSponsoredFee(policy, common.innerCalls),
    })
    return receipt.txHash.toString()
  }
}
