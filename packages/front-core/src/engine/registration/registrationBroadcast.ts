/**
 * Publishes a registration's deposit address on the `registration` rail, whose allowance pays both
 * of a sign-up's batches. The first subscribes against the NameClaim and posts the recovery entries
 * beside the `SIPA` event. Each batch asks a relayer to sweep one token the address holds, once that
 * sweep runs on L1: the name registers once, so one sweep can land, and a request cannot wait for
 * funds.
 *
 * A batch carries no account call and needs no signature. The fresh claim is cached here, because
 * the `NameClaimed` log the subscribe leg would read does not exist before registration. A ticket
 * claim sends the first batch's calls in its own transaction.
 */
import { size, type Address, type PublicClient } from "viem"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import type { ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { callSimulates } from "@obsidion/l1-contracts/l1_call.js"
import {
  RAIL_REGISTRATION,
  OxideSipaIntent,
  assertFactoryDeploysSipa,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  buildSipaEvent,
  encodeRegistrationProofs,
  noticeboardPostInteractions,
  planSipaSweeps,
  registrationGasLimit,
  sipaFactoryOf,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
  type SipaSweepParams,
} from "@obsidion/sdk"
import { composeWireNameHash } from "../../core/services/wireDomain"
import type { RegistrationBroadcastPayload } from "../../oxide/oxideRegistration"
import { getOxideToken } from "../../oxide/oxideTokenContract"
import { registrationRelaysOwed, type BroadcastRelay } from "../deposits/broadcastRelays"
import {
  BROADCAST_WAIT_MS,
  broadcastDeferral,
  type BroadcastDeferral,
  type BroadcastSentHook,
} from "../deposits/sipaBroadcasts"
import { readSipaDeployed } from "../deposits/sipaSweep"
import {
  requestSipaSweeps,
  sipaSweepTokens,
  sipaSweepsOwed,
  type OwedSweep,
} from "../deposits/sipaSweepTokens"
import { noteSubscribed, type ClaimSponsorDeps } from "../sponsorship/claimSponsorship"
import {
  requireTupleField,
  type RegistrationConfig,
  type RegistrationPageChain,
} from "./registrationFacts"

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
 * The L1 time the sweep stops taking `payload`, in seconds: its claim's deadline, or its signed
 * terms' if sooner.
 */
export function registrationPayloadDeadline(payload: RegistrationBroadcastPayload): number {
  const claim = payload.domainAuth.deadline
  const terms = payload.signedTerms.deadline
  return Number(terms > 0n && terms < claim ? terms : claim)
}

/**
 * The tokens a registration's address holds, any one of which needs a sweep request: none while a
 * request of `relays` can still run. A registration settles on the fee token's row, so its tokens
 * need no payload to name.
 */
export async function registrationSweepsOwed(
  page: {
    config: Pick<RegistrationConfig, "l1ChainId">
    chain: Pick<RegistrationPageChain, "feeTokenBridgeTuple" | "sipaDeploymentTable" | "l1Client">
    now(): number
  },
  sipa: Address,
  relays: readonly BroadcastRelay[] | undefined,
): Promise<OwedSweep[]> {
  const tuple = await page.chain.feeTokenBridgeTuple.read()
  const table = await page.chain
    .sipaDeploymentTable(requireTupleField(tuple, "forwardingTable"))
    .read()
  const tokens = sipaSweepTokens(table, page.config.l1ChainId, "registration")
  return sipaSweepsOwed(page, tuple, sipa, tokens, relays, registrationRelaysOwed)
}

type PublishDeps = Omit<RegistrationBroadcasterDeps, "account" | "handle">

/** Whether the registration's SIPA has code. Refuses an address its factory would not deploy. */
async function readDeployable(
  l1: PublicClient,
  sipaFactory: Address,
  payload: RegistrationBroadcastPayload,
): Promise<boolean> {
  const deployed = await readSipaDeployed(l1, payload.sipaAddress)
  if (!deployed) {
    await assertFactoryDeploysSipa(l1, {
      sipaFactory,
      deployArgs: payload.sipaArgs,
      intentData: payload.registrationData,
      sipa: payload.sipaAddress,
    })
  }
  return deployed
}

/** The `SIPA` event to the account and, unless `posted`, the recovery entries. */
async function publishCalls(
  { wallet, contractService }: PublishDeps,
  tuple: OxideEnvTuple,
  payload: RegistrationBroadcastPayload,
  posted: boolean,
): Promise<ContractFunctionInteraction[]> {
  const [token, recovery] = await Promise.all([
    getOxideToken(wallet, contractService, requireTupleField(tuple, "l2Token")),
    posted ? [] : noticeboardPostInteractions(wallet, contractService, payload.recovery),
  ])
  const event = buildSipaEvent(token, {
    recipient: AztecAddress.fromStringUnsafe(payload.recipient),
    sharedSecretSalt: Fr.fromString(payload.sharedSecretSalt),
    resweepable: payload.sipaArgs.resweepable,
    intentHash: payload.sipaArgs.intentHash,
  })
  return [event, ...recovery]
}

/** The function calls of `interactions`, in order. */
const callsOf = async (interactions: ContractFunctionInteraction[]) =>
  (await Promise.all(interactions.map((call) => call.request()))).flatMap(({ calls }) => calls)

/**
 * The calls a ticket claim carries to publish a registration's address: the `SIPA` event and the
 * recovery entries. It requests no sweep, because the claim funds the address later, through an L1
 * withdrawal: the address's own broadcast requests it once the funds arrive. Refuses an address the
 * factory would not deploy.
 */
export async function registrationBroadcastCalls(
  deps: PublishDeps,
  payload: RegistrationBroadcastPayload,
): Promise<ContractFunctionInteraction[]> {
  const { chain } = deps.session.page
  // A registration settles on the fee token's row.
  const tuple = await chain.feeTokenBridgeTuple.read()
  const sipaFactory = sipaFactoryOf(tuple, OxideSipaIntent.Registration)
  const [calls] = await Promise.all([
    publishCalls(deps, tuple, payload, false),
    readDeployable(chain.l1Client(), sipaFactory, payload),
  ])
  return calls
}

/** The first of `owed` whose sweep runs on L1 now. One of too little to register reverts. */
async function runnableSweep(
  l1: PublicClient,
  sweep: Omit<SipaSweepParams, "tokens">,
  owed: readonly OwedSweep[],
): Promise<OwedSweep | undefined> {
  for (const next of owed) {
    const [relay] = planSipaSweeps({ ...sweep, tokens: [next.token] }).relays
    if (relay && (await callSimulates(l1, relay.call))) return next
  }
  return undefined
}

/** What one broadcast of a registration's address carries beside its `SIPA` event. */
export interface RegistrationPublish {
  /** An earlier broadcast posted the recovery entries. */
  posted: boolean
  /** The held tokens, one of which it requests a sweep of. */
  sweeps: readonly OwedSweep[]
}

/**
 * Sends a registration's broadcast as a sponsored L2 transaction from this session's wallet and
 * account, and resolves with its hash once it is mined. With no `publish` it carries the event and
 * the recovery entries alone. A deferral while there is nothing to send: the entries are posted, and
 * no held token pays for the registration. A throw is the ledger's to retry, so this never swallows
 * failures.
 */
export function createRegistrationBroadcaster(deps: RegistrationBroadcasterDeps) {
  const { session, wallet, account, contractService } = deps
  return async (
    payload: RegistrationBroadcastPayload,
    attempt: {
      operationId?: string
      /** Saves the hash, with the tokens the broadcast sweeps and its requests for them. */
      onTxHash?: BroadcastSentHook
    } = {},
    publish: RegistrationPublish = { posted: false, sweeps: [] },
  ): Promise<string | BroadcastDeferral> => {
    const { config, chain } = session.page
    const address = account.getAddress()
    await cacheFreshClaim(deps, payload)
    // A registration settles on the fee token's row.
    const tuple = await chain.feeTokenBridgeTuple.read()
    const l1 = chain.l1Client()
    const sipaFactory = sipaFactoryOf(tuple, OxideSipaIntent.Registration)
    const chainId = BigInt(config.l1ChainId)
    const keyMetadataBytes = payload.r1Install.keys.map(({ metadata }) => size(metadata))
    const sweep: Omit<SipaSweepParams, "tokens"> = {
      sipa: payload.sipaAddress,
      deployed: await readDeployable(l1, sipaFactory, payload),
      sipaFactory,
      deployAndSweep: true,
      deployArgs: payload.sipaArgs,
      intentData: payload.registrationData,
      proofs: encodeRegistrationProofs({
        consentSig: payload.consentSig,
        bootstrap: payload.bootstrap,
        domainAuth: payload.domainAuth,
        signedTerms: payload.signedTerms,
        r1Install: payload.r1Install,
      }),
      feeJar: requireTupleField(tuple, "feeJar") as Address,
      gasLimit: ({ token }) => registrationGasLimit({ chainId, token, keyMetadataBytes }),
      maxRelays: 1,
    }
    const runnable = await runnableSweep(l1, sweep, publish.sweeps)
    if (publish.posted && !runnable)
      return broadcastDeferral(session.page.now() + BROADCAST_WAIT_MS, "relay")

    const [sponsor, calls] = await Promise.all([
      session.page.sponsors.context(
        { session, wallet, account, contractService },
        RAIL_REGISTRATION,
      ),
      publishCalls(deps, tuple, payload, publish.posted).then(callsOf),
    ])
    const requested = await requestSipaSweeps(
      session.page,
      { wallet, account },
      sponsor,
      sweep,
      runnable ? [runnable] : [],
    )
    // No relayer can run a sweep once its claim or its signed terms lapse.
    const lapses = registrationPayloadDeadline(payload)
    const relays = requested.relays.map((relay) => ({
      ...relay,
      deadline: Math.min(relay.deadline, lapses),
    }))

    const { fpcAddress, fpcArtifact, railId, subscribe } = sponsor
    // The payer's note pays, else this account's. The event is sent to, and read as, this account.
    const payer = sponsor.payer ?? address
    const common = {
      fpcAddress,
      fpcArtifact,
      railId,
      user: payer,
      innerCalls: [...calls, ...requested.calls],
      charge: requested.charge,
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
      ...(onTxHash
        ? { onTxHash: (txHash: string) => onTxHash(txHash, requested.tokens, relays) }
        : {}),
      from: NO_FROM,
      sendMessagesAs: address,
      additionalScopes: payer.equals(address) ? [address] : [payer, address],
    })
    if (subscribe) noteSubscribed({ session, account }, sponsor)
    return receipt.txHash.toString()
  }
}
