/**
 * Builder for the `AztecSendTransferContent` payload sent by the sender's
 * app immediately after a tag-to-tag transfer confirms.
 *
 * Pure function — no side effects, no I/O — so it can be unit-tested in
 * Node without a running XMTP client or PXE. The validated content is handed
 * to the XMTP codec (`AztecSendTransferCodec.encode`) by the caller, which
 * performs a second Zod validation on encode.
 */

import {
  AztecSendTransferContentSchema,
  type AztecSendTransferContent,
} from "./types.js"
import { fromTransferEventMessage } from "./offchainEventMapping.js"
import type { TokenTransferEventMessage } from "../services/TokenService.js"

export interface BuildAztecSendTransferArgs {
  /** Normalized Aztec tag of the sender (e.g. `"alice"`). */
  senderTag: string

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

  /**
   * @deprecated Token `TransferEvent` is now delivered via
   * `MessageDelivery.ONCHAIN_UNCONSTRAINED`; recipients discover it through
   * normal PXE event sync, not via an out-of-band ciphertext. This field is
   * kept on the codec for backward-compatible wire format; no internal
   * caller populates it. Will be retired in a follow-up unit. See
   * `docs/plans/2026-05-26-001-refactor-sdk-token-event-onchain-unconstrained-plan.md`.
   */
  offchainEvent?: TokenTransferEventMessage
}

/**
 * Build the content payload and validate it against the schema.
 *
 * Throws if the inputs violate the schema (e.g. malformed hex, oversized
 * memo, negative amount). Callers should treat a throw here as a bug to
 * fix at the call site, not a runtime error to retry.
 */
export function buildAztecSendTransfer(
  args: BuildAztecSendTransferArgs,
): AztecSendTransferContent {
  const amountStr =
    typeof args.amountAtomic === "bigint" ? args.amountAtomic.toString() : args.amountAtomic

  const draft: Record<string, unknown> = {
    senderTag: args.senderTag,
    token: normalizeHex(args.token.address),
    amount: amountStr,
    decimals: args.token.decimals,
    networkId: args.networkId,
  }

  // Only include optional fields when they are meaningful — an absent memo
  // should be absent, not an empty string.
  if (args.token.symbol) draft.tokenSymbol = args.token.symbol
  if (args.memo) draft.memo = args.memo
  if (args.offchainEvent) {
    draft.offchainEvent = fromTransferEventMessage(args.offchainEvent)
  }

  return AztecSendTransferContentSchema.parse(draft)
}

function normalizeHex(input: string): string {
  const lower = input.toLowerCase()
  return lower.startsWith("0x") ? lower : `0x${lower}`
}
