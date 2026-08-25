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

  /** Optional token symbol/ticker for UI convenience. */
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

/** Max accepted length of a `requestId` join key on the wire. */
export const PAYMENT_REQUEST_ID_MAX_LEN = 128

/** Max accepted length of a request `note`, mirroring the send-transfer memo cap. */
export const PAYMENT_REQUEST_NOTE_MAX_LEN = 500

/** Max accepted length of a request `link` — a paylink URL whose fragment alone can reach ~1600
 * chars (a 10-member split roster with signer pubkeys, under the 2048-byte codec cap), plus origin
 * and path. */
export const PAYMENT_REQUEST_LINK_MAX_LEN = 2800

/** 64 bytes, lowercase hex: a Grumpkin point (x || y) or a Schnorr signature (s || e). */
const HEX_64_BYTES = /^0x[0-9a-f]{128}$/
/** A split link's payout policy, mirrored from `SplitPayoutMode`. */
export const POT_PAYOUT_MODES = ["multisig", "creator-only"] as const
/** Which shared-escrow flavor an invite, join, or signature belongs to. Absent means `"pot"`, so
 * every message minted before groups shipped keeps decoding. */
export const POT_KINDS = ["pot", "group"] as const

/** BYTES, not characters — `z.string().max()` counts code points, which a name of astral emoji
 * would blow past four times over. Mirrors the link fragment's own cap. */
export const POT_NAME_MAX_BYTES = 48

/** A pot or group's display name. Never on chain and never authenticated: it is a label the sender
 * chose, so receivers show it and bind nothing to it. */
const potNameSchema = z
  .string()
  .min(1)
  .refine((v) => new TextEncoder().encode(v).length <= POT_NAME_MAX_BYTES, {
    message: `potName must be at most ${POT_NAME_MAX_BYTES} UTF-8 bytes`,
  })

/**
 * Payment-request content carried by the custom XMTP content type
 * `obsidion.xyz/payment-request:1.0`.
 *
 * A payment request is the inverse of a paylink: the requester asks to be paid,
 * and the payer fulfills it with an ordinary L2 send. Nothing is escrowed. This
 * single content type covers the whole lifecycle via a `kind`-discriminated
 * union, all keyed on the `requestId` join key threaded creator → payer → back:
 *
 *   - `request`           — the requester announces a bill (or, with `invite`, a shared-pot
 *                           invitation) to a contact.
 *   - `request-fulfilled` — the payer signals the fulfilling L2 tx back.
 *   - `request-declined`  — the payer signals a decline back.
 *   - `request-accepted`  — the recipient accepts a no-payment request (a pot invite: joining
 *                           needs no tx, so there is nothing to fulfill). Carries the joiner's
 *                           pot-signing pubkey, which the creator commits into the pot at setup.
 *   - `pot-signature`     — a member's off-chain Schnorr signature over one payout proposal of a
 *                           deployed pot, gossiped to the other members so any of them can execute.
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
    /** Optional token symbol/ticker for UI convenience. */
    tokenSymbol: z.string().max(16).optional(),
    /** Decimals for the token (UI formatting only). */
    decimals: z.number().int().min(0).max(36),
    /** Aztec network the request targets — keeps cross-network requests unambiguous. */
    networkId: z.string().min(1),
    /** Optional short note from the requester, capped to keep payloads small. */
    note: z.string().max(PAYMENT_REQUEST_NOTE_MAX_LEN).optional(),
    /** Optional paylink URL this request points at (e.g. a shared-pot link). */
    link: z.string().max(PAYMENT_REQUEST_LINK_MAX_LEN).optional(),
    /** Marks the request as an invitation rather than a bill. `"split-pot"`: join a shared pot
     * before it deploys — the recipient answers with `request-accepted` or `request-declined`. */
    invite: z.literal("split-pot").optional(),
    /** Pot invites: who will authorize the payout. Absent on bills. */
    potMode: z.enum(POT_PAYOUT_MODES).optional(),
    /** Pot invites: pot or group. Absent means pot. */
    potKind: z.enum(POT_KINDS).optional(),
    /** Pot invites: the pot's display name. The invite is the ONLY carrier while the pot is still a
     * draft — no escrow, and so no link fragment, exists yet. Display-only. */
    potName: potNameSchema.optional(),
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
  z.object({
    kind: z.literal("request-accepted"),
    requestId: z.string().min(1).max(PAYMENT_REQUEST_ID_MAX_LEN),
    networkId: z.string().min(1),
    /** The joiner's pot-signing pubkey (Grumpkin x || y). Required to take a roster slot. */
    signingPubkey: z.string().regex(HEX_64_BYTES).optional(),
    /** Invite-link joins only: the joiner's tag, since the creator holds no row for them yet.
     * Receivers gate on its published binding like every other flip. */
    joinerTag: z.string().min(1).max(64).optional(),
    /** Which flavor the joiner is accepting. Absent means pot. */
    potKind: z.enum(POT_KINDS).optional(),
  }),
  z.object({
    kind: z.literal("pot-signature"),
    requestId: z.string().min(1).max(PAYMENT_REQUEST_ID_MAX_LEN),
    /** The pot escrow address the signature is bound to. */
    potAddress: z.string().regex(/^0x[0-9a-f]{64}$/),
    networkId: z.string().min(1),
    /** Poseidon2 commitment to the proposal; receivers recompute it. */
    proposalHash: z.string().regex(/^0x[0-9a-f]{64}$/),
    /** Payout amounts in ROSTER order, base units — one entry per roster slot, zero where a member
     * is paid nothing. A group's sparse legs expand to this on the way out and rebuild from it on
     * the way in, so a zero-amount recipient is not representable. */
    amountsAtomic: z
      .array(z.string().regex(/^[0-9]+$/))
      .min(2)
      .max(10),
    /** Group proposals only: the client salt inside the proposal hash — without it a receiver
     * cannot recompute the hash. */
    salt: z
      .string()
      .regex(/^0x[0-9a-f]{64}$/)
      .optional(),
    /** Group proposals only: true when executing the proposal also closes the group. Signed over,
     * so a receiver that omits it recomputes a different hash and rejects the signature. */
    closesGroup: z.boolean().optional(),
    /** Which flavor the signature authorizes. Absent means pot. */
    potKind: z.enum(POT_KINDS).optional(),
    /** The pot's display name, so a signature bubble can name it. Display-only. */
    potName: potNameSchema.optional(),
    /** Signer's roster slot. */
    memberIndex: z.number().int().min(0).max(9),
    /** Signer's tag — receivers check its published XMTP binding is the DM peer and its L2
     * address is the roster member at `memberIndex`. */
    senderTag: z.string().min(1),
    /** Schnorr (s || e) over the pot-approval message. */
    signature: z.string().regex(HEX_64_BYTES),
  }),
])

export type PotPayoutModeWire = (typeof POT_PAYOUT_MODES)[number]
export type PotKindWire = (typeof POT_KINDS)[number]
export type AztecPotSignatureContent = Extract<
  AztecPaymentRequestContent,
  { kind: "pot-signature" }
>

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
