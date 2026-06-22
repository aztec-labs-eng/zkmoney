import { z } from "zod"

/**
 * Aztec send-transfer content carried by the custom XMTP content type
 * `obsidion.xyz/aztec-send-transfer:2.0`.
 *
 * Emitted by the sender after a tag-to-tag transfer has been confirmed on
 * their PXE. The recipient discovers the corresponding `TransferEvent` via
 * normal PXE block sync (the contract emits it with
 * `MessageDelivery.ONCHAIN_UNCONSTRAINED`) and verifies it against the
 * payload's metadata using `TokenService.verifyTransferClaims`.
 *
 * The 2.0 wire shape carries `txHash` as a required top-level field so
 * the receiver can deterministically locate the on-chain `TransferEvent`
 * for verification. The legacy 1.1 `offchainEvent` field is removed.
 *
 * Paylink claims are delivered through a separate channel and do not flow
 * through this codec.
 */
export const AztecSendTransferContentSchema = z.object({
  /** Sender's Aztec tag (normalized form, e.g. `"alice"`) */
  senderTag: z.string().min(1),

  /** Token contract address (Aztec address, hex) */
  token: z
    .string()
    .regex(/^0x[0-9a-fA-F]+$/)
    .min(4),

  /** Optional token symbol/ticker for UI convenience (e.g. `"USDC"`) */
  tokenSymbol: z.string().max(16).optional(),

  /**
   * Raw amount as a stringified integer in the token's base units.
   * Stringified to avoid JSON number precision loss for large bigints.
   */
  amount: z.string().regex(/^[0-9]+$/),

  /** Decimals for the token (UI formatting only — authoritative source is on-chain metadata) */
  decimals: z.number().int().min(0).max(36),

  /** Optional short memo from the sender, capped to keep payloads small */
  memo: z.string().max(500).optional(),

  /**
   * Identifier for the Aztec network the transfer happened on.
   * Keeps messages from different networks unambiguous on the recipient side.
   */
  networkId: z.string().min(1),

  /**
   * Hash of the on-chain tx that emitted the `TransferEvent`. The recipient
   * looks up the receipt via this hash to derive the block number, then
   * runs `TokenService.verifyTransferClaims` (which scopes
   * `getPrivateEvents` by `txHash`) to assert the on-chain event matches
   * the wire-supplied claims. `TxHash.toString()` form.
   */
  txHash: z
    .string()
    .regex(/^0x[0-9a-fA-F]+$/)
    .min(4),
})

export type AztecSendTransferContent = z.infer<typeof AztecSendTransferContentSchema>

/**
 * Maximum accepted length of a connect-back `uuid` string, in characters.
 * A canonical UUID is 36 chars; we allow a generous bound so the handshake
 * can carry a longer opaque token if its format changes, while still keeping
 * the field bounded (no unbounded strings on the wire).
 */
export const CONNECT_BACK_UUID_MAX_LEN = 128

/**
 * Connect-back content carried by the custom XMTP content type
 * `obsidion.xyz/connect-back:1.0`.
 *
 * Emitted by the *scanner* of a QR / link handshake immediately after they
 * resolve the sharer's encrypted blob and add the sharer as a contact. It
 * carries the redeemed `uuid` back to the sharer over XMTP so the sharer can
 * match it against their local issued-blob store, auto-add the scanner, and
 * delete the blob (single-use). The blob is self-contained — this payload
 * carries no identity, only the opaque redeemed UUID.
 *
 * Payload encoding: UTF-8 JSON (mirrors `AztecSendTransferContentSchema`).
 */
export const ConnectBackContentSchema = z.object({
  /**
   * Payload schema version. Bounded small integer; lets the receiver reject
   * or branch on a wire version it doesn't understand. The content-type id
   * also carries a version, but an in-payload version keeps the two
   * decoupled if the schema evolves within a single content-type version.
   */
  version: z.number().int().min(1).max(255),

  /**
   * Opaque redeemed handshake UUID. Matched verbatim against the sharer's
   * local issued-blob store. Bounded length so the payload stays small and
   * an unbounded string can't be smuggled onto the wire.
   */
  uuid: z.string().min(1).max(CONNECT_BACK_UUID_MAX_LEN),
})

export type ConnectBackContent = z.infer<typeof ConnectBackContentSchema>

/**
 * Error thrown by the codec when a payload cannot be decoded.
 * Wraps the underlying JSON / schema error with a typed surface so callers
 * can filter these out of logs without touching msgpack / Zod internals.
 */
export class CodecDecodeError extends Error {
  constructor(message: string, public readonly cause?: unknown) {
    super(message)
    this.name = "CodecDecodeError"
  }
}
