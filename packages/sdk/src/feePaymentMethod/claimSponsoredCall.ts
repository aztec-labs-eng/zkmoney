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
  padIntentHashes,
} from "./sponsoredCall.js"

/** Mirrors claim_fpc's config.nr. */
export const MAX_WHITELIST_ENTRIES = 8
export const KIND_EMPTY = 0
export const KIND_BY_ADDRESS = 1
export const KIND_BY_CLASS = 2

export interface ClaimFpcWhitelistEntry {
  kind: number
  /** Address (BY_ADDRESS) or contract class id (BY_CLASS). */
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
  default_uses: number
  max_daily_tx: number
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
  return [Fr.fromBuffer(Buffer.concat([Buffer.alloc(16), bytes.slice(0, 16)])), Fr.fromBuffer(Buffer.concat([Buffer.alloc(16), bytes.slice(16, 32)]))]
}

function zeroPoint() {
  return { x: Fr.ZERO, y: Fr.ZERO, is_infinite: true }
}

/** ABI shape of an unused ClassWitness slot (never dereferenced by the contract). */
export function emptyClassWitness() {
  return {
    class_id: Fr.ZERO,
    salted_initialization_hash: Fr.ZERO,
    public_keys: {
      npk_m: { inner: zeroPoint() },
      ivpk_m: { inner: zeroPoint() },
      ovpk_m: { inner: zeroPoint() },
      tpk_m: { inner: zeroPoint() },
    },
  }
}

export interface ClassWitnessInput {
  classId: Fr
  saltedInitializationHash: Fr
  publicKeys: {
    npk_m: { inner: { x: Fr; y: Fr; is_infinite: boolean } }
    ivpk_m: { inner: { x: Fr; y: Fr; is_infinite: boolean } }
    ovpk_m: { inner: { x: Fr; y: Fr; is_infinite: boolean } }
    tpk_m: { inner: { x: Fr; y: Fr; is_infinite: boolean } }
  }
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

/** Build the `sponsor` ExecutionPayload: a follow-up sponsored batch under the daily limits. */
export async function buildClaimSponsorPayload(
  opts: CommonOpts & { date: bigint | number; txIndex: number },
): Promise<ExecutionPayload> {
  return buildPayload(opts, "sponsor", [BigInt(opts.date), opts.txIndex])
}
