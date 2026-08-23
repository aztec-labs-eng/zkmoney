/**
 * SIPA claim-input reads + sweep-call builder — the contract-touching
 * primitives of the deposit claim path. The broadcast note carries the
 * `shared_secret_salt` + `resweepable` flag; the claim inputs (inbox leaf
 * index + net amount) exist solely in the SIPA's L1 `Sweep` event, and the
 * L1→L2 message key needed for the settlement check lives in the portal's
 * `Deposit` event inside the same sweep transaction. Everything here is a
 * read or a calldata builder; the one L2 write-shaped call
 * (`store_deposit`) is a TokenService method because the token
 * contract lives there.
 */

import type { Address, Hex, PublicClient } from "viem"
import { decodeEventLog, encodeFunctionData, erc20Abi, multicall3Abi, toHex } from "viem"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import {
  DepositFeeStoreAbi,
  SIPAAbi,
  OxidePortalEventsAbi,
  encodeDeploySIPAContract,
  encodeRegistrationSweepPayload,
  encodeSweep,
  type DomainAuthArg,
  type SipaDeployArgs,
  type SweepArgs,
} from "@oxide/l1-contracts"
import { TX_AMOUNT_CAP } from "@oxide/oxide-lib/oxide_constants.gen.js"
import { packRegistrationPayload } from "@oxide/oxide-lib/registration_broadcast.js"
import type { SIPABroadcasterContract } from "@obsidion/contracts"

/** Matches aztec.nr `view_notes`' per-call cap (mirrors oxide-client). */
const MAX_NOTES_PER_PAGE = 10

/** The canonical cross-chain Multicall3 deployment. */
export const MULTICALL3_ADDRESS = "0xcA11bde05977b3631167028862bE2a173976CA11" as Address

/**
 * A recipient's decoded `SIPANote`: the shared-secret salt, the SIPA's `resweepable` flag, and its
 * `registration` commitment. A registration SIPA's create2 address commits to
 * `keccak256(registrationData)`, so the note carries that word as two big-endian u128 limbs;
 * `registration` is the recombined 32-byte hex (the zero hash for a plain deposit). Kept as bytes32,
 * never an `Fr` — the hash can exceed the field and a single-`Fr` round-trip would truncate it.
 */
export interface SipaNote {
  sharedSecretSalt: Fr
  resweepable: boolean
  registration: Hex
}

/**
 * Page `recipient`'s SIPA notes off the registered Publisher. Requires U2's
 * discovery setup (sender + contract registered) to have run in this PXE.
 */
export async function fetchSipaNotes(
  broadcaster: SIPABroadcasterContract,
  recipient: AztecAddress,
): Promise<SipaNote[]> {
  const notes: SipaNote[] = []
  for (let offset = 0; ; offset += MAX_NOTES_PER_PAGE) {
    const { result } = await broadcaster.methods
      .get_sipa_notes(recipient, offset)
      .simulate({ from: recipient })
    const len = Number(result.len)
    for (let i = 0; i < len; i++) {
      const note = result.storage[i]
      const secret = note.shared_secret_salt
      const resweepable = note.resweepable
      // The SIPA's `registration` (keccak256(registrationData); zero for a plain deposit) rides the
      // note as two big-endian u128 limbs — recombine into the full bytes32 rather than through a
      // single `Fr`, which would truncate a hash that exceeds the field.
      const registration = (BigInt(note.registration_hi) << 128n) | BigInt(note.registration_lo)
      notes.push({
        sharedSecretSalt: secret instanceof Fr ? secret : new Fr(BigInt(secret)),
        resweepable: resweepable instanceof Fr ? !resweepable.isZero() : Boolean(resweepable),
        registration: toHex(registration, { size: 32 }),
      })
    }
    if (len < MAX_NOTES_PER_PAGE) {
      break
    }
  }
  return notes
}

/** A SIPA `Sweep(index, amount)` event plus the tx that emitted it. */
export interface SipaSweepEvent {
  /** L1→L2 inbox leaf index — the claim's `inbox_index`. */
  index: bigint
  /** Net amount forwarded to the portal (gross − fee) — the claim's `amount`. */
  amount: bigint
  blockNumber: bigint
  /** The deploy-and-sweep tx; its receipt carries the portal `Deposit` event. */
  txHash: Hex
}

/** Cap on the backward scan when no explicit `fromBlock` is given. ~7 days of Sepolia blocks. */
const SWEEP_MAX_LOOKBACK_BLOCKS = 50_000n
/** Per-`getLogs` chunk. 10k is the ceiling public RPCs converge on; over it they reject outright. */
const SWEEP_LOG_RANGE_BLOCKS = 10_000n

/** Bounded, chunked `getContractEvents` — the shared scan shape of the sweep and funding reads. */
async function chunkedContractEvents(
  publicClient: PublicClient,
  request: { address: Address; abi: unknown; eventName: string; args?: unknown },
  fromBlock?: bigint,
  toBlock?: bigint,
): Promise<unknown[]> {
  // `cacheTime: 0` because viem caches `getBlockNumber` for a polling interval by default, which
  // makes the head lag a block or two. This value is an upper BOUND on the scan, so a lagging one
  // silently excludes the newest logs — a caller that sweeps and then reads sees nothing at all.
  const head = toBlock ?? (await publicClient.getBlockNumber({ cacheTime: 0 }))
  const start =
    fromBlock ?? (head > SWEEP_MAX_LOOKBACK_BLOCKS ? head - SWEEP_MAX_LOOKBACK_BLOCKS : 0n)

  const logs: unknown[] = []
  for (let from = start; from <= head; from += SWEEP_LOG_RANGE_BLOCKS) {
    const chunkEnd = from + SWEEP_LOG_RANGE_BLOCKS - 1n
    logs.push(
      ...((await publicClient.getContractEvents({
        ...request,
        fromBlock: from,
        toBlock: chunkEnd < head ? chunkEnd : head,
      } as never)) as unknown[]),
    )
  }
  return logs
}

/**
 * Read a SIPA's `Sweep` events — the ONLY source of the claim inputs.
 *
 * Bounded and chunked rather than one `earliest → latest` sweep: an unbounded range is rejected by
 * every rate-limited RPC and is slow even where it is allowed. A SIPA can be topped up and re-swept,
 * so this returns EVERY sweep in the window, not just the newest — each inbox index claims
 * independently, and stopping at the first hit would strand the earlier ones.
 *
 * Pass `fromBlock` when the caller knows when the deposit was funded; the default look-back is
 * finite, so a sweep older than it is invisible here. Pass `toBlock` to pin the upper bound —
 * one head shared across many SIPAs, and the value a caller persists as scanned-through.
 */
export async function readSweepEvents(
  publicClient: PublicClient,
  sipa: Address,
  fromBlock?: bigint,
  toBlock?: bigint,
): Promise<SipaSweepEvent[]> {
  const logs = await chunkedContractEvents(
    publicClient,
    { address: sipa, abi: SIPAAbi, eventName: "Sweep" },
    fromBlock,
    toBlock,
  )

  return logs.map((log) => {
    const { args, blockNumber, transactionHash } = log as {
      args: { index: bigint; amount: bigint }
      blockNumber: bigint
      transactionHash: Hex
    }
    return { index: args.index, amount: args.amount, blockNumber, txHash: transactionHash }
  })
}

/** An ERC-20 `Transfer` into a SIPA — the funding-attribution source. */
export interface SipaFundingTransfer {
  /** Token-level sender. A contract-mediated transfer attributes the intermediary, not the wallet. */
  from: Address
  amount: bigint
  blockNumber: bigint
  txHash: Hex
}

/**
 * Read the token `Transfer(to = sipa)` logs — who funded a SIPA, and with which
 * tx. Client-side replacement for the data the retired ens-gateway's on-chain
 * Transfer scan used to report. Same window semantics as `readSweepEvents`.
 */
export async function readFundingTransfers(
  publicClient: PublicClient,
  token: Address,
  sipa: Address,
  fromBlock?: bigint,
  toBlock?: bigint,
): Promise<SipaFundingTransfer[]> {
  const logs = await chunkedContractEvents(
    publicClient,
    { address: token, abi: erc20Abi, eventName: "Transfer", args: { to: sipa } },
    fromBlock,
    toBlock,
  )

  return logs.map((log) => {
    const { args, blockNumber, transactionHash } = log as {
      args: { from: Address; value: bigint }
      blockNumber: bigint
      transactionHash: Hex
    }
    return { from: args.from, amount: args.value, blockNumber, txHash: transactionHash }
  })
}

/**
 * Extract the L1→L2 message key for one swept deposit from the sweep tx's
 * receipt: the portal's `Deposit` event whose inbox `index` matches the
 * `Sweep`'s. A relayer batch can carry several sweeps in one Multicall3 tx,
 * so matching on the leaf index (not "first event") is load-bearing.
 * Returns null when no matching event exists (wrong tx / wrong portal).
 */
export async function readDepositMessageKey(
  publicClient: PublicClient,
  portal: Address,
  txHash: Hex,
  inboxIndex: bigint,
): Promise<Fr | null> {
  const receipt = await publicClient.getTransactionReceipt({ hash: txHash })
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== portal.toLowerCase()) continue
    let decoded: { args: { key: Hex; index: bigint } }
    try {
      decoded = decodeEventLog({
        abi: OxidePortalEventsAbi,
        eventName: "Deposit",
        topics: log.topics,
        data: log.data,
      }) as never as { args: { key: Hex; index: bigint } }
    } catch {
      // Not a Deposit event — skip. (Only the decode is guarded: a matching
      // event with a key outside the field must throw, not vanish.)
      continue
    }
    if (decoded.args.index === inboxIndex) {
      return Fr.fromHexString(decoded.args.key)
    }
  }
  return null
}

/** Where a SIPA's current funding sits between the deposit-fee floor and the per-transaction cap. */
export interface SipaFundingStatus {
  /** The SIPA's current `token` balance. */
  balance: bigint
  /** `DepositFeeStore.depositFee(token)` — a sweep hard-reverts unless balance > fee. */
  fee: bigint
  sweepable: boolean
}

/**
 * Classify a funded-but-unswept SIPA against the two-sided sweep window:
 * `fee < balance ≤ TX_AMOUNT_CAP + fee`. A sweep moves the WHOLE balance into
 * `Pool.relayedDeposit`, which hard-reverts at or below the fee and forwards `balance − fee` to the
 * portal — and it is that FORWARDED amount the per-transaction cap measures. `recoverERC20` is the
 * only exit outside the window. `balance = 0` after a sweep is normal.
 *
 * `params.fee` supplies the floor when the caller already holds it — a per-token
 * parameter, so one read serves any number of SIPAs.
 */
export async function readSipaFundingStatus(
  publicClient: PublicClient,
  params: { sipa: Address; token: Address; depositFeeStore: Address; fee?: bigint },
): Promise<SipaFundingStatus> {
  const [balance, fee] = await Promise.all([
    publicClient.readContract({
      address: params.token,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [params.sipa],
    } as never) as Promise<bigint>,
    params.fee ?? readDepositFee(publicClient, params.depositFeeStore, params.token),
  ])
  return { balance, fee, sweepable: balance > fee && balance - fee <= TX_AMOUNT_CAP }
}

/**
 * The protocol deposit-fee floor for `token`. The receive UX pre-checks
 * `amount > fee` before any send — `Pool.relayedDeposit` hard-reverts at or
 * below it, and a third-party sender has no client guard, which is why the
 * recovery affordance exists.
 */
export async function readDepositFee(
  publicClient: PublicClient,
  depositFeeStore: Address,
  token: Address,
): Promise<bigint> {
  return (await publicClient.readContract({
    address: depositFeeStore,
    abi: DepositFeeStoreAbi,
    functionName: "depositFee",
    args: [token],
  } as never)) as bigint
}

/** The L1 transaction target + calldata for a recipient-self-sweep. */
export interface SipaSweepCall {
  to: Address
  data: Hex
}

/**
 * `SIPA.recoverERC20(signature, target, token, nonce)` calldata — the
 * escape hatch for funds that cannot be swept (sub-fee funding, over-cap).
 * The signature comes from the derived recovery key (front-core
 * `signSipaRecovery`); any EOA can submit the transaction.
 */
export function encodeRecoverErc20Call(params: {
  sipa: Address
  signature: Hex
  target: Address
  token: Address
  nonce: Hex
}): SipaSweepCall {
  return {
    to: params.sipa,
    data: encodeFunctionData({
      abi: SIPAAbi,
      functionName: "recoverERC20",
      args: [params.signature, params.target, params.token, params.nonce],
    } as never),
  }
}

/**
 * Build the permissionless deploy-and-sweep transaction (the recipient-side
 * fallback for when no relayer picks a discovered deposit up). Mirrors the
 * relayer's own construction: an undeployed SIPA is deployed and swept
 * atomically through Multicall3 `aggregate3` (both sub-calls all-or-nothing);
 * a deployed SIPA is swept directly — a second `deploySIPAContract` would
 * revert on the CREATE2 collision. Pass the recipient's own L1 address as
 * `sweepArgs.relayer` so the pool tip returns to them. Submission is the
 * caller's channel (external wallet pays gas).
 */
export function buildSipaSweepCall(params: {
  /** Whether the SIPA already has code (`getCode` non-empty). */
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
    {
      target: params.registry,
      allowFailure: false,
      callData: encodeDeploySIPAContract(params.deployArgs),
    },
    { target: params.sipa, allowFailure: false, callData: sweepData },
  ]
  return {
    to: params.multicall3 ?? MULTICALL3_ADDRESS,
    data: encodeFunctionData({ abi: multicall3Abi, functionName: "aggregate3", args: [calls] }),
  }
}

/**
 * A `DomainAuth` / `FeeWaiver` calldata struct — nonce, deadline, and a secp256k1 signature. An
 * empty `signature` on a `FeeWaiver` means "no waiver" (the registration pays the fee).
 */
export type SweepSigStruct = DomainAuthArg

/** The empty `FeeWaiver` — an empty signature the registry reads as "no waiver". */
export const EMPTY_FEE_WAIVER: SweepSigStruct = { nonce: 0n, deadline: 0n, signature: "0x" }

/**
 * Inputs for the 6-arg-plus-waiver registration sweep overload
 * `SIPA.sweep(token, relayer, subsidyManager, registrationData, consentSig, domainAuth, feeWaiver)`
 * (registration-fee.md §SIPA). A relayer (or the self-custody router) passes these from the
 * broadcast payload; the registry re-verifies every field, so a bad broadcast only wastes gas.
 */
export interface RegistrationSweepArgs extends SweepArgs {
  /** ABI-encoded `RegistrationRecord`; must hash to the SIPA's `registration` arg. */
  registrationData: Hex
  /** Owner bootstrap-key signature over the consent digest. */
  consentSig: Hex
  /** The NameClaim the domain owner signed. */
  domainAuth: SweepSigStruct
  /** Optional operator fee waiver; {@link EMPTY_FEE_WAIVER} for a paid registration. */
  feeWaiver?: SweepSigStruct
}

/** `SIPA.sweep(...)` registration-overload calldata: registers the name and forwards the remainder. */
export function encodeRegistrationSweep(args: RegistrationSweepArgs): Hex {
  return encodeFunctionData({
    abi: SIPAAbi,
    functionName: "sweep",
    args: [
      args.token,
      args.relayer,
      args.subsidyManager,
      args.registrationData,
      args.consentSig,
      args.domainAuth,
      args.feeWaiver ?? EMPTY_FEE_WAIVER,
    ],
  } as never)
}

/** The arguments `SIPABroadcaster.broadcast_registration_sipa` takes: the note-delivery pair
 *  (`recipient` + `sharedSecretSalt`) the contract recomputes the recipient commitment from, the
 *  registration commitment as two big-endian u128 limbs, the plain SIPA metadata a relayer predicts
 *  the address from, and the packed registration sweep payload. */
export interface RegistrationBroadcastCall {
  recipient: AztecAddress
  sharedSecretSalt: Fr
  /** High/low 128-bit halves of `keccak256(registrationData)` (big-endian) — split, never one `Fr`. */
  registrationHi: bigint
  registrationLo: bigint
  recoveryAddress: EthAddress
  depositPool: EthAddress
  depositFeeStore: EthAddress
  resweepable: boolean
  payloadBytesLen: number
  payloadFields: Fr[]
}

/** Split a bytes32 `registration` into the big-endian u128 limbs the broadcast note carries. */
function splitRegistrationLimbs(registration?: Hex): { hi: bigint; lo: bigint } {
  const value = registration ? BigInt(registration) : 0n
  return { hi: value >> 128n, lo: value & ((1n << 128n) - 1n) }
}

/**
 * Pack a registration broadcast for `SIPABroadcaster.broadcast_registration_sipa` (registration-fee.md
 * §Relayers, D3a): the four sweep arguments — `registrationData`, `consentSig`, `domainAuth`,
 * `feeWaiver` — abi-encoded and chunked into the field array, exactly the layout the relayer reverses.
 * `recipient` + `sharedSecretSalt` are the note-delivery pair the contract commits into the recipient
 * commitment; `sipaArgs.registration` (`keccak256(registrationData)`) is split into the two u128 limbs.
 */
export function encodeRegistrationBroadcast(input: {
  /** The L2 recipient the SIPANote is delivered to; the contract commits it into the recipient hash. */
  recipient: Hex
  /** The SIPANote `shared_secret_salt` (ECDH secret) the recipient commitment binds to. */
  sharedSecretSalt: Hex
  sipaArgs: SipaDeployArgs
  registrationData: Hex
  consentSig: Hex
  domainAuth: SweepSigStruct
  feeWaiver: SweepSigStruct
}): RegistrationBroadcastCall {
  const blob = encodeRegistrationSweepPayload({
    registrationData: input.registrationData,
    consentSig: input.consentSig,
    domainAuth: input.domainAuth,
    feeWaiver: input.feeWaiver,
  })
  const { bytesLen, fields } = packRegistrationPayload(Buffer.from(blob.slice(2), "hex"))
  const a = input.sipaArgs
  const { hi, lo } = splitRegistrationLimbs(a.registration)
  return {
    recipient: AztecAddress.fromStringUnsafe(input.recipient),
    sharedSecretSalt: Fr.fromString(input.sharedSecretSalt),
    registrationHi: hi,
    registrationLo: lo,
    recoveryAddress: EthAddress.fromString(a.recoveryAddress),
    depositPool: EthAddress.fromString(a.depositPool),
    depositFeeStore: EthAddress.fromString(a.depositFeeStore),
    resweepable: a.resweepable,
    payloadBytesLen: bytesLen,
    payloadFields: fields,
  }
}

/**
 * The sweep encoder and the two argument shapes `buildSipaSweepCall` takes,
 * re-exported so callers outside this workspace (the web wallet) name the
 * vendored types directly instead of re-deriving them from the builder's
 * signature.
 */
export { encodeSweep } from "@oxide/l1-contracts"
export type { SipaDeployArgs, SweepArgs, DomainAuthArg } from "@oxide/l1-contracts"

/** The per-transaction deposit ceiling `sweepable` measures against, for callers that name it in UI. */
export { TX_AMOUNT_CAP } from "@oxide/oxide-lib/oxide_constants.gen.js"
