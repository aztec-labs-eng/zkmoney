/**
 * Internal helpers for round-tripping a `PendingTxRecord` through JSON +
 * encrypted storage.
 *
 * Strategy: each runtime field on the record has a known Zod schema upstream
 * (`@aztec/stdlib`); we encode by leveraging the types' `toJSON()` methods
 * (called automatically by `JSON.stringify`) and a small wrapper that strips
 * the non-serializable `walletFeePaymentMethod`. We decode by parsing the
 * intermediate JSON object through the right schema for each field.
 *
 * Why not a single top-level schema? `ExecutionPayload` and `FeeOptions` have
 * no class-level schema upstream — only their member types do. A composite
 * Zod object built here would duplicate upstream wiring; doing the parse
 * field-by-field is shorter and keeps drift localized.
 */

import { Fr } from "@aztec/foundation/curves/bn254"
import { jsonStringify } from "@aztec/foundation/json-rpc"
import { AuthWitness } from "@aztec/stdlib/auth-witness"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { FunctionCall } from "@aztec/stdlib/abi"
import { GasSettings } from "@aztec/stdlib/gas"
import { Capsule, ExecutionPayload, HashedValues } from "@aztec/stdlib/tx"
import type { PendingTxRecord } from "@obsidion/sdk"

/**
 * Local alias for the `feeOptions` field's type — derived from the canonical
 * `PendingTxRecord` declaration so we don't take a direct dep on
 * `@aztec/wallet-sdk` (front-core does not list it). When `PendingTxRecord`'s
 * `feeOptions` shape changes upstream, this alias picks it up automatically.
 */
type FeeOptions = PendingTxRecord["feeOptions"]

/**
 * Wire-format representation of a `PendingTxRecord` once the runtime classes
 * are flattened through `toJSON()`. Plain JSON-roundtrippable.
 */
export interface SerializedPendingTxRecord {
  readonly txHash: string
  readonly txNonce: unknown
  readonly from: unknown
  readonly executionPayload: SerializedExecutionPayload
  readonly feeOptions: SerializedFeeOptions
  readonly expiresAtMs: number
  readonly submittedAt: number
  readonly kind: PendingTxRecord["kind"]
  /**
   * Snapshot of the FPC fee setup `FunctionCall` (cancel/speed-up rebuild
   * input). Optional — undefined when the original tx had no FPC fee.
   */
  readonly feeSetupCall?: unknown
  readonly paylinkCiphertext?: string
}

export interface SerializedExecutionPayload {
  readonly calls: readonly unknown[]
  readonly authWitnesses: readonly unknown[]
  readonly capsules: readonly unknown[]
  readonly extraHashedArgs: readonly unknown[]
  readonly feePayer?: unknown
}

export interface SerializedFeeOptions {
  /**
   * The runtime `walletFeePaymentMethod` instance is dropped — the wallet
   * rebuilds it from `accountFeePaymentMethodOptions` + the account's
   * existing factory before re-using the record.
   */
  readonly accountFeePaymentMethodOptions?: unknown
  readonly gasSettings: unknown
}

// ---------------------------------------------------------------------------
// Encode (runtime → wire)
// ---------------------------------------------------------------------------

/**
 * Convert a runtime record into the JSON-roundtrippable wire format.
 * Drops `feeOptions.walletFeePaymentMethod` (non-serializable runtime instance).
 */
export function encodeRecord(record: PendingTxRecord): SerializedPendingTxRecord {
  return {
    txHash: record.txHash,
    txNonce: record.txNonce.toJSON(),
    from: record.from.toJSON(),
    executionPayload: encodeExecutionPayload(record.executionPayload),
    feeOptions: encodeFeeOptions(record.feeOptions),
    expiresAtMs: record.expiresAtMs,
    submittedAt: record.submittedAt,
    kind: record.kind,
    // FunctionCall has no instance `toJSON` — round-trip via jsonStringify
    // for the same reason `encodeExecutionPayload` does.
    feeSetupCall:
      record.feeSetupCall === undefined
        ? undefined
        : JSON.parse(jsonStringify(record.feeSetupCall)),
    paylinkCiphertext: record.paylinkCiphertext,
  }
}

function encodeExecutionPayload(payload: ExecutionPayload): SerializedExecutionPayload {
  // Round-trip via `jsonStringify` so each entry's encoding follows upstream
  // conventions (bigints → strings, Buffers → base64, plus any class-level
  // `toJSON()`). `FunctionCall` and `HashedValues` define a parsing schema
  // but no instance `toJSON()`, so calling `.toJSON()` directly threw "is
  // not a function" at runtime (encountered as soon as the encrypted
  // PendingTxStore was wired up in test mode). `AuthWitness`, `Capsule`,
  // and `AztecAddress` DO define `toJSON()` — `JSON.stringify` will use it
  // when present, so their wire shape is preserved. The decode side's
  // `*.schema.parse(...)` rebuilds the runtime instances regardless of
  // which encoding path was taken.
  const through = <T>(value: T): unknown => JSON.parse(jsonStringify(value))
  return {
    calls: payload.calls.map(through),
    authWitnesses: payload.authWitnesses.map(through),
    capsules: payload.capsules.map(through),
    extraHashedArgs: payload.extraHashedArgs.map(through),
    feePayer: payload.feePayer ? through(payload.feePayer) : undefined,
  }
}

function encodeFeeOptions(options: FeeOptions): SerializedFeeOptions {
  // `accountFeePaymentMethodOptions` is wallet-defined opaque data — we
  // round-trip via jsonStringify/JSON.parse so any nested bigints/buffers
  // survive identically to how they would in jsonStringify of the whole
  // record. This keeps non-Zod-typed payloads honest.
  const account = options.accountFeePaymentMethodOptions
  const accountWire =
    account === undefined ? undefined : JSON.parse(jsonStringify(account))
  // `GasSettings` doesn't expose `toJSON()`; its Zod schema parses the
  // underlying field shape. We round-trip via jsonStringify so nested
  // bigints in `Gas` / `GasFees` are encoded uniformly.
  return {
    accountFeePaymentMethodOptions: accountWire,
    gasSettings: JSON.parse(jsonStringify(options.gasSettings)),
  }
}

/** JSON-string form for transport through the storage adapter. */
export function serializeRecord(record: PendingTxRecord): string {
  return jsonStringify(encodeRecord(record))
}

// ---------------------------------------------------------------------------
// Decode (wire → runtime)
// ---------------------------------------------------------------------------

/**
 * Parse the JSON wire format back into runtime classes. Fails loudly on
 * schema mismatch — callers (load()) are expected to drop-and-warn.
 */
export function deserializeRecord(json: string): PendingTxRecord {
  const wire = JSON.parse(json) as SerializedPendingTxRecord
  return decodeRecord(wire)
}

export function decodeRecord(wire: SerializedPendingTxRecord): PendingTxRecord {
  return {
    txHash: wire.txHash,
    txNonce: Fr.schema.parse(wire.txNonce),
    from: AztecAddress.schema.parse(wire.from),
    executionPayload: decodeExecutionPayload(wire.executionPayload),
    feeOptions: decodeFeeOptions(wire.feeOptions),
    expiresAtMs: wire.expiresAtMs,
    submittedAt: wire.submittedAt,
    kind: wire.kind,
    feeSetupCall:
      wire.feeSetupCall === undefined
        ? undefined
        : FunctionCall.schema.parse(wire.feeSetupCall),
    paylinkCiphertext: wire.paylinkCiphertext,
  }
}

function decodeExecutionPayload(wire: SerializedExecutionPayload): ExecutionPayload {
  const calls = wire.calls.map((c) => FunctionCall.schema.parse(c))
  const authWitnesses = wire.authWitnesses.map((w) => AuthWitness.schema.parse(w))
  const capsules = wire.capsules.map((c) => Capsule.schema.parse(c))
  const extraHashedArgs = wire.extraHashedArgs.map((h) => HashedValues.schema.parse(h))
  const feePayer =
    wire.feePayer === undefined || wire.feePayer === null
      ? undefined
      : AztecAddress.schema.parse(wire.feePayer)
  return new ExecutionPayload(calls, authWitnesses, capsules, extraHashedArgs, feePayer)
}

function decodeFeeOptions(wire: SerializedFeeOptions): FeeOptions {
  return {
    // `walletFeePaymentMethod` is intentionally absent — see types.ts comment.
    // Wallet rebuilds it post-load via its existing factory.
    accountFeePaymentMethodOptions:
      wire.accountFeePaymentMethodOptions === undefined
        ? undefined
        : (wire.accountFeePaymentMethodOptions as FeeOptions["accountFeePaymentMethodOptions"]),
    gasSettings: GasSettings.schema.parse(wire.gasSettings),
  }
}
