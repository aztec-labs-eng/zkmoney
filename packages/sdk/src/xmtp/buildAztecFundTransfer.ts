/**
 * Builder for the `AztecFundTransferContent` payload sent by the sender's
 * app immediately after a tag-to-tag transfer confirms.
 *
 * Pure function — no side effects, no I/O — so it can be unit-tested in
 * Node without a running XMTP client or PXE. The validated content is handed
 * to the XMTP codec (`AztecFundTransferCodec.encode`) by the caller, which
 * performs a second Zod validation on encode.
 */

import {
  AztecFundTransferContentSchema,
  type AztecFundTransferContent,
} from "./types.js"

export interface BuildAztecFundTransferArgs {
  /** Normalized Aztec tag of the sender (e.g. `"alice"`). */
  senderTag: string
  /** Optional display name the sender opts to share. */
  senderDisplayName?: string

  /**
   * Hex reference that the recipient can check against their local PXE
   * state to verify the claim. For MVP this is the Aztec L2 transaction
   * hash — the verifier (Unit 7) confirms a note landed in the recipient's
   * account whose source tx matches. A future iteration can populate an
   * actual note commitment or paylink commitment instead.
   */
  noteHash: string

  /** Optional paylink commitment for paylink-backed sends. */
  paylinkCommitment?: string

  /** The token's on-chain address (hex) and UI metadata. */
  token: {
    address: string
    symbol?: string
    decimals: number
  }

  /**
   * Amount in the token's smallest units as a string (or bigint, coerced
   * to string). Stringified to avoid JSON precision loss.
   */
  amountAtomic: string | bigint

  /** Optional short memo, ≤500 chars per the content-type schema. */
  memo?: string

  /**
   * Identifier for the Aztec network the transfer happened on — e.g.
   * `"aztec-sandbox"`, `"aztec-testnet"`. Keeps messages unambiguous when
   * a client has touched multiple networks.
   */
  networkId: string
}

/**
 * Build the content payload and validate it against the schema.
 *
 * Throws if the inputs violate the schema (e.g. malformed hex, oversized
 * memo, negative amount). Callers should treat a throw here as a bug to
 * fix at the call site, not a runtime error to retry.
 */
export function buildAztecFundTransfer(
  args: BuildAztecFundTransferArgs,
): AztecFundTransferContent {
  const amountStr =
    typeof args.amountAtomic === "bigint" ? args.amountAtomic.toString() : args.amountAtomic

  const draft: Record<string, unknown> = {
    senderTag: args.senderTag,
    noteHash: normalizeHex(args.noteHash),
    token: normalizeHex(args.token.address),
    amount: amountStr,
    decimals: args.token.decimals,
    networkId: args.networkId,
  }

  // Only include optional fields when they are meaningful — an absent memo
  // should be absent, not an empty string.
  if (args.senderDisplayName) draft.senderDisplayName = args.senderDisplayName
  if (args.paylinkCommitment) {
    draft.paylinkCommitment = normalizeHex(args.paylinkCommitment)
  }
  if (args.token.symbol) draft.tokenSymbol = args.token.symbol
  if (args.memo) draft.memo = args.memo

  return AztecFundTransferContentSchema.parse(draft)
}

function normalizeHex(input: string): string {
  const lower = input.toLowerCase()
  return lower.startsWith("0x") ? lower : `0x${lower}`
}
