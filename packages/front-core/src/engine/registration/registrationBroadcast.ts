/**
 * Publishes a registration's deposit address on the `registration` rail: a batch with the `SIPA`
 * event and the recovery entries, paid from an allowance the NameClaim opens. It requests no sweep.
 * The rail relays nothing, because the user has not paid yet: `requestRegistrationSweep` asks for
 * the sweep once they have.
 *
 * The batch carries no account call and needs no signature. The fresh claim is cached here, because
 * the `NameClaimed` log the subscribe leg would read does not exist before registration. A ticket
 * claim sends the batch's calls in its own transaction.
 */
import type { Address, PublicClient } from "viem"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import type { ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  RAIL_REGISTRATION,
  OxideSipaIntent,
  assertFactoryDeploysSipa,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  buildSipaEvent,
  noticeboardPostInteractions,
  sipaFactoryOf,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { composeWireNameHash } from "../../core/services/wireDomain"
import type { RegistrationBroadcastPayload } from "../../oxide/oxideRegistration"
import { getOxideToken } from "../../oxide/oxideTokenContract"
import type { BroadcastSentHook } from "../deposits/sipaBroadcasts"
import { readSipaDeployed } from "../deposits/sipaSweep"
import { noteSubscribed, type ClaimSponsorDeps } from "../sponsorship/claimSponsorship"
import { requireTupleField } from "./registrationFacts"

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

type PublishDeps = Omit<RegistrationBroadcasterDeps, "account" | "handle">

/** Whether the registration's SIPA has code. Refuses an address its factory would not deploy. */
export async function readRegistrationDeployed(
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

/** The `SIPA` event that tells the account its registration's address was published. */
export async function registrationSipaEvent(
  { wallet, contractService }: Pick<PublishDeps, "wallet" | "contractService">,
  tuple: OxideEnvTuple,
  payload: RegistrationBroadcastPayload,
): Promise<ContractFunctionInteraction> {
  const token = await getOxideToken(wallet, contractService, requireTupleField(tuple, "l2Token"))
  return buildSipaEvent(token, {
    recipient: AztecAddress.fromStringUnsafe(payload.recipient),
    sharedSecretSalt: Fr.fromString(payload.sharedSecretSalt),
    resweepable: payload.sipaArgs.resweepable,
    intentHash: payload.sipaArgs.intentHash,
  })
}

/** The `SIPA` event and the recovery entries. */
async function publishCalls(
  deps: PublishDeps,
  tuple: OxideEnvTuple,
  payload: RegistrationBroadcastPayload,
): Promise<ContractFunctionInteraction[]> {
  const [event, recovery] = await Promise.all([
    registrationSipaEvent(deps, tuple, payload),
    noticeboardPostInteractions(deps.wallet, deps.contractService, payload.recovery),
  ])
  return [event, ...recovery]
}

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
    publishCalls(deps, tuple, payload),
    readRegistrationDeployed(chain.l1Client(), sipaFactory, payload),
  ])
  return calls
}

/**
 * Sends a registration's first broadcast as a sponsored L2 transaction from this session's wallet
 * and account, and resolves with its hash once it is mined. A throw is the ledger's to retry, so
 * this never swallows failures.
 */
export function createRegistrationBroadcaster(deps: RegistrationBroadcasterDeps) {
  const { session, wallet, account, contractService } = deps
  return async (
    payload: RegistrationBroadcastPayload,
    attempt: {
      operationId?: string
      /** Saves the hash. The broadcast sweeps no token and requests no relay. */
      onTxHash?: BroadcastSentHook
    } = {},
  ): Promise<string> => {
    const { chain, sponsors } = session.page
    const address = account.getAddress()
    await cacheFreshClaim(deps, payload)
    // A registration settles on the fee token's row.
    const tuple = await chain.feeTokenBridgeTuple.read()
    const sipaFactory = sipaFactoryOf(tuple, OxideSipaIntent.Registration)
    const [sponsor, interactions] = await Promise.all([
      sponsors.context({ session, wallet, account, contractService }, RAIL_REGISTRATION),
      publishCalls(deps, tuple, payload),
      readRegistrationDeployed(chain.l1Client(), sipaFactory, payload),
    ])
    const requests = await Promise.all(interactions.map((call) => call.request()))

    const { fpcAddress, fpcArtifact, railId, subscribe } = sponsor
    // The payer's note pays, else this account's. The event is sent to, and read as, this account.
    const payer = sponsor.payer ?? address
    const common = {
      fpcAddress,
      fpcArtifact,
      railId,
      user: payer,
      innerCalls: requests.flatMap(({ calls }) => calls),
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
      ...(onTxHash ? { onTxHash: (txHash: string) => onTxHash(txHash, [], []) } : {}),
      from: NO_FROM,
      sendMessagesAs: address,
      additionalScopes: payer.equals(address) ? [address] : [payer, address],
    })
    if (subscribe) noteSubscribed({ session, account }, sponsor)
    return receipt.txHash.toString()
  }
}
