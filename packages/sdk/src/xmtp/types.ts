import { z } from "zod"

/**
 * Fixed length of the encrypted offchain transfer-event ciphertext, in `Fr`
 * field elements. Matches the upstream Aztec `OffchainMessage.payload` pad
 * length — `TokenTransferEventMessage` always carries exactly this many
 * entries, and the recipient's `consumeTransferEventAndVerifyClaims` call
 * expects the same shape on the way back in.
 */
export const OFFCHAIN_EVENT_CIPHERTEXT_LEN = 15

/**
 * Aztec send-transfer content carried by the custom XMTP content type
 * `obsidion.xyz/aztec-send-transfer:1.1`.
 *
 * Emitted by the sender after a tag-to-tag transfer has been confirmed on
 * their PXE. When the optional `offchainEvent` is present, the recipient can
 * hydrate it via `toTransferEventMessage` and feed it to
 * `TokenService.consumeTransferEventAndVerifyClaims` to drive the on-chain
 * `offchain_receive` call and surface the transfer in their activity feed
 * without polling.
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
   * Optional encrypted offchain transfer event. JSON-safe encoding of
   * `TokenTransferEventMessage` from `@obsidion/sdk`:
   *   - `ciphertext`: array of exactly 15 `Fr` values (each rendered via
   *     `Fr.toString()`) — matches the upstream
   *     `OffchainMessage.payload` pad-to-15 invariant. Any other length
   *     would not round-trip through `consumeTransferEventAndVerifyClaims`.
   *   - `recipient` / `contractAddress`: `AztecAddress.toString()`
   *   - `txHash`: `TxHash.toString()`
   *   - `anchorBlockTimestamp`: stringified bigint (avoids JSON number
   *     precision loss)
   *   - `blockNumber`: sender's current head — a search-start hint, since
   *      the actual inclusion block isn't known yet. Recipient polls from there.
   *
   * When present, the recipient hydrates this via `toTransferEventMessage`
   * and calls `TokenService.consumeTransferEventAndVerifyClaims`
   */
  offchainEvent: z
    .object({
      ciphertext: z
        .array(z.string().regex(/^0x[0-9a-fA-F]+$/))
        .length(OFFCHAIN_EVENT_CIPHERTEXT_LEN),
      recipient: z
        .string()
        .regex(/^0x[0-9a-fA-F]+$/)
        .min(4),
      contractAddress: z
        .string()
        .regex(/^0x[0-9a-fA-F]+$/)
        .min(4),
      txHash: z
        .string()
        .regex(/^0x[0-9a-fA-F]+$/)
        .min(4),
      anchorBlockTimestamp: z.string().regex(/^[0-9]+$/),
      blockNumber: z.number().int().nonnegative(),
    })
    .optional(),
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

/** Max accepted length of a `requestId` join key on the wire. */
export const PAYMENT_REQUEST_ID_MAX_LEN = 128

/** Max accepted length of a request `note`, mirroring the send-transfer memo cap. */
export const PAYMENT_REQUEST_NOTE_MAX_LEN = 500

/**
 * Payment-request content carried by the custom XMTP content type
 * `obsidion.xyz/payment-request:1.0`.
 *
 * A payment request is the inverse of a paylink: the requester asks to be paid,
 * and the payer fulfills it with an ordinary L2 send. Nothing is escrowed. This
 * single content type covers the whole lifecycle via a `kind`-discriminated
 * union, all keyed on the `requestId` join key threaded creator → payer → back:
 *
 *   - `request`           — the requester announces a bill to a contact.
 *   - `request-fulfilled` — the payer signals the fulfilling L2 tx back.
 *   - `request-declined`  — the payer signals a decline back.
 *
 * `requestId` is the join key that matches a fulfillment/decline to its
 * originating request across devices. Payloads carry no `Fr`/`Point` — only
 * strings/numbers — so the wire form is plain JSON (mirrors
 * `ConnectBackContentSchema`).
 */
export const AztecPaymentRequestContentSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("request"),
    /** Join key minted by the requester; echoed back on fulfill/decline. */
    requestId: z.string().min(1).max(PAYMENT_REQUEST_ID_MAX_LEN),
    /** Requester's Aztec tag (normalized, e.g. `"alice"`) — the payee. */
    requesterTag: z.string().min(1),
    /** Raw amount in the token's base units. `"0"` = "any amount". */
    amountAtomic: z.string().regex(/^[0-9]+$/),
    /** Token contract address (Aztec address, hex). */
    token: z
      .string()
      .regex(/^0x[0-9a-fA-F]+$/)
      .min(4),
    /** Optional token symbol/ticker for UI convenience (e.g. `"USDC"`). */
    tokenSymbol: z.string().max(16).optional(),
    /** Decimals for the token (UI formatting only). */
    decimals: z.number().int().min(0).max(36),
    /** Aztec network the request targets — keeps cross-network requests unambiguous. */
    networkId: z.string().min(1),
    /** Optional short note from the requester, capped to keep payloads small. */
    note: z.string().max(PAYMENT_REQUEST_NOTE_MAX_LEN).optional(),
    /** Optional soft expiry (epoch ms) — checked at the UI, not in decode. */
    expiresAt: z.number().int().nonnegative().optional(),
  }),
  z.object({
    kind: z.literal("request-fulfilled"),
    requestId: z.string().min(1).max(PAYMENT_REQUEST_ID_MAX_LEN),
    /** Hash of the L2 send that fulfilled the request. */
    fulfillmentTxHash: z
      .string()
      .regex(/^0x[0-9a-fA-F]+$/)
      .min(4),
    networkId: z.string().min(1),
  }),
  z.object({
    kind: z.literal("request-declined"),
    requestId: z.string().min(1).max(PAYMENT_REQUEST_ID_MAX_LEN),
    networkId: z.string().min(1),
  }),
])

export type AztecPaymentRequestContent = z.infer<typeof AztecPaymentRequestContentSchema>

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
