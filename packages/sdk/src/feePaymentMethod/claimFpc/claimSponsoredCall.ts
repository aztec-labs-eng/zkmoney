import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { PublicKeys } from "@aztec-labs/stdlib/keys"
import {
  type ContractArtifact,
  FunctionCall,
  FunctionSelector,
  FunctionType,
  encodeArguments,
  getFunctionReturnType,
} from "@aztec-labs/stdlib/abi"
import type { AuthWitness } from "@aztec-labs/stdlib/auth-witness"
import { ExecutionPayload, HashedValues, type Capsule } from "@aztec-labs/stdlib/tx"
import { poseidon2HashWithSeparator } from "@aztec-labs/foundation/crypto/poseidon"
import { CLAIM_FPC_MAX_FEE_PER_GAS } from "@obsidion/core/constants"
import {
  MAX_SPONSORED_CALLS,
  buildIntentCapsule,
  buildSponsoredCallBatch,
} from "./sponsoredCall.js"
import type { BootstrapKeyProof } from "./bootstrapKeyWitness.js"

export const CLAIM_FPC_POLICY_DEPTH = 6
export const CLAIM_FPC_POLICY_LEAVES = 1 << CLAIM_FPC_POLICY_DEPTH
export const CLAIM_FPC_POLICY_VERSION = 2 as const
export const CLAIM_FPC_MAX_RAILS = 4
export const DOM_SEP_CLAIM_FPC_POLICY_LEAF = 1239
export const DOM_SEP_CLAIM_FPC_POLICY_NODE = 1240
export const KIND_EMPTY = 0
export const KIND_BY_ADDRESS = 1
export const KIND_BY_CLASS = 2
export const KIND_BY_SELF = 3
export const KIND_BY_ANY = 4

export interface ClaimFpcWhitelistEntry {
  kind: number
  target: Fr
  selector: Fr
  max_fee: bigint
}

export interface ClaimFpcPolicyMerkleProof {
  entry: ClaimFpcWhitelistEntry
  leaf_index: number
  sibling_path: Fr[]
}

export interface ClaimFpcPolicy {
  root: Fr
  witnesses: ClaimFpcPolicyMerkleProof[]
  emptyWitness: ClaimFpcPolicyMerkleProof
  maxFeePerGas: bigint
}

export const CLAIM_FPC_GATE_FUNCTIONS = {
  nameClaim: "_gate_name_claim",
  registration: "_gate_registration",
  none: null,
} as const satisfies Record<string, string | null>

export const CLAIM_FPC_GATE_NONE = 1

export type ClaimFpcGateKind = keyof typeof CLAIM_FPC_GATE_FUNCTIONS

export const CLAIM_FPC_GATE_KINDS = Object.keys(CLAIM_FPC_GATE_FUNCTIONS) as ClaimFpcGateKind[]

export interface ClaimFpcRail {
  gate_selector: Fr
  policy_root: Fr
  max_tx: number
  refill_period: bigint
}

export interface ClaimFpcPolicyManifest {
  version: typeof CLAIM_FPC_POLICY_VERSION
  depth: typeof CLAIM_FPC_POLICY_DEPTH
  maxFeePerGas?: string
  rails: Array<{
    name: string
    gate: ClaimFpcGateKind
    policy: {
      root: string
      entries: Array<{
        kind: number
        target: string
        selector: string
        maxFee: string
      }>
    }
  }>
}

export interface ClaimFpcRailPolicy {
  railId: number
  name: string
  gate: ClaimFpcGateKind
  policy: ClaimFpcPolicy
}

export interface ClaimFpcConfig {
  domain_owner_pub_key_x_hi: Fr
  domain_owner_pub_key_x_lo: Fr
  domain_owner_pub_key_y_hi: Fr
  domain_owner_pub_key_y_lo: Fr
  registry_domain_separator_hi: Fr
  registry_domain_separator_lo: Fr
  factory_address: Fr
  implementation_address: Fr
  name_portal_address: Fr
  max_fee_per_da_gas: bigint
  max_fee_per_l2_gas: bigint
  rails: ClaimFpcRail[]
  claim_secret: Fr
}

export function emptyClaimFpcRail(): ClaimFpcRail {
  return { gate_selector: Fr.ZERO, policy_root: Fr.ZERO, max_tx: 0, refill_period: 0n }
}

export function padClaimFpcRails(rails: ClaimFpcRail[]): ClaimFpcRail[] {
  if (rails.length === 0 || rails.length > CLAIM_FPC_MAX_RAILS) {
    throw new Error(
      `a ClaimFPC deployment carries 1..${CLAIM_FPC_MAX_RAILS} rails, got ${rails.length}`,
    )
  }
  return [
    ...rails,
    ...Array.from({ length: CLAIM_FPC_MAX_RAILS - rails.length }, emptyClaimFpcRail),
  ]
}

function gateFunctionAbi(artifact: ContractArtifact, kind: ClaimFpcGateKind) {
  const name = CLAIM_FPC_GATE_FUNCTIONS[kind]
  const abi = artifact.functions.find((f) => f.name === name)
  if (!abi) {
    throw new Error(
      `ClaimFPC artifact has no "${name}" gate — it predates the "${kind}" rail; ` +
        "rebuild it with pnpm build-contracts -c claim_fpc",
    )
  }
  return abi
}

export async function gateSelector(
  artifact: ContractArtifact,
  kind: ClaimFpcGateKind,
): Promise<FunctionSelector> {
  if (CLAIM_FPC_GATE_FUNCTIONS[kind] === null) {
    return FunctionSelector.fromField(new Fr(CLAIM_FPC_GATE_NONE))
  }
  const abi = gateFunctionAbi(artifact, kind)
  return FunctionSelector.fromNameAndParameters(abi.name, abi.parameters)
}

export type ClaimFpcGateWitness =
  | ({ kind: "nameClaim" } & NameClaimWitness)
  | ({ kind: "registration" } & RegistrationWitness)
  | { kind: "none" }

export function gateArgs(user: AztecAddress, gate: ClaimFpcGateWitness): unknown[] {
  if (gate.kind === "none") return []
  if (gate.kind === "registration") {
    return [
      user,
      Array.from(gate.nameHash),
      Array.from(gate.bootstrapPubKeyX),
      Array.from(gate.bootstrapPubKeyY),
      Array.from(gate.keyWitness),
      gate.leafIndex,
    ]
  }
  return [
    user,
    Array.from(gate.nameHash),
    Array.from(gate.nonce),
    Array.from(gate.deadline),
    Array.from(gate.claimSig),
    Array.from(gate.bootstrapPubKeyX),
    Array.from(gate.bootstrapPubKeyY),
    Array.from(gate.bindingSig),
  ]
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
    if (![KIND_BY_ADDRESS, KIND_BY_CLASS, KIND_BY_SELF, KIND_BY_ANY].includes(entry.kind)) {
      throw new Error(`invalid ClaimFPC policy kind ${entry.kind}`)
    }
    if (entry.kind === KIND_BY_SELF && !entry.target.isZero()) {
      throw new Error(
        `BY_SELF policy entry must carry a zero target (selector ${entry.selector}); ` +
          "the target is the FPC itself by definition",
      )
    }
    if (entry.kind === KIND_BY_ANY && (!entry.target.isZero() || !entry.selector.isZero())) {
      throw new Error("BY_ANY policy entry must carry a zero target and selector")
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

export async function buildClaimFpcPolicy(
  entries: ClaimFpcWhitelistEntry[],
  maxFeePerGas: bigint = CLAIM_FPC_MAX_FEE_PER_GAS,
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
    maxFeePerGas,
  }
}

export interface ClaimFpcRailPolicySpec {
  name: string
  gate: ClaimFpcGateKind
  policy: ClaimFpcPolicy
}

export function serializeClaimFpcPolicyManifest(
  rails: ClaimFpcRailPolicySpec[],
  maxFeePerGas: bigint,
): ClaimFpcPolicyManifest {
  return {
    version: CLAIM_FPC_POLICY_VERSION,
    depth: CLAIM_FPC_POLICY_DEPTH,
    maxFeePerGas: maxFeePerGas.toString(),
    rails: rails.map(({ name, gate, policy }) => ({
      name,
      gate,
      policy: {
        root: policy.root.toString(),
        entries: policy.witnesses.map(({ entry }) => ({
          kind: entry.kind,
          target: entry.target.toString(),
          selector: entry.selector.toString(),
          maxFee: entry.max_fee.toString(),
        })),
      },
    })),
  }
}

const CLAIM_FPC_LEGACY_MAX_FEE_PER_GAS = 10n ** 13n

function manifestMaxFeePerGas(manifest: Partial<ClaimFpcPolicyManifest>): bigint {
  const fee = manifest.maxFeePerGas
  if (fee === undefined) return CLAIM_FPC_LEGACY_MAX_FEE_PER_GAS
  if (typeof fee !== "string" || !/^[1-9][0-9]*$/.test(fee)) {
    throw new Error(`invalid ClaimFPC policy maxFeePerGas ${String(fee)}`)
  }
  return BigInt(fee)
}

export async function parseClaimFpcPolicyManifest(raw: unknown): Promise<ClaimFpcRailPolicy[]> {
  if (!raw || typeof raw !== "object")
    throw new Error(
      "ClaimFPC policy manifest is missing — deploy it with " +
        "`pnpm run:deploy -n <network>` from packages/tooling/l2-contracts-deployer",
    )
  const manifest = raw as Partial<ClaimFpcPolicyManifest>
  if (manifest.version !== CLAIM_FPC_POLICY_VERSION) {
    throw new Error(`unsupported ClaimFPC policy version ${String(manifest.version)}`)
  }
  if (manifest.depth !== CLAIM_FPC_POLICY_DEPTH) {
    throw new Error(`ClaimFPC policy depth must be ${CLAIM_FPC_POLICY_DEPTH}`)
  }
  if (!Array.isArray(manifest.rails) || manifest.rails.length === 0) {
    throw new Error("ClaimFPC policy manifest carries no rails")
  }
  if (manifest.rails.length > CLAIM_FPC_MAX_RAILS) {
    throw new Error(
      `ClaimFPC policy manifest declares ${manifest.rails.length} rails, ` +
        `the contract holds ${CLAIM_FPC_MAX_RAILS}`,
    )
  }

  const maxFeePerGas = manifestMaxFeePerGas(manifest)

  const names = new Set<string>()
  const rails: ClaimFpcRailPolicy[] = []
  for (const [railId, rail] of manifest.rails.entries()) {
    if (!rail?.name || typeof rail.name !== "string") {
      throw new Error(`ClaimFPC rail ${railId} has no name`)
    }
    if (names.has(rail.name)) {
      throw new Error(`duplicate ClaimFPC rail name "${rail.name}"`)
    }
    names.add(rail.name)
    if (!CLAIM_FPC_GATE_KINDS.includes(rail.gate)) {
      throw new Error(
        `ClaimFPC rail "${rail.name}" names gate "${String(rail.gate)}"; this sdk builds ` +
          `witnesses for ${CLAIM_FPC_GATE_KINDS.join(", ")}`,
      )
    }
    if (typeof rail.policy?.root !== "string" || !Array.isArray(rail.policy.entries)) {
      throw new Error(`ClaimFPC rail "${rail.name}" has no policy root or entries`)
    }

    let entries: ClaimFpcWhitelistEntry[]
    let declaredRoot: Fr
    try {
      declaredRoot = Fr.fromString(rail.policy.root)
      entries = rail.policy.entries.map((entry) => ({
        kind: entry.kind,
        target: Fr.fromString(entry.target),
        selector: Fr.fromString(entry.selector),
        max_fee: BigInt(entry.maxFee),
      }))
    } catch (error) {
      throw new Error(`invalid ClaimFPC rail "${rail.name}": ${String(error)}`)
    }

    const policy = await buildClaimFpcPolicy(entries, maxFeePerGas)
    if (!policy.root.equals(declaredRoot)) {
      throw new Error(
        `ClaimFPC rail "${rail.name}" policy root mismatch: declared ${declaredRoot}, ` +
          `computed ${policy.root}`,
      )
    }
    rails.push({ railId, name: rail.name, gate: rail.gate, policy })
  }
  return rails
}

export function railByName(rails: ClaimFpcRailPolicy[], name: string): ClaimFpcRailPolicy {
  const rail = rails.find((candidate) => candidate.name === name)
  if (!rail)
    throw new UnknownRailError(
      name,
      rails.map((r) => r.name),
    )
  return rail
}

export class UnknownRailError extends Error {
  constructor(readonly railName: string, offered: string[]) {
    super(
      `ClaimFPC has no rail named "${railName}" — this deployment offers ` +
        offered.map((n) => `"${n}"`).join(", "),
    )
    this.name = "UnknownRailError"
  }
}

export function bytes32ToFieldPair(bytes: Uint8Array): [Fr, Fr] {
  if (bytes.length !== 32) throw new Error("expected 32 bytes")
  return [
    Fr.fromBuffer(Buffer.concat([Buffer.alloc(16), bytes.slice(0, 16)])),
    Fr.fromBuffer(Buffer.concat([Buffer.alloc(16), bytes.slice(16, 32)])),
  ]
}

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

export interface OxideAccountBinding {
  nameHash: Uint8Array
  bootstrapPubKeyX: Uint8Array
  bootstrapPubKeyY: Uint8Array
  bindingSig: Uint8Array
}

export interface NameClaimWitness extends OxideAccountBinding {
  nonce: Uint8Array
  deadline: Uint8Array
  claimSig: Uint8Array
}

export interface RegistrationWitness extends BootstrapKeyProof {
  nameHash: Uint8Array
  leafIndex: Fr
}

interface CommonOpts {
  fpcAddress: AztecAddress
  fpcArtifact: ContractArtifact
  railId: number
  policy: ClaimFpcPolicy
  user: AztecAddress
  intentsAccount?: AztecAddress
  innerCalls: FunctionCall[]
  classWitnesses?: (ClassWitnessInput | undefined)[]
  intentHashes?: Fr[]
  combinedAuthWitness?: AuthWitness
  extraCapsules?: Capsule[]
}

export function claimFpcPolicySponsorsAnyCall(policy: ClaimFpcPolicy): boolean {
  return policy.witnesses.some(({ entry }) => entry.kind === KIND_BY_ANY)
}

export function claimFpcPolicyMerkleProofsForCalls(
  policy: ClaimFpcPolicy,
  calls: FunctionCall[],
  classWitnesses: (ClassWitnessInput | undefined)[],
  fpcAddress: AztecAddress,
): ClaimFpcPolicyMerkleProof[] {
  if (calls.length > MAX_SPONSORED_CALLS) {
    throw new Error(`ClaimFPC supports at most ${MAX_SPONSORED_CALLS} calls, got ${calls.length}`)
  }
  const byAny = policy.witnesses.find(({ entry }) => entry.kind === KIND_BY_ANY)
  const selected = calls.map((call, callIndex) => {
    const selector = call.selector.toField()
    const classWitness = classWitnesses[callIndex]
    const specific = policy.witnesses.find(({ entry }) => {
      if (!entry.selector.equals(selector)) return false
      if (entry.kind === KIND_BY_ADDRESS) return entry.target.equals(call.to.toField())
      if (entry.kind === KIND_BY_CLASS) {
        return classWitness !== undefined && entry.target.equals(classWitness.classId)
      }
      return entry.kind === KIND_BY_SELF && entry.target.isZero() && call.to.equals(fpcAddress)
    })
    const witness = byAny ?? specific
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
  extraArgsPreimages: HashedValues[] = [],
): Promise<ExecutionPayload> {
  const intentHashes = opts.intentHashes ?? []
  const account = opts.intentsAccount ?? opts.user
  const authorizes = opts.innerCalls.some((call) => call.to.equals(account))
  if (intentHashes.length > 0 && authorizes && !opts.combinedAuthWitness) {
    throw new Error("intentHashes provided without the combined auth witness")
  }

  const { calls, extraHashedArgs, publicCalldata, publicCalldataLens } =
    await buildSponsoredCallBatch(opts.innerCalls)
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
  const args = encodeArguments(abi, [
    opts.railId,
    calls,
    witnesses,
    policyWitnesses,
    publicCalldata,
    publicCalldataLens,
    opts.user,
    ...extraArgs,
  ])

  const entrypointCall = FunctionCall.from({
    name: entrypoint,
    to: opts.fpcAddress,
    selector,
    type: FunctionType.PRIVATE,
    isStatic: false,
    hideMsgSender: false,
    args,
    returnType: getFunctionReturnType(abi),
  })

  return new ExecutionPayload(
    [entrypointCall],
    opts.combinedAuthWitness ? [opts.combinedAuthWitness] : [],
    [
      ...(intentHashes.length > 0
        ? [buildIntentCapsule(opts.intentsAccount ?? opts.user, intentHashes)]
        : []),
      ...(opts.extraCapsules ?? []),
    ],
    [...extraHashedArgs, ...extraArgsPreimages],
    opts.fpcAddress,
  )
}

export async function buildClaimSubscribePayload(
  opts: CommonOpts & {
    gate: ClaimFpcGateWitness
  },
): Promise<ExecutionPayload> {
  if (opts.gate.kind === "none") return buildPayload(opts, "subscribe", [Fr.ZERO])
  const abi = gateFunctionAbi(opts.fpcArtifact, opts.gate.kind)
  const gateArguments = await HashedValues.fromArgs(
    encodeArguments(abi, gateArgs(opts.user, opts.gate)),
  )
  return buildPayload(opts, "subscribe", [gateArguments.hash], [gateArguments])
}

export async function buildClaimSponsorPayload(opts: CommonOpts): Promise<ExecutionPayload> {
  return buildPayload(opts, "sponsor", [])
}
