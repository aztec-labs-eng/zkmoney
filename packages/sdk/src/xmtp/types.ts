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
   *   - `blockNumber`: safe-integer block number. Since we don't know exactly the block
   *      number that the tx will be included in. We give them the current blocknumber,
   *      and the recipient can poll onwards from there.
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
