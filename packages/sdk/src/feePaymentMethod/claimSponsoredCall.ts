import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  ContractArtifact,
  FunctionCall,
  FunctionSelector,
  FunctionType,
  encodeArguments,
} from "@aztec/stdlib/abi"
import type { AuthWitness } from "@aztec/stdlib/auth-witness"
import { ExecutionPayload, type Capsule } from "@aztec/stdlib/tx"
import {
  MAX_SPONSORED_CALLS,
  buildIntentCapsule,
  buildSponsoredCallBatch,
} from "./sponsoredCall.js"

/** The whole config (the ClaimFPC `configure` argument, one-shot after deploy). */
export interface ClaimFpcConfig {
  domain_owner_pub_key_x_hi: Fr
  domain_owner_pub_key_x_lo: Fr
  domain_owner_pub_key_y_hi: Fr
  domain_owner_pub_key_y_lo: Fr
  registry_domain_separator_hi: Fr
  registry_domain_separator_lo: Fr
  factory_address: Fr
  implementation_address: Fr
  /** Sponsored-tx allowance per refill window; the SubscriptionNote refills to this cap. */
  max_daily_tx: number
  /** Refill window in seconds (86400 in production). */
  refill_period: bigint
  /** The price the FPC sponsors at, per gas dimension — a declared fee-per-gas above these stops
   * sponsorship until the network fee falls back. */
  max_fee_per_da_gas: bigint
  max_fee_per_l2_gas: bigint
  /** Flat per-batch gas caps on the tx's DECLARED limits (gas_limits + teardown), per dimension.
   * Sponsorship is open — these caps and the fee-per-gas ceilings are the spend brake. */
  max_batch_da_gas: number
  max_batch_l2_gas: number
  /** Preimage of the secret hash oxide's skim pool attaches to its FeeJuicePortal deposits for
   * this FPC. Public by design (oxide's `PORTAL_CONSTANT_SECRET`); it only lets anyone run `refuel`. */
  claim_secret: Fr
}

/** Split a 32-byte value into the (hi, lo) 16-byte field halves config.nr stores. */
export function bytes32ToFieldPair(bytes: Uint8Array): [Fr, Fr] {
  if (bytes.length !== 32) throw new Error("expected 32 bytes")
  return [
    Fr.fromBuffer(Buffer.concat([Buffer.alloc(16), bytes.slice(0, 16)])),
    Fr.fromBuffer(Buffer.concat([Buffer.alloc(16), bytes.slice(16, 32)])),
  ]
}

/** The L1-derived witnesses proving NameClaim eligibility. All byte arrays big-endian. */
export interface NameClaimWitness {
  nameHash: Uint8Array // 32
  nonce: Uint8Array // 32 (uint256)
  deadline: Uint8Array // 32 (uint256; signed data only, never enforced)
  claimSig: Uint8Array // 64 (r||s of the domain owner's EIP-712 signature; pubkey pinned in config)
  bootstrapPubKeyX: Uint8Array // 32
  bootstrapPubKeyY: Uint8Array // 32
  bindingSig: Uint8Array // 64 (r||s over keccak("OBSIDION_L2_BINDING_V1" || l2_address))
}

interface CommonOpts {
  fpcAddress: AztecAddress
  fpcArtifact: ContractArtifact
  user: AztecAddress
  /** Sponsorship is open: any private, non-FPC calls, dispatched by the FPC in order. */
  innerCalls: FunctionCall[]
  /**
   * Intent hashes the batch's account call (`authorize_intents` / setup) authorizes. The FPC
   * never sees these — they feed the PXE-side capsule `verify_private_authwit` reads, and
   * `combinedAuthWitness` (the user's one signature over their intents-only hash) rides the
   * payload for the account's oracle load.
   */
  intentHashes?: Fr[]
  combinedAuthWitness?: AuthWitness
  /**
   * Tx-global capsules to carry alongside the intent capsule — the seam the
   * TEE-attested asserted-token flows use (seed/strict-mode/signature/DA
   * capsules are keyed by (contract, slot), so they ride the tx whole rather
   * than per-call).
   */
  extraCapsules?: Capsule[]
}

async function buildPayload(
  opts: CommonOpts,
  entrypoint: string,
  extraArgs: unknown[],
): Promise<ExecutionPayload> {
  const intentHashes = opts.intentHashes ?? []
  if (intentHashes.length > 0 && !opts.combinedAuthWitness) {
    throw new Error("intentHashes provided without the combined auth witness")
  }

  const { calls, extraHashedArgs } = await buildSponsoredCallBatch(opts.innerCalls)

  const abi = opts.fpcArtifact.functions.find((f) => f.name === entrypoint)
  if (!abi) throw new Error(`ClaimFPC artifact has no "${entrypoint}" function`)
  const selector = await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters)
  const args = encodeArguments(abi, [calls, opts.user, ...extraArgs])

  const entrypointCall = FunctionCall.from({
    name: entrypoint,
    to: opts.fpcAddress,
    selector,
    type: FunctionType.PRIVATE,
    isStatic: false,
    hideMsgSender: false,
    args,
    returnTypes: abi.returnTypes,
  })

  return new ExecutionPayload(
    [entrypointCall],
    opts.combinedAuthWitness ? [opts.combinedAuthWitness] : [],
    [
      ...(intentHashes.length > 0 ? [buildIntentCapsule(opts.user, intentHashes)] : []),
      ...(opts.extraCapsules ?? []),
    ],
    extraHashedArgs,
    opts.fpcAddress,
  )
}

/**
 * Build the `subscribe_with_name_claim` ExecutionPayload: claim-gated onboarding. Account
 * initialization is not an FPC concern — include the account class's
 * `entrypoint_setup_intents_only` call in `innerCalls`. Send with `{ from: NO_FROM }` and
 * `additionalScopes: [user]` — the user owns every note the batch reads.
 */
export async function buildClaimSubscribePayload(
  opts: CommonOpts & {
    claim: NameClaimWitness
  },
): Promise<ExecutionPayload> {
  const c = opts.claim
  return buildPayload(opts, "subscribe_with_name_claim", [
    Array.from(c.nameHash),
    Array.from(c.nonce),
    Array.from(c.deadline),
    Array.from(c.claimSig),
    Array.from(c.bootstrapPubKeyX),
    Array.from(c.bootstrapPubKeyY),
    Array.from(c.bindingSig),
  ])
}

/**
 * Build the `sponsor` ExecutionPayload: a follow-up sponsored batch. Rate
 * limiting lives entirely in the contract's SubscriptionNote (daily refill) —
 * the client supplies no date or index.
 */
export async function buildClaimSponsorPayload(opts: CommonOpts): Promise<ExecutionPayload> {
  return buildPayload(opts, "sponsor", [])
}
