import { z } from "zod"

/**
 * Aztec fund-transfer content carried by the custom XMTP content type
 * `obsidion.xyz/aztec-fund-transfer:1.0`.
 *
 * Emitted by the sender after a tag-to-tag transfer has been confirmed
 * on their PXE. The recipient verifies the claimed `noteHash` (or
 * `paylinkCommitment`) against their local PXE state before rendering
 * this as a payment bubble.
 */
export const AztecFundTransferContentSchema = z.object({
  /** Sender's Aztec tag (normalized form, e.g. `"alice"`) */
  senderTag: z.string().min(1),

  /** Optional human-facing name the sender has chosen to share */
  senderDisplayName: z.string().max(100).optional(),

  /**
   * Hex-encoded reference to the note or commitment the recipient can verify
   * against their local PXE. For direct tag-to-tag sends this is the note
   * commitment / hash; for paylinks it's the paylink commitment.
   */
  noteHash: z
    .string()
    .regex(/^0x[0-9a-fA-F]+$/)
    .min(4),

  /** Optional paylink commitment for paylink-backed sends */
  paylinkCommitment: z
    .string()
    .regex(/^0x[0-9a-fA-F]+$/)
    .optional(),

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
})

export type AztecFundTransferContent = z.infer<typeof AztecFundTransferContentSchema>

/**
 * Error thrown by the codec when a payload cannot be decoded.
 * Wraps the underlying JSON / schema error with a typed surface so callers
 * can filter these out of logs without touching msgpack / Zod internals.
 */
export class CodecDecodeError extends Error {
  constructor(
    message: string,
    public readonly cause?: unknown,
  ) {
    super(message)
    this.name = "CodecDecodeError"
  }
}
