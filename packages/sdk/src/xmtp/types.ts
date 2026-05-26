import { z } from "zod"

/**
 * Fixed length of the encrypted offchain transfer-event ciphertext, in `Fr`
 * field elements. Matches the upstream Aztec `OffchainMessage.payload` pad
 * length. Retained for backward-compatible validation of the deprecated
 * `offchainEvent` codec field; will be retired alongside that field. See
 * `docs/plans/2026-05-26-001-refactor-sdk-token-event-onchain-unconstrained-plan.md`.
 */
export const OFFCHAIN_EVENT_CIPHERTEXT_LEN = 15

/**
 * Aztec send-transfer content carried by the custom XMTP content type
 * `obsidion.xyz/aztec-send-transfer:1.1`.
 *
 * Emitted by the sender after a tag-to-tag transfer has been confirmed on
 * their PXE. The recipient discovers the corresponding `TransferEvent` via
 * normal PXE block sync (the contract emits it with
 * `MessageDelivery.ONCHAIN_UNCONSTRAINED`) and verifies it against the
 * payload's metadata using `TokenService.verifyTransferClaims`.
 *
 * The `offchainEvent` field is retained on the schema for backward-
 * compatible wire format only — no SDK-internal caller populates it.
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
   * @deprecated Token `TransferEvent` is now delivered via
   * `MessageDelivery.ONCHAIN_UNCONSTRAINED`; the recipient's PXE picks it
   * up through normal block sync, not via this out-of-band ciphertext.
   * The field is retained for backward-compatible wire format only; no
   * SDK-internal caller populates it. Will be retired in a follow-up
   * unit. See
   * `docs/plans/2026-05-26-001-refactor-sdk-token-event-onchain-unconstrained-plan.md`.
   *
   * Schema reference (still enforced for in-flight messages):
   *   - `ciphertext`: array of exactly 15 hex `Fr` values
   *     (`OffchainMessage.payload` pad-to-15 invariant)
   *   - `recipient` / `contractAddress`: `AztecAddress.toString()`
   *   - `txHash`: `TxHash.toString()`
   *   - `anchorBlockTimestamp`: stringified bigint
   *   - `blockNumber`: sender's current head at broadcast time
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
