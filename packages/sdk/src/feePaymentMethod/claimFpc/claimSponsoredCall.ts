import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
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
import { buildIntentCapsule, buildSponsoredCallBatch } from "./sponsoredCall.js"
import type { BootstrapKeyProof } from "./bootstrapKeyWitness.js"

/**
 * The gates claim_fpc implements, keyed by the kind a client declares. The value is the contract
 * function the rail's `gate_selector` has to name, so `gateSelector` derives that selector from the
 * artifact instead of anyone transcribing it. `none` is a rail entered by `gift_voucher` alone: its
 * selector is the `CLAIM_FPC_GATE_NONE` sentinel, which `subscribe` refuses outright.
 */
const CLAIM_FPC_GATE_FUNCTIONS = {
  nameClaim: "_gate_name_claim",
  depositReceipt: "_gate_deposit_receipt",
  registration: "_gate_registration",
  migration: "_gate_migration",
  none: null,
} as const satisfies Record<string, string | null>

/** Mirrors claim_fpc's `GATE_NONE`: the configured-but-closed gate of a rail entered by gift. */
export const CLAIM_FPC_GATE_NONE = 1

export type ClaimFpcGateKind = keyof typeof CLAIM_FPC_GATE_FUNCTIONS

export const CLAIM_FPC_GATE_KINDS = Object.keys(CLAIM_FPC_GATE_FUNCTIONS) as ClaimFpcGateKind[]

/** The gate function's ABI, from the deployed artifact. */
function gateFunctionAbi(artifact: ContractArtifact, kind: ClaimFpcGateKind) {
  const name = CLAIM_FPC_GATE_FUNCTIONS[kind]
  const abi = artifact.functions.find((f) => f.name === name)
  if (!abi) {
    throw new Error(
      `ClaimFPC artifact has no "${name}" gate — it predates the "${kind}" rail; ` +
        "pin the contract again with pnpm pin:contracts claim_fpc",
    )
  }
  return abi
}

/**
 * The selector a rail's `gate_selector` must carry to run `kind`. Derived from the artifact the
 * deploy is about to deploy, so a renamed or re-signatured gate cannot be configured stale.
 */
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

/** The witnesses one gate kind consumes. `subscribe` carries only their hash. A rail with no gate
 * takes none: naming it builds a subscribe the rail refuses, which is what a test of that sends. */
export type ClaimFpcGateWitness =
  | ({ kind: "nameClaim" } & NameClaimWitness)
  | ({ kind: "depositReceipt" } & DepositReceiptWitness)
  | ({ kind: "registration" } & RegistrationWitness)
  | ({ kind: "migration" } & MigrationWitness)
  | { kind: "none" }

/** A gate's arguments, in its ABI's order. */
export function gateArgs(user: AztecAddress, gate: ClaimFpcGateWitness): unknown[] {
  if (gate.kind === "none") return []
  if (gate.kind === "depositReceipt") {
    return [user, gate.r, gate.validUntil, Array.from(gate.receiptSig)]
  }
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
  if (gate.kind === "migration") {
    return [
      user,
      Array.from(gate.nameHash),
      Array.from(gate.nonce),
      Array.from(gate.deadline),
      Array.from(gate.claimSig),
      Array.from(gate.bootstrapPubKeyX),
      Array.from(gate.bootstrapPubKeyY),
      Array.from(gate.keyWitness),
    ]
  }
  return [
    user,
    Array.from(gate.nameHash),
    Array.from(gate.account),
    gate.r,
    Array.from(gate.deadline),
    Array.from(gate.claimSig),
  ]
}

/** Mirrors claim_fpc's `DOM_SEP__NAME_CLAIM_NONCE`. */
export const DOM_SEP_NAME_CLAIM_NONCE = 1242

/**
 * The nonce of a NameClaim that admits `user` through the NameClaim gate. L1 only checks that a
 * claim's nonce is unused, so the wallet picks it. `r` keeps the nonce from naming the user in
 * public: derive it from the master secret, so a restored wallet finds it again.
 */
export async function nameClaimNonce(user: AztecAddress, r: Fr): Promise<Uint8Array> {
  const nonce = await poseidon2HashWithSeparator([user.toField(), r], DOM_SEP_NAME_CLAIM_NONCE)
  return new Uint8Array(nonce.toBuffer())
}

/**
 * The NameClaim gate's witnesses: the domain owner's claim over an OxideAccount, whose nonce is
 * `nameClaimNonce(user, r)`. All byte arrays big-endian. `r` derives from the master secret and the
 * rest is in the claim's L1 log, so a restored wallet rebuilds them.
 */
export interface NameClaimWitness {
  /** The name the L1 side commits to: the claimed node, and the one the registry stores. */
  nameHash: Uint8Array // 32
  /** The OxideAccount the claim names. It is the gate's identity. */
  account: Uint8Array // 20
  r: Fr
  deadline: Uint8Array // 32 (uint256; signed data only, never enforced)
  claimSig: Uint8Array // 64 (r||s of the domain owner's EIP-712 signature; pubkey pinned in config)
}

/**
 * The deposit receipt gate's witnesses: the account service's receipt for the deposit of the sign-up
 * whose NameClaim has the nonce `nameClaimNonce(user, r)`.
 */
export interface DepositReceiptWitness {
  r: Fr
  /** L1 time, in seconds. The tx must land by it. */
  validUntil: bigint
  receiptSig: Uint8Array // 64 (r||s of the domain owner's EIP-712 signature)
}

/**
 * The migration gate's witnesses: the bootstrap key proof, and the domain owner's claim over the
 * account that key derives. The gate admits a claim whose deadline is at most the config's cutoff.
 */
export interface MigrationWitness extends BootstrapKeyProof {
  nameHash: Uint8Array // 32
  nonce: Uint8Array // 32 (uint256)
  deadline: Uint8Array // 32 (uint256)
  claimSig: Uint8Array // 64
}

/**
 * The registration gate's witnesses: the bootstrap key proof, plus the leaf of the NamePortal
 * message naming that key's address and the name. The key derives from the master secret and the
 * leaf index comes from the Inbox's logs (`findRegistrationMessage`, services/registrationMessage.ts),
 * so a wallet restored on a fresh device rebuilds them.
 */
export interface RegistrationWitness extends BootstrapKeyProof {
  nameHash: Uint8Array // 32
  leafIndex: Fr
}

interface CommonOpts {
  fpcAddress: AztecAddress
  fpcArtifact: ContractArtifact
  /** The rail this batch rides — its id in the deployed config (`railByName`). */
  railId: number
  user: AztecAddress
  /** The account whose call authorizes `intentHashes`, when it is not `user` (a paylink's escrow
   *  paying for a claim into the recipient's account). Owns the intent capsule. */
  intentsAccount?: AztecAddress
  innerCalls: FunctionCall[]
  /** The sum of the `Charge`s of the batch's calls into the FPC: the max cost of each relay it
   *  requests and the worth of each voucher it gifts. Absent means the batch carries neither. */
  charge?: bigint
  /**
   * The intent list the account's intents note commits to. The FPC never sees these — they feed
   * the PXE-side capsule `verify_private_authwit` reads. `combinedAuthWitness` (the user's one
   * signature over their intents-only hash) rides the payload of the batch whose
   * `authorize_intents` call writes that note; a batch that only reads the note carries none.
   */
  intentHashes?: Fr[]
  combinedAuthWitness?: AuthWitness
  /**
   * Tx-global capsules to carry alongside the intent capsule — the seam the
   * TEE-attested oxide-token flows use (seed/strict-mode/signature/DA
   * capsules are keyed by (contract, slot), so they ride the tx whole rather
   * than per-call).
   */
  extraCapsules?: Capsule[]
}

async function buildPayload(
  opts: CommonOpts,
  entrypoint: string,
  extraArgs: unknown[],
  extraArgsPreimages: HashedValues[] = [],
): Promise<ExecutionPayload> {
  const intentHashes = opts.intentHashes ?? []
  const account = opts.intentsAccount ?? opts.user
  // A batch that calls the account authorizes its intents and needs the signature. One that only
  // consumes them reads the intents note an earlier batch wrote.
  const authorizes = opts.innerCalls.some((call) => call.to.equals(account))
  if (intentHashes.length > 0 && authorizes && !opts.combinedAuthWitness) {
    throw new Error("intentHashes provided without the combined auth witness")
  }

  const { calls, extraHashedArgs } = await buildSponsoredCallBatch(opts.innerCalls)
  const abi = opts.fpcArtifact.functions.find((f) => f.name === entrypoint)
  if (!abi) throw new Error(`ClaimFPC artifact has no "${entrypoint}" function`)
  const selector = await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters)
  const args = encodeArguments(abi, [
    opts.railId,
    calls,
    opts.user,
    opts.charge ?? 0n,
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

/** What a batch asks of the FPC, read back from the `sponsor` or `subscribe` call it enters through. */
export function claimFpcBatchTerms(entrypoint: FunctionCall): {
  railId: number
  user: AztecAddress
  charge: bigint
} {
  // `buildPayload` ends both calls with (user, charge), and `subscribe` adds its gate's hash.
  const { args } = entrypoint
  const user = args.length - (entrypoint.name === "subscribe" ? 3 : 2)
  return {
    railId: Number(args[0]!.toBigInt()),
    user: AztecAddress.fromFieldUnsafe(args[user]!),
    charge: args[user + 1]!.toBigInt(),
  }
}

/**
 * Build the `subscribe` ExecutionPayload: onboarding onto one rail. The gate's witnesses ride the
 * tx's hashed args and `subscribe` carries only their hash, so the entrypoint's ABI is the same
 * whichever gate the rail names. The account's `authorize_intents` call rides `innerCalls` like any
 * other batched call. Send with `{ from: NO_FROM }` and `additionalScopes: [user]` — the user owns
 * every note the batch reads.
 */
export async function buildClaimSubscribePayload(
  opts: CommonOpts & {
    gate: ClaimFpcGateWitness
  },
): Promise<ExecutionPayload> {
  // No gate runs on such a rail: `subscribe` refuses it before reading the hash, so any hash serves.
  if (opts.gate.kind === "none") return buildPayload(opts, "subscribe", [Fr.ZERO])
  const abi = gateFunctionAbi(opts.fpcArtifact, opts.gate.kind)
  const gateArguments = await HashedValues.fromArgs(
    encodeArguments(abi, gateArgs(opts.user, opts.gate)),
  )
  return buildPayload(opts, "subscribe", [gateArguments.hash], [gateArguments])
}

/**
 * Build the `sponsor` ExecutionPayload: a follow-up sponsored batch on a rail the user already
 * holds. The batch's cost comes out of that rail's AllowanceNote, so the client supplies no date or
 * index.
 */
export async function buildClaimSponsorPayload(opts: CommonOpts): Promise<ExecutionPayload> {
  return buildPayload(opts, "sponsor", [])
}
