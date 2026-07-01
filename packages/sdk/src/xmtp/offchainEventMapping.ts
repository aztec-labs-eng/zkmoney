/**
 * Bridge between the SDK runtime `TokenTransferEventMessage` (Fr / AztecAddress
 * / TxHash / bigint) and the JSON-safe shape carried inside
 * `AztecSendTransferContent.offchainEvent`.
 *
 * Pure functions — no I/O, no async. Round-trippable:
 *   toTransferEventMessage(fromTransferEventMessage(msg))  ≡  msg
 *
 * Callers should treat a throw here as malformed input: `Fr.fromString`,
 * `AztecAddress.fromString`, `TxHash.fromString` and `BigInt(...)` reject
 * unparseable hex / numeric strings, surfacing the underlying error.
 */

import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { TxHash } from "@aztec/stdlib/tx"

import type { AztecSendTransferContent } from "./types.js"
import type { TokenTransferEventMessage } from "../services/TokenService.js"

/** Encoded shape of `offchainEvent` carried in the XMTP payload. */
export type EncodedOffchainEvent = NonNullable<AztecSendTransferContent["offchainEvent"]>

/**
 * Project a runtime `TokenTransferEventMessage` into the JSON-safe form that
 * sits inside `AztecSendTransferContent.offchainEvent`. The codec's Zod schema
 * validates the result on encode, so the output is guaranteed to satisfy the
 * schema's hex / numeric-string constraints (each `Fr.toString()` produces a
 * canonical 0x-prefixed 32-byte hex string).
 */
export function fromTransferEventMessage(
  msg: TokenTransferEventMessage,
): EncodedOffchainEvent {
  return {
    ciphertext: msg.ciphertext.map((fr) => fr.toString()),
    recipient: msg.recipient.toString(),
    contractAddress: msg.contractAddress.toString(),
    txHash: msg.txHash.toString(),
    anchorBlockTimestamp: msg.anchorBlockTimestamp.toString(),
    blockNumber: msg.blockNumber,
  }
}

/**
 * Hydrate the JSON-safe form back into a runtime `TokenTransferEventMessage`.
 * The codec's Zod schema has already validated shape on decode; this only
 * rehydrates the runtime types.
 *
 * Throws if any hex / numeric value is malformed — by construction this only
 * happens if a caller invokes the helper on a payload that didn't pass the
 * codec's schema validation first.
 */
export function toTransferEventMessage(
  encoded: EncodedOffchainEvent,
): TokenTransferEventMessage {
  return {
    ciphertext: encoded.ciphertext.map((hex) => Fr.fromString(hex)),
    recipient: AztecAddress.fromStringUnsafe(encoded.recipient),
    contractAddress: AztecAddress.fromStringUnsafe(encoded.contractAddress),
    txHash: TxHash.fromString(encoded.txHash),
    anchorBlockTimestamp: BigInt(encoded.anchorBlockTimestamp),
    blockNumber: encoded.blockNumber,
  }
}
