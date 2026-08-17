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
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import {
  MAX_SPONSORED_CALLS,
  buildIntentCapsule,
  buildSponsoredCallBatch,
  padIntentHashes,
} from "./sponsoredCall.js"

/** Mirrors claim_fpc's fixed binary policy tree. */
export const CLAIM_FPC_POLICY_DEPTH = 6
export const CLAIM_FPC_POLICY_LEAVES = 1 << CLAIM_FPC_POLICY_DEPTH
export const CLAIM_FPC_POLICY_VERSION = 1 as const
export const DOM_SEP_CLAIM_FPC_POLICY_LEAF = 1239
export const DOM_SEP_CLAIM_FPC_POLICY_NODE = 1240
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

/** Merkle inclusion proof for one call against the immutable policy root. */
export interface ClaimFpcPolicyMerkleProof {
  entry: ClaimFpcWhitelistEntry
  leaf_index: number
  sibling_path: Fr[]
}

/** Runtime policy: canonical entries plus precomputed witnesses for cheap payload construction. */
export interface ClaimFpcPolicy {
  root: Fr
  witnesses: ClaimFpcPolicyMerkleProof[]
  emptyWitness: ClaimFpcPolicyMerkleProof
}

/** JSON-safe public representation stored beside the ClaimFPC registry record. */
export interface ClaimFpcPolicyManifest {
  version: typeof CLAIM_FPC_POLICY_VERSION
  depth: typeof CLAIM_FPC_POLICY_DEPTH
  root: string
  entries: Array<{
    kind: number
    target: string
    selector: string
    maxFee: string
  }>
}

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
  /** Root of the fixed 64-leaf immutable sponsorship policy. */
  policy_root: Fr
  /** Preimage of the secret hash oxide's skim pool attaches to its FeeJuicePortal deposits for
   * this FPC. Public by design (oxide's `PORTAL_CONSTANT_SECRET`); it only lets anyone run `refuel`. */
  claim_secret: Fr
}

export function emptyWhitelistEntry(): ClaimFpcWhitelistEntry {
  return { kind: KIND_EMPTY, target: Fr.ZERO, selector: Fr.ZERO, max_fee: 0n }
}

function validatePolicyEntries(entries: ClaimFpcWhitelistEntry[]): void {
  if (entries.length === 0 || entries.length > CLAIM_FPC_POLICY_LEAVES) {
    throw new Error(
      `ClaimFPC policy must have at most ${CLAIM_FPC_POLICY_LEAVES} entries and cannot be empty, ` +
        `got ${entries.length}`,
    )
  }
  const entryKeys = new Set<string>()
  for (const entry of entries) {
    if (![KIND_BY_ADDRESS, KIND_BY_CLASS, KIND_BY_SELF].includes(entry.kind)) {
      throw new Error(`invalid ClaimFPC policy kind ${entry.kind}`)
    }
    if (entry.kind === KIND_BY_SELF && !entry.target.isZero()) {
      throw new Error(
        `BY_SELF policy entry must carry a zero target (selector ${entry.selector}); ` +
          "the target is the FPC itself by definition",
      )
    }
    if (entry.max_fee < 0n || entry.max_fee >= 1n << 128n) {
      throw new Error(`ClaimFPC policy max_fee must fit u128, got ${entry.max_fee}`)
    }
    const entryKey = `${entry.kind}:${entry.target}:${entry.selector}`
    if (entryKeys.has(entryKey)) {
      throw new Error(
        `duplicate ClaimFPC policy entry for kind ${entry.kind}, target ${entry.target}, ` +
          `selector ${entry.selector}`,
      )
    }
    entryKeys.add(entryKey)
  }
}

async function hashPolicyEntry(entry: ClaimFpcWhitelistEntry): Promise<Fr> {
  return poseidon2HashWithSeparator(
    [new Fr(BigInt(entry.kind)), entry.target, entry.selector, new Fr(entry.max_fee)],
    DOM_SEP_CLAIM_FPC_POLICY_LEAF,
  )
}

async function hashPolicyNode(left: Fr, right: Fr): Promise<Fr> {
  return poseidon2HashWithSeparator([left, right], DOM_SEP_CLAIM_FPC_POLICY_NODE)
}

/** Recompute a policy root from one leaf and its six bottom-up siblings. */
export async function claimFpcPolicyMerkleRoot(witness: ClaimFpcPolicyMerkleProof): Promise<Fr> {
  if (
    !Number.isInteger(witness.leaf_index) ||
    witness.leaf_index < 0 ||
    witness.leaf_index >= CLAIM_FPC_POLICY_LEAVES
  ) {
    throw new Error(`ClaimFPC policy leaf index out of range: ${witness.leaf_index}`)
  }
  if (witness.sibling_path.length !== CLAIM_FPC_POLICY_DEPTH) {
    throw new Error(
      `ClaimFPC policy witness needs ${CLAIM_FPC_POLICY_DEPTH} siblings, ` +
        `got ${witness.sibling_path.length}`,
    )
  }

  let current = await hashPolicyEntry(witness.entry)
  for (let level = 0; level < CLAIM_FPC_POLICY_DEPTH; level++) {
    const sibling = witness.sibling_path[level]!
    current =
      ((witness.leaf_index >> level) & 1) === 0
        ? await hashPolicyNode(current, sibling)
        : await hashPolicyNode(sibling, current)
  }
  return current
}

/** Build the fixed 64-leaf policy and every proof once; payloads only select and encode them. */
export async function buildClaimFpcPolicy(
  entries: ClaimFpcWhitelistEntry[],
): Promise<ClaimFpcPolicy> {
  validatePolicyEntries(entries)
  const paddedEntries = [
    ...entries,
    ...Array.from({ length: CLAIM_FPC_POLICY_LEAVES - entries.length }, emptyWhitelistEntry),
  ]
  const levels: Fr[][] = [await Promise.all(paddedEntries.map(hashPolicyEntry))]
  for (let level = 0; level < CLAIM_FPC_POLICY_DEPTH; level++) {
    const previous = levels[level]!
    const next = await Promise.all(
      Array.from({ length: previous.length / 2 }, (_, index) =>
        hashPolicyNode(previous[index * 2]!, previous[index * 2 + 1]!),
      ),
    )
    levels.push(next)
  }

  const witnessAt = (leafIndex: number): ClaimFpcPolicyMerkleProof => ({
    entry: paddedEntries[leafIndex]!,
    leaf_index: leafIndex,
    sibling_path: Array.from(
      { length: CLAIM_FPC_POLICY_DEPTH },
      (_, level) => levels[level]![(leafIndex >> level) ^ 1]!,
    ),
  })

  return {
    root: levels[CLAIM_FPC_POLICY_DEPTH]![0]!,
    witnesses: entries.map((_, index) => witnessAt(index)),
    emptyWitness: witnessAt(entries.length < CLAIM_FPC_POLICY_LEAVES ? entries.length : 0),
  }
}

export function serializeClaimFpcPolicy(policy: ClaimFpcPolicy): ClaimFpcPolicyManifest {
  return {
    version: CLAIM_FPC_POLICY_VERSION,
    depth: CLAIM_FPC_POLICY_DEPTH,
    root: policy.root.toString(),
    entries: policy.witnesses.map(({ entry }) => ({
      kind: entry.kind,
      target: entry.target.toString(),
      selector: entry.selector.toString(),
      maxFee: entry.max_fee.toString(),
    })),
  }
}

/** Parse untrusted registry JSON and fail closed if any entry does not reproduce its declared root. */
export async function parseClaimFpcPolicyManifest(raw: unknown): Promise<ClaimFpcPolicy> {
  if (!raw || typeof raw !== "object")
    throw new Error(
      "ClaimFPC policy manifest is missing — deploy it with " +
        "`pnpm run:deploy -n <network> --includes claimFpc`",
    )
  const manifest = raw as Partial<ClaimFpcPolicyManifest>
  if (manifest.version !== CLAIM_FPC_POLICY_VERSION) {
    throw new Error(`unsupported ClaimFPC policy version ${String(manifest.version)}`)
  }
  if (manifest.depth !== CLAIM_FPC_POLICY_DEPTH) {
    throw new Error(`ClaimFPC policy depth must be ${CLAIM_FPC_POLICY_DEPTH}`)
  }
  if (typeof manifest.root !== "string" || !Array.isArray(manifest.entries)) {
    throw new Error("ClaimFPC policy manifest has no root or entries")
  }

  let entries: ClaimFpcWhitelistEntry[]
  let declaredRoot: Fr
  try {
    declaredRoot = Fr.fromString(manifest.root)
    entries = manifest.entries.map((entry) => ({
      kind: entry.kind,
      target: Fr.fromString(entry.target),
      selector: Fr.fromString(entry.selector),
      max_fee: BigInt(entry.maxFee),
    }))
  } catch (error) {
    throw new Error(`invalid ClaimFPC policy manifest: ${String(error)}`)
  }

  const policy = await buildClaimFpcPolicy(entries)
  if (!policy.root.equals(declaredRoot)) {
    throw new Error(
      `ClaimFPC policy root mismatch: declared ${declaredRoot}, computed ${policy.root}`,
    )
  }
  return policy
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
  /** Canonical public manifest, already checked against its declared root. */
  policy: ClaimFpcPolicy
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

/** Select the committed leaf for every real call, then pad the fixed-width witness ABI. */
export function claimFpcPolicyMerkleProofsForCalls(
  policy: ClaimFpcPolicy,
  calls: FunctionCall[],
  classWitnesses: (ClassWitnessInput | undefined)[],
  fpcAddress: AztecAddress,
): ClaimFpcPolicyMerkleProof[] {
  if (calls.length > MAX_SPONSORED_CALLS) {
    throw new Error(`ClaimFPC supports at most ${MAX_SPONSORED_CALLS} calls, got ${calls.length}`)
  }
  const selected = calls.map((call, callIndex) => {
    const selector = call.selector.toField()
    const classWitness = classWitnesses[callIndex]
    const witness = policy.witnesses.find(({ entry }) => {
      if (!entry.selector.equals(selector)) return false
      if (entry.kind === KIND_BY_ADDRESS) return entry.target.equals(call.to.toField())
      if (entry.kind === KIND_BY_CLASS) {
        return classWitness !== undefined && entry.target.equals(classWitness.classId)
      }
      return entry.kind === KIND_BY_SELF && entry.target.isZero() && call.to.equals(fpcAddress)
    })
    if (!witness) {
      throw new Error(
        `ClaimFPC policy has no entry for call ${callIndex} ` +
          `(${call.to}:${selector.toString()})`,
      )
    }
    return witness
  })

  return [
    ...selected,
    ...Array.from({ length: MAX_SPONSORED_CALLS - selected.length }, () => policy.emptyWitness),
  ]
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
  const policyWitnesses = claimFpcPolicyMerkleProofsForCalls(
    opts.policy,
    opts.innerCalls,
    opts.classWitnesses ?? [],
    opts.fpcAddress,
  )

  const abi = opts.fpcArtifact.functions.find((f) => f.name === entrypoint)
  if (!abi) throw new Error(`ClaimFPC artifact has no "${entrypoint}" function`)
  const selector = await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters)
  const args = encodeArguments(abi, [calls, witnesses, policyWitnesses, opts.user, ...extraArgs])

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
