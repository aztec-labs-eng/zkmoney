/**
 * Requests the sweep of a sign-up's deposit on the `registrationSweep` rail, which pays for one batch
 * against a deposit receipt. The account service signs a receipt only for a sweep that runs on L1, and
 * keeps few of them open, so the wallet asks once a held token pays for the registration and the
 * request is priced. Without a receipt the broadcast waits and asks again.
 */
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { DepositReceiptResponse } from "@obsidion/core/types"
import { callSimulates } from "@obsidion/l1-contracts/l1_call.js"
import {
  RAIL_REGISTRATION_SWEEP,
  OxideSipaIntent,
  buildClaimSubscribePayload,
  encodeRegistrationProofs,
  planSipaSweeps,
  registrationGasLimit,
  sipaFactoryOf,
  type ClaimFpcGateWitness,
  type SipaSweepParams,
} from "@obsidion/sdk"
import { size, toBytes, type Address, type Hex, type PublicClient } from "viem"
import { accountServiceRefusal, AccountServiceClient } from "../../oxide/accountServiceClient"
import { nameClaimR } from "../../oxide/nameClaimNonce"
import type { RegistrationBroadcastPayload } from "../../oxide/oxideRegistration"
import { anyRelayAwaited, relaysOwed, type BroadcastRelay } from "../deposits/broadcastRelays"
import {
  BROADCAST_WAIT_MS,
  broadcastDeferral,
  type BroadcastDeferral,
  type BroadcastSentHook,
} from "../deposits/sipaBroadcasts"
import {
  heldSipaSweepTokens,
  relaysRun,
  requestSipaSweeps,
  sipaSweepTokens,
  type OwedSweep,
} from "../deposits/sipaSweepTokens"
import { WalletError } from "../errors"
import {
  cacheFreshClaim,
  readRegistrationDeployed,
  registrationPayloadDeadline,
  registrationSipaEvent,
  type RegistrationBroadcasterDeps,
} from "./registrationBroadcast"
import {
  requireTupleField,
  type RegistrationConfig,
  type RegistrationPageChain,
} from "./registrationFacts"

/**
 * The tokens a registration's address holds that need a sweep request. None while any request of
 * `relays` is awaited: the name registers once, so one sweep of the address can land. A registration
 * settles on the fee token's row, so its tokens need no payload to name.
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
  const l1 = page.chain.l1Client()
  const [held, ran] = await Promise.all([
    heldSipaSweepTokens(l1, sipa, sipaSweepTokens(table, page.config.l1ChainId, "registration")),
    relaysRun(l1, tuple, relays),
  ])
  return anyRelayAwaited(relays, ran, page.now()) ? [] : relaysOwed(relays, held, ran, page.now())
}

export interface RegistrationSweepDeps extends RegistrationBroadcasterDeps {
  /** The account's master secret, which the nonce of its NameClaim derives from. */
  secretKey: Fr
  /** The name that claim registers. */
  nameHash: Hex
}

/** The first of `owed` whose sweep runs on L1 now, with its calldata. Too little to register reverts. */
async function runnableSweep(
  l1: PublicClient,
  sweep: Omit<SipaSweepParams, "tokens">,
  owed: readonly OwedSweep[],
): Promise<{ owed: OwedSweep; data: Hex } | undefined> {
  for (const next of owed) {
    const [relay] = planSipaSweeps({ ...sweep, tokens: [next.token] }).relays
    if (relay && (await callSimulates(l1, relay.call))) return { owed: next, data: relay.call.data }
  }
  return undefined
}

/** The refusals of a receipt that time lifts. */
const RECEIPT_WAITS: ReadonlySet<number> = new Set([409, 429, 503])

/**
 * The account service's receipt for `sweep`, or a deferral while it gives none: its L1 does not show
 * the deposit yet, the name must wait for its next one, every receipt is taken, or it is busy or down.
 */
async function depositReceipt(
  page: RegistrationBroadcasterDeps["session"]["page"],
  sweep: Hex,
): Promise<DepositReceiptResponse | BroadcastDeferral> {
  const service = new AccountServiceClient(page.config.accountServiceUrl, { readOnly: true })
  try {
    return await service.depositReceipt(sweep)
  } catch (err) {
    const refusal = accountServiceRefusal(err)
    if (!refusal || !RECEIPT_WAITS.has(Number(refusal.status))) throw err
    const asked = Number(refusal.retryAfterSec ?? 0) * 1000
    return broadcastDeferral(page.now() + Math.max(BROADCAST_WAIT_MS, asked), "relay")
  }
}

/** `receipt` as the rail's gate takes it, for the claim of `payload`. */
async function receiptGate(
  { account, secretKey, nameHash }: RegistrationSweepDeps,
  { domainAuth: { nonce } }: RegistrationBroadcastPayload,
  receipt: DepositReceiptResponse,
): Promise<ClaimFpcGateWitness> {
  const r = await nameClaimR(secretKey, account.getAddress(), { nameHash, nonce })
  if (!r) throw new WalletError("invariant", `NameClaim nonce ${nonce} is not this wallet's`)
  return {
    kind: "depositReceipt",
    r,
    validUntil: BigInt(receipt.validUntil),
    receiptSig: toBytes(receipt.signature).slice(0, 64),
  }
}

/**
 * Sends a batch with the `SIPA` event and the request for the sweep of one token of `owed`, and
 * resolves with its hash once it is mined. A deferral while no held token pays for the registration,
 * or while the account service gives no receipt. A throw is the ledger's to retry.
 */
export async function requestRegistrationSweep(
  deps: RegistrationSweepDeps,
  payload: RegistrationBroadcastPayload,
  owed: readonly OwedSweep[],
  attempt: {
    operationId?: string
    /** Saves the hash, with the token the batch sweeps and its request for it. */
    onTxHash?: BroadcastSentHook
  } = {},
): Promise<string | BroadcastDeferral> {
  const { session, wallet, account, contractService } = deps
  const { page } = session
  const address = account.getAddress()
  await cacheFreshClaim(deps, payload)
  // A registration settles on the fee token's row.
  const tuple = await page.chain.feeTokenBridgeTuple.read()
  const l1 = page.chain.l1Client()
  const sipaFactory = sipaFactoryOf(tuple, OxideSipaIntent.Registration)
  const chainId = BigInt(page.config.l1ChainId)
  const keyMetadataBytes = payload.r1Install.keys.map(({ metadata }) => size(metadata))
  const sweep: Omit<SipaSweepParams, "tokens"> = {
    sipa: payload.sipaAddress,
    deployed: await readRegistrationDeployed(l1, sipaFactory, payload),
    sipaFactory,
    deployAndSweep: true,
    deployArgs: payload.sipaArgs,
    intentData: payload.registrationData,
    proofs: encodeRegistrationProofs(payload),
    feeJar: requireTupleField(tuple, "feeJar") as Address,
    gasLimit: ({ token }) => registrationGasLimit({ chainId, token, keyMetadataBytes }),
    maxRelays: 1,
  }
  const runnable = await runnableSweep(l1, sweep, owed)
  if (!runnable) return broadcastDeferral(page.now() + BROADCAST_WAIT_MS, "relay")

  const [{ sponsor }, event] = await Promise.all([
    page.sponsors.rail({ wallet, contractService }, RAIL_REGISTRATION_SWEEP),
    registrationSipaEvent(deps, tuple, payload).then((call) => call.request()),
  ])
  const requested = await requestSipaSweeps(page, { wallet, account }, sponsor, sweep, [
    runnable.owed,
  ])
  // Asked last: a receipt no batch uses still holds one of the service's few places.
  const receipt = await depositReceipt(page, runnable.data)
  if ("deferred" in receipt) return receipt
  const txPayload = await buildClaimSubscribePayload({
    fpcAddress: sponsor.fpcAddress,
    fpcArtifact: sponsor.fpcArtifact,
    railId: sponsor.railId,
    user: address,
    gate: await receiptGate(deps, payload, receipt),
    innerCalls: [...event.calls, ...requested.calls],
    charge: requested.charge,
  })
  // No relayer can run the sweep once its claim or its signed terms lapse.
  const lapses = registrationPayloadDeadline(payload)
  const relays = requested.relays.map((relay) => ({
    ...relay,
    deadline: Math.min(relay.deadline, lapses),
  }))

  const { operationId, onTxHash } = attempt
  // NO_FROM: the receipt is the eligibility. The event is sent to, and read as, this account.
  const sent = await wallet.sendTx(txPayload, {
    ...(operationId ? { operationId } : {}),
    ...(onTxHash
      ? { onTxHash: (txHash: string) => onTxHash(txHash, requested.tokens, relays) }
      : {}),
    from: NO_FROM,
    sendMessagesAs: address,
    additionalScopes: [address],
  })
  return sent.receipt.txHash.toString()
}
