import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { EthAddress } from "@aztec/foundation/eth-address"
import { PublicKeys } from "@aztec/stdlib/keys"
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
  padIntentHashes,
} from "./sponsoredCall.js"

/** Mirrors claim_fpc's config.nr. */
export const MAX_WHITELIST_ENTRIES = 12
export const KIND_EMPTY = 0
export const KIND_BY_ADDRESS = 1
export const KIND_BY_CLASS = 2
/** A leg back into the FPC itself (an `#[only_self]` function); `target` is unused and must be zero. */
export const KIND_BY_SELF = 3

export interface ClaimFpcWhitelistEntry {
  kind: number
  /** Address (BY_ADDRESS), contract class id (BY_CLASS), or zero (BY_SELF). */
  target: Fr
  /** Function selector as a field. */
  selector: Fr
  max_fee: bigint
}

/** The whole deploy-time config (the ClaimFPC constructor argument). */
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
  /** SIPA self-broadcast (`broadcast_sipa_with_proof`); limb order mirrors the circuit's K1Point
   * serialization (lo, hi per coordinate). A zero vkey hash disables the leg; its fee ceiling is
   * its BY_SELF whitelist entry. */
  sipa_broadcaster: AztecAddress
  sipa_resolver_pub_key_x_lo: Fr
  sipa_resolver_pub_key_x_hi: Fr
  sipa_resolver_pub_key_y_lo: Fr
  sipa_resolver_pub_key_y_hi: Fr
  sipa_vkey_hash: Fr
  /** Refill window in seconds (86400 in production). */
  refill_period: bigint
  /** The price the FPC sponsors at, per gas dimension. The circuit prices the contract's own
   * `CLAIM_FPC_OVERHEAD_GAS` at these once per batch; entry `max_fee`s are marginal gas priced the
   * same way. */
  max_fee_per_da_gas: bigint
  max_fee_per_l2_gas: bigint
  entries: ClaimFpcWhitelistEntry[]
}

export function emptyWhitelistEntry(): ClaimFpcWhitelistEntry {
  return { kind: KIND_EMPTY, target: Fr.ZERO, selector: Fr.ZERO, max_fee: 0n }
}

/** Pad `entries` to the fixed whitelist size the Noir struct expects. */
export function makeClaimFpcConfig(
  cfg: Omit<ClaimFpcConfig, "entries"> & { entries: ClaimFpcWhitelistEntry[] },
): ClaimFpcConfig {
  if (cfg.entries.length > MAX_WHITELIST_ENTRIES) {
    throw new Error(`at most ${MAX_WHITELIST_ENTRIES} whitelist entries`)
  }
  // The contract fails a self entry closed on a non-zero target rather than guessing what it meant,
  // and the config is immutable — so catch it here, where the fix is free.
  const strayTarget = cfg.entries.find((e) => e.kind === KIND_BY_SELF && !e.target.isZero())
  if (strayTarget) {
    throw new Error(
      `BY_SELF whitelist entry must carry a zero target (selector ${strayTarget.selector}); ` +
        "the target is the FPC itself by definition",
    )
  }
  return {
    ...cfg,
    entries: [
      ...cfg.entries,
      ...Array.from({ length: MAX_WHITELIST_ENTRIES - cfg.entries.length }, emptyWhitelistEntry),
    ],
  }
}

/** Split a 32-byte value into the (hi, lo) 16-byte field halves config.nr stores. */
export function bytes32ToFieldPair(bytes: Uint8Array): [Fr, Fr] {
  if (bytes.length !== 32) throw new Error("expected 32 bytes")
  return [
    Fr.fromBuffer(Buffer.concat([Buffer.alloc(16), bytes.slice(0, 16)])),
    Fr.fromBuffer(Buffer.concat([Buffer.alloc(16), bytes.slice(16, 32)])),
  ]
}

/** ABI shape of an unused ClassWitness slot (never dereferenced by the contract). */
export function emptyClassWitness() {
  return {
    class_id: Fr.ZERO,
    salted_initialization_hash: Fr.ZERO,
    public_keys: PublicKeys.default().toNoirStruct(),
  }
}

export interface ClassWitnessInput {
  classId: Fr
  saltedInitializationHash: Fr
  publicKeys: ReturnType<PublicKeys["toNoirStruct"]>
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
  innerCalls: FunctionCall[]
  classWitnesses?: (ClassWitnessInput | undefined)[]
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
  const witnesses = Array.from({ length: MAX_SPONSORED_CALLS }, (_, i) => {
    const w = opts.classWitnesses?.[i]
    return w
      ? {
          class_id: w.classId,
          salted_initialization_hash: w.saltedInitializationHash,
          public_keys: w.publicKeys,
        }
      : emptyClassWitness()
  })

  const abi = opts.fpcArtifact.functions.find((f) => f.name === entrypoint)
  if (!abi) throw new Error(`ClaimFPC artifact has no "${entrypoint}" function`)
  const selector = await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters)
  const args = encodeArguments(abi, [calls, witnesses, opts.user, ...extraArgs])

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
 * `entrypoint_setup_intents_only` call in `innerCalls` (whitelisted `ByClass`). Send with
 * `{ from: NO_FROM }` and `additionalScopes: [fpc, user]`.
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

const SIPA_BROADCAST_FN = "broadcast_sipa_with_proof"

export interface SipaBroadcastCallOpts {
  fpcAddress: AztecAddress
  fpcArtifact: ContractArtifact
  user: AztecAddress
  messageSecret: Fr
  recoveryAddress: EthAddress
  depositPool: EthAddress
  depositFeeStore: EthAddress
  /** xlo, xhi, ylo, yhi — the circuit's K1Point serialization. */
  userPubKey: [Fr, Fr, Fr, Fr]
  day: number
  proof: Fr[]
  vkey: Fr[]
}

/**
 * The `broadcast_sipa_with_proof` call — a batched leg of a sponsored tx, not an entrypoint. Feed it
 * to `innerCalls` of `buildClaimSubscribePayload` (first tx: one tx subscribes, sets the account up,
 * and broadcasts) or `buildClaimSponsorPayload` (every later one). It needs no class witness (BY_SELF
 * matches on the FPC's own address) and no authwit — eligibility is the proof plus the entrypoint's
 * subscription.
 *
 * Send the resulting payload with `{ from: NO_FROM, sendMessagesAs: user, additionalScopes: [fpc,
 * user, broadcaster] }` so the PXE can supply the subscription note and self-tag the minted SIPANote.
 */
export async function buildSipaBroadcastCall(opts: SipaBroadcastCallOpts): Promise<FunctionCall> {
  const abi = opts.fpcArtifact.functions.find((f) => f.name === SIPA_BROADCAST_FN)
  if (!abi) throw new Error(`ClaimFPC artifact has no "${SIPA_BROADCAST_FN}" function`)
  return FunctionCall.from({
    name: abi.name,
    to: opts.fpcAddress,
    selector: await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters),
    type: FunctionType.PRIVATE,
    isStatic: false,
    hideMsgSender: false,
    args: encodeArguments(abi, [
      opts.user,
      opts.messageSecret,
      opts.recoveryAddress,
      opts.depositPool,
      opts.depositFeeStore,
      opts.userPubKey,
      opts.day,
      opts.proof,
      opts.vkey,
    ]),
    returnTypes: abi.returnTypes,
  })
}

/** The BY_SELF whitelist selector for `broadcast_sipa_with_proof`, for config builders. */
export async function sipaBroadcastSelector(fpcArtifact: ContractArtifact): Promise<Fr> {
  const abi = fpcArtifact.functions.find((f) => f.name === SIPA_BROADCAST_FN)
  if (!abi) throw new Error(`ClaimFPC artifact has no "${SIPA_BROADCAST_FN}" function`)
  return (await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters)).toField()
}
