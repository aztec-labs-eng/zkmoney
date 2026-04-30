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
    paylinkCiphertext: record.paylinkCiphertext,
  }
}

function encodeExecutionPayload(payload: ExecutionPayload): SerializedExecutionPayload {
  // Each member type has a `toJSON()` (per upstream Zod schema convention).
  // `JSON.stringify` would call them automatically, but we emit the structure
  // directly so the wire shape is type-checked at this boundary instead of
  // hidden behind a string round-trip.
  return {
    calls: payload.calls.map((c) => (c as unknown as { toJSON(): unknown }).toJSON()),
    authWitnesses: payload.authWitnesses.map(
      (w) => (w as unknown as { toJSON(): unknown }).toJSON(),
    ),
    capsules: payload.capsules.map((c) => (c as unknown as { toJSON(): unknown }).toJSON()),
    extraHashedArgs: payload.extraHashedArgs.map(
      (h) => (h as unknown as { toJSON(): unknown }).toJSON(),
    ),
    feePayer: payload.feePayer
      ? (payload.feePayer as unknown as { toJSON(): unknown }).toJSON()
      : undefined,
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
