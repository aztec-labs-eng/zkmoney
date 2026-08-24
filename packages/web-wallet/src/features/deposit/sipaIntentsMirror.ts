/**
 * LOCAL interface-mirror for the generic SIPA-intents wallet lib (branch
 * `feat/sipa-intents-wallet`, spec: docs/proposals/sipa-intents.md). That lib is NOT vendored on
 * this base yet (Phase 4), so this file reproduces the exact shapes the receive/deposit surface
 * consumes. Every export below matches a real symbol from `@obsidion/front-core` or `@obsidion/sdk`,
 * so Phase 4 is a one-line import swap per site — see PHASE-4 markers.
 *
 * This is the LOW-LEVEL companion to the high-level intent-triple adapter
 * (`features/intents/contract.ts`, the broadcast/registration lane): the create2 derivation, the
 * deploy/sweep codec, and the note decode that the deposit-intent sweep needs — all of which the
 * real lib places in `@obsidion/front-core` (deposits/sipa) and `@obsidion/sdk` (sipaClaim), not in
 * one adapter file.
 *
 * Model: a SIPA commits to one word, `intentHash = keccak256(intentData)`, and its create2 address
 * commits to `(implementation, intentHash, plumbing)`. The implementation IS the intent type — a
 * `DepositSIPA` / `RegistrationSIPA` clone. A received deposit is the deposit intent:
 * `intentData = abi.encode(recipientCommitment)`, `implementation = Registry.depositSIPAImplementation()`.
 */
import { toBufferBE } from "@aztec/foundation/bigint-buffer"
import { keccak256 as keccakBytes } from "@aztec/foundation/crypto/keccak"
import { EthAddress } from "@aztec/foundation/eth-address"
import {
  encodeAbiParameters,
  encodeFunctionData,
  keccak256,
  multicall3Abi,
  toHex,
  type Abi,
  type Address,
  type Hex,
  type PublicClient,
} from "viem"

// ─────────────────────────────────────────────────────────────────────────────
// PHASE-4: `@obsidion/front-core` — deposits/sipa (computeSIPAAddress + creation code)
// ─────────────────────────────────────────────────────────────────────────────

/** ERC-1167 clone-with-immutable-args init-code template (OpenZeppelin 5.6.1). */
const CLONE_RUNTIME_BASE_LENGTH = 0x2d
const CLONE_INITCODE_HEAD = "0x3d81600a3d39f3363d3d373d3d3d363d73"
const CLONE_INITCODE_TAIL = "0x5af43d82803e903d91602b57fd5bf3"

const ZERO_SALT = Buffer.alloc(32)

export interface SipaAddressInputs {
  /** The create2 deployer — the Registry (SIPAFactory is a delegatecalled library). */
  registry: EthAddress
  /** The intent-type implementation the clone delegates to (deposit / registration impl). */
  implementation: EthAddress
  /** `keccak256(intentData)` — the single committed word, as its raw 32 bytes. */
  intentHash: Buffer
  recoveryAddress: EthAddress
  rollupVersion: bigint
  depositPool: EthAddress
  depositFeeStore: EthAddress
  resweepable: boolean
}

/** An address as one 32-byte abi.encode word (left-padded). */
function addressWord(address: EthAddress): Buffer {
  return Buffer.concat([Buffer.alloc(12), address.toBuffer()])
}

/**
 * Offline create2 derivation — the recipient-side mirror of `SIPAFactory.computeSIPA`
 * (`Clones.predictDeterministicAddressWithImmutableArgs(implementation, args, bytes32(0))`). The
 * six immutable `Args` words are `intentHash, recoveryAddress, rollupVersion, depositPool,
 * depositFeeStore, resweepable` — no recipient word, no per-intent field.
 */
export function computeSIPAAddress(inputs: SipaAddressInputs): EthAddress {
  if (inputs.intentHash.length !== 32) {
    throw new Error(`computeSIPAAddress: intentHash must be 32 bytes, got ${inputs.intentHash.length}`)
  }
  const args = Buffer.concat([
    inputs.intentHash,
    addressWord(inputs.recoveryAddress),
    toBufferBE(inputs.rollupVersion, 32),
    addressWord(inputs.depositPool),
    addressWord(inputs.depositFeeStore),
    toBufferBE(inputs.resweepable ? 1n : 0n, 32),
  ])
  const runtimeLength = args.length + CLONE_RUNTIME_BASE_LENGTH
  const sizePrefix = Buffer.from([0x61, (runtimeLength >> 8) & 0xff, runtimeLength & 0xff])
  const initCode = Buffer.concat([
    sizePrefix,
    Buffer.from(CLONE_INITCODE_HEAD.slice(2), "hex"),
    inputs.implementation.toBuffer(),
    Buffer.from(CLONE_INITCODE_TAIL.slice(2), "hex"),
    args,
  ])
  const digest = keccakBytes(
    Buffer.concat([Buffer.from([0xff]), inputs.registry.toBuffer(), ZERO_SALT, keccakBytes(initCode)]),
  )
  return new EthAddress(digest.subarray(12))
}

// ─────────────────────────────────────────────────────────────────────────────
// PHASE-4: `@obsidion/sdk` — sipaIntents (intent builders + intent-type impl reads)
// ─────────────────────────────────────────────────────────────────────────────

/** The Registry's intent-type implementation getters — deployment-constant per registry. */
const SIPA_IMPLEMENTATION_ABI = [
  {
    type: "function",
    name: "depositSIPAImplementation",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "address" }],
  },
] as const satisfies Abi

/** Read the deposit intent-type implementation (`Registry.depositSIPAImplementation()`). */
export async function readDepositSIPAImplementation(
  publicClient: PublicClient,
  accountRegistry: Address,
): Promise<Address> {
  return (await publicClient.readContract({
    address: accountRegistry,
    abi: SIPA_IMPLEMENTATION_ABI,
    functionName: "depositSIPAImplementation",
  })) as Address
}

/** A built intent: what a SIPA commits to plus what the sweep reveals. */
export interface SipaIntent {
  /** The intent-type implementation each SIPA clones (`DepositSIPA` / `RegistrationSIPA`). */
  implementation: Address
  /** `keccak256(intentData)` — the single committed word, baked into the clone. */
  intentHash: Hex
  /** The abi-encoded intent record, re-hashed against `intentHash` at sweep. */
  intentData: Hex
  /** Non-committed data the intent's `_execute` consumes; `0x` for a deposit. */
  proofs: Hex
}

/** `abi.encode(recipientCommitment)` — the deposit intent's revealed record. */
export function encodeDepositIntentData(recipientCommitment: Hex): Hex {
  return encodeAbiParameters([{ type: "bytes32" }], [recipientCommitment])
}

/** The deposit intent: forward the whole balance to an L2 recipient, no fee, no side effect. */
export function buildDepositIntent(params: { implementation: Address; recipientCommitment: Hex }): SipaIntent {
  const intentData = encodeDepositIntentData(params.recipientCommitment)
  return { implementation: params.implementation, intentHash: keccak256(intentData), intentData, proofs: "0x" }
}

/** Split a `bytes32` intentHash into the two big-endian u128 limbs the `SIPANote` carries. */
export function splitIntentHash(intentHash: Hex): { hi: bigint; lo: bigint } {
  const value = BigInt(intentHash)
  return { hi: value >> 128n, lo: value & ((1n << 128n) - 1n) }
}

/** Recombine the note's two big-endian u128 limbs back into the `bytes32` intentHash. */
export function joinIntentHash(hi: bigint, lo: bigint): Hex {
  return toHex((hi << 128n) | lo, { size: 32 })
}

// ─────────────────────────────────────────────────────────────────────────────
// PHASE-4: `@oxide/l1-contracts` (re-exported by `@obsidion/sdk`) — deploy/sweep codec
// ─────────────────────────────────────────────────────────────────────────────

/** Creation args that fix a SIPA's deterministic create2 address. */
export interface SipaDeployArgs {
  implementation: Address
  intentHash: Hex
  recoveryAddress: Address
  rollupVersion: bigint
  depositPool: Address
  depositFeeStore: Address
  resweepable: boolean
}

/** `SIPA.sweep(token, relayer, subsidyManager, intentData, proofs)` inputs. */
export interface SweepArgs {
  token: Address
  /** Address credited the pool's tip. */
  relayer: Address
  subsidyManager: Address
  /** The intent record revealed at sweep; `abi.encode(recipientCommitment)` for a deposit. */
  intentData: Hex
  /** Non-committed proofs the impl's `_execute` consumes; `0x` for a deposit. */
  proofs: Hex
}

const ACCOUNT_REGISTRY_DEPLOY_ABI = [
  {
    type: "function",
    name: "deploySIPAContract",
    stateMutability: "nonpayable",
    inputs: [
      { name: "implementation", type: "address" },
      { name: "intentHash", type: "bytes32" },
      { name: "recoveryAddress", type: "address" },
      { name: "rollupVersion", type: "uint256" },
      { name: "depositPool", type: "address" },
      { name: "depositFeeStore", type: "address" },
      { name: "resweepable", type: "bool" },
    ],
    outputs: [{ type: "address" }],
  },
] as const satisfies Abi

const SIPA_SWEEP_ABI = [
  {
    type: "function",
    name: "sweep",
    stateMutability: "nonpayable",
    inputs: [
      { name: "token", type: "address" },
      { name: "relayer", type: "address" },
      { name: "subsidyManager", type: "address" },
      { name: "intentData", type: "bytes" },
      { name: "proofs", type: "bytes" },
    ],
    outputs: [],
  },
] as const satisfies Abi

export function encodeDeploySIPAContract(args: SipaDeployArgs): Hex {
  return encodeFunctionData({
    abi: ACCOUNT_REGISTRY_DEPLOY_ABI,
    functionName: "deploySIPAContract",
    args: [
      args.implementation,
      args.intentHash,
      args.recoveryAddress,
      args.rollupVersion,
      args.depositPool,
      args.depositFeeStore,
      args.resweepable,
    ],
  })
}

export function encodeSweep(args: SweepArgs): Hex {
  return encodeFunctionData({
    abi: SIPA_SWEEP_ABI,
    functionName: "sweep",
    args: [args.token, args.relayer, args.subsidyManager, args.intentData, args.proofs],
  })
}

// ─────────────────────────────────────────────────────────────────────────────
// PHASE-4: `@obsidion/sdk` — sipaClaim (deploy-and-sweep builder + note discovery)
// ─────────────────────────────────────────────────────────────────────────────

/** The canonical cross-chain Multicall3 deployment. */
export const MULTICALL3_ADDRESS = "0xcA11bde05977b3631167028862bE2a173976CA11" as Address

export interface SipaSweepCall {
  to: Address
  data: Hex
}

/**
 * The permissionless deploy-and-sweep transaction. An undeployed SIPA is deployed and swept
 * atomically through Multicall3 `aggregate3`; a deployed SIPA is swept directly (a second
 * `deploySIPAContract` would revert on the create2 collision).
 */
export function buildSipaSweepCall(params: {
  deployed: boolean
  registry: Address
  sipa: Address
  deployArgs: SipaDeployArgs
  sweepArgs: SweepArgs
  multicall3?: Address
}): SipaSweepCall {
  const sweepData = encodeSweep(params.sweepArgs)
  if (params.deployed) {
    return { to: params.sipa, data: sweepData }
  }
  const calls = [
    { target: params.registry, allowFailure: false, callData: encodeDeploySIPAContract(params.deployArgs) },
    { target: params.sipa, allowFailure: false, callData: sweepData },
  ]
  return {
    to: params.multicall3 ?? MULTICALL3_ADDRESS,
    data: encodeFunctionData({ abi: multicall3Abi, functionName: "aggregate3", args: [calls] }),
  }
}

/** A recipient's decoded `SIPANote` — the discovery inputs it re-derives the SIPA address from. */
export interface SipaNote {
  /** The ECDH shared secret — the note's `shared_secret_salt`. */
  sharedSecretSalt: bigint
  resweepable: boolean
  /** `keccak256(intentData)`, recombined from the note's `intent_hash_hi/lo` limbs. */
  intentHash: Hex
}

/** The raw on-L2 note fields the generic `SIPANote` carries. */
interface RawSipaNote {
  shared_secret_salt: bigint | number | string
  resweepable: boolean | { isZero(): boolean }
  intent_hash_hi: bigint | number | string
  intent_hash_lo: bigint | number | string
}

/** The broadcaster surface `fetchSipaNotes` needs (structural, so it never couples to the base artifact). */
export interface SipaNoteBroadcaster {
  methods: {
    get_sipa_notes: (
      recipient: unknown,
      offset: number,
    ) => { simulate: (opts: { from: unknown }) => Promise<{ result: { len: bigint | number; storage: RawSipaNote[] } }> }
  }
}

const MAX_NOTES_PER_PAGE = 10

function toBig(value: bigint | number | string): bigint {
  return typeof value === "bigint" ? value : BigInt(value)
}

/**
 * Page `recipient`'s SIPA notes off the registered Publisher. The generic note carries the
 * intentHash as two big-endian u128 limbs (`intent_hash_hi/lo`), recombined here into the
 * committed `bytes32`; a note-discovered deposit resolves `implementation = DepositSIPA` by
 * context (the note has no implementation word).
 */
export async function fetchSipaNotes(
  broadcaster: SipaNoteBroadcaster,
  recipient: unknown,
): Promise<SipaNote[]> {
  const notes: SipaNote[] = []
  for (let offset = 0; ; offset += MAX_NOTES_PER_PAGE) {
    const { result } = await broadcaster.methods.get_sipa_notes(recipient, offset).simulate({ from: recipient })
    const len = Number(result.len)
    for (let i = 0; i < len; i++) {
      const note = result.storage[i]!
      const resweepable =
        typeof note.resweepable === "boolean" ? note.resweepable : !note.resweepable.isZero()
      notes.push({
        sharedSecretSalt: toBig(note.shared_secret_salt),
        resweepable,
        intentHash: joinIntentHash(toBig(note.intent_hash_hi), toBig(note.intent_hash_lo)),
      })
    }
    if (len < MAX_NOTES_PER_PAGE) break
  }
  return notes
}
