import { z } from "zod"
import { Fr } from "@aztec/aztec.js/fields"
import { TRANSFER_MEMO_MAX_BYTES } from "../services/transferMeta.js"

/**
 * Maximum accepted length of a connect-back `uuid` string, in characters.
 * A canonical UUID is 36 chars; we allow a generous bound so the handshake
 * can carry a longer opaque token if its format changes, while still keeping
 * the field bounded (no unbounded strings on the wire).
 */
export const CONNECT_BACK_UUID_MAX_LEN = 128

/**
 * Scanner-claimed tag on a connect-back. Matches front-core's tag charset (X
 * handle alphabet plus `-`, no leading/trailing hyphen, max 32). Optional on
 * the wire so a tag-less scanner and an older sender still decode.
 */
export const CONNECT_BACK_TAG_MAX_LEN = 32
export const CONNECT_BACK_TAG_REGEX = /^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?$/

/**
 * Connect-back content carried by the custom XMTP content type
 * `obsidion.xyz/connect-back:1.0`.
 *
 * Emitted by the *scanner* of a QR / link handshake immediately after they
 * resolve the sharer's encrypted blob and add the sharer as a contact. It
 * carries the redeemed `uuid` back to the sharer over XMTP so the sharer can
 * match it against their local issued-blob store, auto-add the scanner, and
 * delete the blob (single-use). An optional `tag` is the scanner's own handle;
 * the sharer forward-resolves it and accepts it only when the registry XMTP
 * binding matches the authenticated sender.
 *
 * Payload encoding: UTF-8 JSON.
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

  /**
   * Scanner's own tag, when they have one. Omitted for a tag-less scanner.
   * The sharer never trusts this field alone — they forward-resolve it.
   */
  tag: z.string().min(1).max(CONNECT_BACK_TAG_MAX_LEN).regex(CONNECT_BACK_TAG_REGEX).optional(),

  /**
   * Scanner's pot-signing pubkey (Grumpkin x || y, lowercase hex). Self-asserted like `tag`, and
   * what a pot roster commits to for this member, so a creator who holds it can mint a pot with
   * them without waiting for a join.
   */
  potSigningPubkey: z
    .string()
    .regex(/^0x[0-9a-f]{128}$/)
    .optional(),
})

export type ConnectBackContent = z.infer<typeof ConnectBackContentSchema>

/** A bill's `requestId`: a `0x`-hex BN254 field, so it fits `Transfer.meta`'s reference entry on a fulfilling send. */
function isFieldRequestId(id: string): boolean {
  if (!/^0x[0-9a-fA-F]{1,64}$/.test(id)) return false
  try {
    Fr.fromHexString(id)
    return true
  } catch {
    return false
  }
}

/** Max accepted length of a `requestId` that never rides `Transfer.meta`. A pot or group invite, the
 * created pot's own message, and the group-ledger kinds mint a deterministic dedupe key out of their
 * draft ids rather than a field, and no transfer ever fulfils one, so they are bounded strings. */
export const PAYMENT_REQUEST_ID_MAX_LEN = 128

const BoundedRequestIdSchema = z.string().min(1).max(PAYMENT_REQUEST_ID_MAX_LEN)

/** Max accepted length of a request `note`, mirroring the send-transfer memo cap. */
export const PAYMENT_REQUEST_NOTE_MAX_LEN = TRANSFER_MEMO_MAX_BYTES

/** Max accepted length of a request `link` — a paylink URL whose fragment alone can reach ~1600
 * chars (a 10-member split roster with signer pubkeys, under the 2048-byte codec cap), plus origin
 * and path. */
export const PAYMENT_REQUEST_LINK_MAX_LEN = 2800

/** 64 bytes, lowercase hex: a Grumpkin point (x || y) or a Schnorr signature (s || e). */
const HEX_64_BYTES = /^0x[0-9a-f]{128}$/
/** 32 bytes, lowercase hex: an Aztec address or a tx hash in `toString()` form. */
const AZTEC_ADDRESS_HEX = /^0x[0-9a-f]{64}$/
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

/** How an expense divides across the tags it is shared between. */
export const GROUP_SPLIT_KINDS = ["equal", "shares", "exact"] as const

/** Roster ceiling, mirroring the split contract's `MAX_SPLIT_MEMBERS`. An expense can be shared
 * between at most the whole roster. */
export const GROUP_BETWEEN_MAX = 10

/** BYTES, not characters — `z.string().max()` counts code points, so a cap of 64 there would let
 * ~256 bytes of astral emoji through. */
export const GROUP_EXPENSE_DESCRIPTION_MAX_BYTES = 64

/** Max accepted length of a `groupId` / `expenseId` on the wire (a UUID is 36). */
export const GROUP_ID_MAX_LEN = 64

/** Max accepted length of any tag on a group message, mirroring `joinerTag`. */
export const GROUP_TAG_MAX_LEN = 64

/** A settle-up plan clears every balance in at most one transfer fewer than the roster. */
export const GROUP_SETTLEMENT_EDGE_MAX = GROUP_BETWEEN_MAX - 1

/** Max accepted length of a settle-up round identifier. */
export const GROUP_ROUND_ID_MAX_LEN = 64

/** BYTES, not characters, like the expense description. */
export const GROUP_MESSAGE_TEXT_MAX_BYTES = 280

/** A reaction target: an expense, message, nudge or round id, or a pot proposal hash. */
export const GROUP_REACTION_TARGET_MAX_LEN = 128

/** The fixed reaction set. A symbol outside it does not decode. */
export const GROUP_REACTION_SYMBOLS = ["heart", "thumbs", "laugh", "fire"] as const

export const GROUP_REACTION_ACTIONS = ["add", "remove"] as const

/** A decimal integer in the token's base units. */
const DECIMAL = /^[0-9]+$/

const groupTagSchema = z.string().min(1).max(GROUP_TAG_MAX_LEN)
const groupIdSchema = z.string().min(1).max(GROUP_ID_MAX_LEN)

/** Strictly positive: a zero-cost expense moves no balance and only pollutes the ledger. */
const positiveAtomicSchema = z
  .string()
  .regex(DECIMAL)
  .refine((v) => BigInt(v) > 0n, { message: "amount must be greater than zero" })

/** One transfer of a settle-up plan. */
const settlementEdgeSchema = z.object({
  fromTag: groupTagSchema,
  toTag: groupTagSchema,
  amountAtomic: positiveAtomicSchema,
})

/** What the expense was for. User text, so it is capped in bytes and bound into the signature but
 * never interpreted. */
const expenseDescriptionSchema = z
  .string()
  .min(1)
  .refine((v) => new TextEncoder().encode(v).length <= GROUP_EXPENSE_DESCRIPTION_MAX_BYTES, {
    message: `description must be at most ${GROUP_EXPENSE_DESCRIPTION_MAX_BYTES} UTF-8 bytes`,
  })

/** A group chat message. Signed as written; the sender sanitizes before signing. */
const groupMessageTextSchema = z
  .string()
  .min(1)
  .refine((v) => new TextEncoder().encode(v).length <= GROUP_MESSAGE_TEXT_MAX_BYTES, {
    message: `text must be at most ${GROUP_MESSAGE_TEXT_MAX_BYTES} UTF-8 bytes`,
  })

/** Pot proposal actions. Their contract codes are explicit in `POT_ACTION_CODES`. */
export const POT_ACTIONS = ["pay", "close", "refund", "sweep", "cancel"] as const

const ETH_ADDRESS_HEX = /^0x[0-9a-f]{40}$/
const FIELD_HEX = /^0x[0-9a-f]{64}$/
const decimalSchema = z.string().regex(DECIMAL)
const MAX_POT_SLOTS = 10
const POT_PROPOSAL_LEGS = 2
/** BYTES, mirroring the proposal memo cap. */
const POT_MEMO_MAX_BYTES = 48

/** A `SkyEscrow`'s args, as its CREATE2 address commits to them. */
const skyEscrowArgsSchema = z.object({
  /** `SkyRoute`: 0 stake, 1 unstake. */
  route: z.union([z.literal(0), z.literal(1)]),
  recipientCommitment: z.string().regex(FIELD_HEX),
  recoveryCommitment: z.string().regex(FIELD_HEX),
  relayerTip: decimalSchema,
  nonce: z.string().regex(FIELD_HEX),
})

/** A member's signed destination for their own slot of a pot that saves: an unstake escrow whose run
 * deposits DAI for them. Pushers recompute the escrow and payload hash before using it. */
const payoutTicketSchema = z.object({
  l1Executor: z.string().regex(ETH_ADDRESS_HEX),
  factory: z.string().regex(ETH_ADDRESS_HEX),
  escrowArgs: skyEscrowArgsSchema,
  releaseTip: decimalSchema,
  userPayloadHash: z.string().regex(FIELD_HEX),
  minOut: decimalSchema,
  /** Unix seconds. */
  validUntil: z.number().int().positive(),
  /** Schnorr (s || e) over the ticket message, by the slot owner's pot key. */
  signature: z.string().regex(HEX_64_BYTES),
})

/** What a signer rebuilds an out leg's destination from. Not hashed: the rebuild must match the
 * hashed fields. The recipient commitment is never read from here. */
const potOutBuildSchema = z.object({
  kind: z.enum(["member", "outsider"]),
  factory: z.string().regex(ETH_ADDRESS_HEX),
  escrowArgs: skyEscrowArgsSchema.omit({ recipientCommitment: true }),
  releaseTip: decimalSchema,
  fpcCut: decimalSchema,
  member: z
    .object({ memberIndex: z.number().int().min(0).max(9), ticket: payoutTicketSchema })
    .optional(),
  outsider: z
    .object({ recipient: z.string().regex(AZTEC_ADDRESS_HEX), recipientTag: z.string().min(1) })
    .optional(),
})

/** One pot proposal, as every member hashes it. Shares and debits are roster length. */
const potProposalSchema = z.object({
  action: z.enum(POT_ACTIONS),
  salt: z.string().regex(FIELD_HEX),
  /** Unix seconds. */
  validUntil: z.number().int().positive(),
  memo: z
    .string()
    .refine((v) => new TextEncoder().encode(v).length <= POT_MEMO_MAX_BYTES)
    .optional(),
  supersedes: z.string().regex(FIELD_HEX).optional(),
  legs: z
    .array(z.object({ to: z.string().regex(AZTEC_ADDRESS_HEX), amountAtomic: decimalSchema }))
    .max(POT_PROPOSAL_LEGS),
  shares: z.array(decimalSchema).min(2).max(MAX_POT_SLOTS),
  debits: z.array(decimalSchema).min(2).max(MAX_POT_SLOTS),
  /** The one burn of a pot that saves. */
  out: z
    .object({
      l1Executor: z.string().regex(ETH_ADDRESS_HEX),
      userPayloadHash: z.string().regex(FIELD_HEX),
      amountAtomic: decimalSchema,
      meta: z.array(z.string().regex(FIELD_HEX)).min(1).max(16),
      build: potOutBuildSchema.optional(),
    })
    .optional(),
  /** CLOSE, REFUND and SWEEP: the slot sum the signers saw. Absent means 0. */
  slotsTotal: decimalSchema.optional(),
  /** CLOSE, REFUND and SWEEP: the approved actions run that the signers saw. Absent means 0. */
  approvedActions: z.number().int().min(0).max(0xffffffff).optional(),
  settles: z
    .object({ groupId: groupIdSchema, round: z.string().min(1).max(GROUP_ROUND_ID_MAX_LEN) })
    .optional(),
})

export type PotAction = (typeof POT_ACTIONS)[number]
export type PotProposalWire = z.infer<typeof potProposalSchema>
export type PotOutBuildWire = z.infer<typeof potOutBuildSchema>
export type PayoutTicketWire = z.infer<typeof payoutTicketSchema>
export type SkyEscrowArgsWire = z.infer<typeof skyEscrowArgsSchema>

/**
 * Cross-field gate on an expense's split. Fails closed: a weight list that does not line up with
 * `between`, or an `exact` split that does not account for every base unit, would silently
 * mis-charge a member. Runs only once the field-level schemas have passed, so every string here is
 * already a valid decimal.
 */
function splitInconsistency(v: {
  amountAtomic: string
  between: string[]
  splitKind: GroupSplitKindWire
  weights?: string[]
}): string | null {
  if (new Set(v.between).size !== v.between.length) return "between has duplicate tags"
  if (v.splitKind === "equal") return v.weights ? "equal splits carry no weights" : null
  if (!v.weights) return `${v.splitKind} splits need one weight per between entry`
  if (v.weights.length !== v.between.length) {
    return `weights (${v.weights.length}) must match between (${v.between.length})`
  }
  if (v.weights.some((w) => BigInt(w) <= 0n)) return "every weight must be greater than zero"
  if (v.splitKind === "exact") {
    const total = v.weights.reduce((sum, w) => sum + BigInt(w), 0n)
    if (total !== BigInt(v.amountAtomic)) return "exact weights must sum to amountAtomic"
  }
  return null
}

/**
 * Payment-request content carried by the custom XMTP content type
 * `obsidion.xyz/payment-request:1.0`.
 *
 * A payment request is the inverse of a paylink: the requester asks to be paid,
 * and the payer fulfills it with an ordinary L2 send. Nothing is escrowed. This
 * single content type covers the whole lifecycle via a `kind`-discriminated
 * union keyed on `requestId`:
 *
 *   - `request`           — the requester announces a bill (or, with `invite`, a shared-pot
 *                           invitation) to a contact.
 *   - `request-declined`  — the payer signals a decline back.
 *   - `request-accepted`  — the recipient accepts a no-payment request (a pot invite: joining
 *                           needs no tx, so there is nothing to fulfill). Carries the joiner's
 *                           pot-signing pubkey, which the creator commits into the pot at setup.
 *   - `pot-signature`     — a member's off-chain Schnorr signature over one proposal of a pot,
 *                           carrying the proposal, gossiped so any member can run it.
 *   - `pot-join`          — a member attests it holds the pot at this address and names its L1
 *                           account; a pot opens once every slot has attested.
 *   - `pot-payout-ticket` — a member's fresh payout ticket for a pot that saves.
 *   - `pot-paid`          — tells someone outside a pot how to claim what it paid them.
 *   - `pot-address`       — a member's L1 deposit address for a pot that saves, so any member can run it.
 *   - `group-expense`     — one real-world cost recorded against a group's shared ledger. No money
 *                           moves: it is a signed claim about what someone paid and who shares it.
 *   - `group-expense-void`— the recorder retracts one of their own entries. Corrections are voids
 *                           plus a fresh entry; entries are never edited in place.
 *   - `group-settlement`  — one signed settle-up plan: the whole netted edge list for a round, so
 *                           every device can recompute it and refuse a plan that disagrees.
 *   - `group-settled`     — announces one of that round's transfers as paid, with its tx hash.
 *   - `group-message`     — one signed chat line in a group.
 *   - `group-reaction`    — adds or removes one member's reaction on a feed entry.
 *   - `group-nudge`       — asks one member to settle up.
 *   - `group-pot`         — a pot started inside a group: its fragment, sent to the roster.
 *
 * Fulfillment has no signal: the fulfilling send carries `requestId` in the on-chain
 * `Transfer.meta`, and the requester joins it there. `requestId` is a `0x`-hex BN254 field (it
 * must fit one Field). Payloads carry no `Fr`/`Point` — only
 * strings/numbers — so the wire form is plain JSON (mirrors
 * `ConnectBackContentSchema`).
 */
const AztecPaymentRequestContentUnion = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("request"),
    /** Join key minted by the requester; echoed back on decline. A bill's is `Fr.random()` hex and
     * rides `Transfer.meta` on fulfillment (refined below); an invite's or a pot message's is the
     * draft-derived row id. */
    requestId: BoundedRequestIdSchema,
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
    kind: z.literal("request-declined"),
    /** The declined request's id: a bill's field, or an invite's row id. */
    requestId: BoundedRequestIdSchema,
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
    /** The joiner's own L2 account address. Only the joiner can state it authoritatively, so the
     * creator seats them here rather than from a contact entry, whose address may be stale or
     * divergent and would seat them under an address they do not control. Absent on older
     * clients: the creator then falls back to resolving the tag. */
    joinerL2Address: z.string().regex(AZTEC_ADDRESS_HEX).optional(),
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
    /** The whole proposal, so a receiver can recompute the hash and run it. Replaces the
     * `amountsAtomic` payout list: a signature in the old shape no longer decodes. */
    proposal: potProposalSchema,
    /** Set on proposals approved together in one click. */
    bundleId: z.string().min(1).max(PAYMENT_REQUEST_ID_MAX_LEN).optional(),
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
  z.object({
    kind: z.literal("pot-join"),
    requestId: z.string().min(1).max(PAYMENT_REQUEST_ID_MAX_LEN),
    potAddress: z.string().regex(AZTEC_ADDRESS_HEX),
    networkId: z.string().min(1),
    /** The joiner's roster slot. */
    memberIndex: z.number().int().min(0).max(9),
    /** The joiner's L2 address; must be the roster member at `memberIndex`. */
    member: z.string().regex(AZTEC_ADDRESS_HEX),
    /** The joiner's own Oxide L1 account, where its deposit addresses recover to. */
    l1Account: z.string().regex(ETH_ADDRESS_HEX),
    /** Gated against the DM peer's published binding, as on `pot-signature`. */
    senderTag: z.string().min(1),
    /** Schnorr (s || e) over the pot-join message. */
    signature: z.string().regex(HEX_64_BYTES),
    /** A pot that saves: the joiner's first payout ticket. The pot opens once every slot has one. */
    payoutTicket: payoutTicketSchema.optional(),
  }),
  z.object({
    kind: z.literal("pot-payout-ticket"),
    requestId: z.string().min(1).max(PAYMENT_REQUEST_ID_MAX_LEN),
    potAddress: z.string().regex(AZTEC_ADDRESS_HEX),
    networkId: z.string().min(1),
    memberIndex: z.number().int().min(0).max(9),
    /** Gated against the DM peer's published binding, as on `pot-signature`. */
    senderTag: z.string().min(1),
    ticket: payoutTicketSchema,
  }),
  z.object({
    kind: z.literal("pot-paid"),
    requestId: z.string().min(1).max(PAYMENT_REQUEST_ID_MAX_LEN),
    networkId: z.string().min(1),
    /** The DAI portal the escrow deposits into. */
    portal: z.string().regex(ETH_ADDRESS_HEX),
    escrow: z.string().regex(ETH_ADDRESS_HEX),
    nonce: z.string().regex(FIELD_HEX),
    /** The deposit's shared secret salt: the recipient claims with it. */
    salt: z.string().regex(FIELD_HEX),
    /** Opens the escrow's recovery commitment with the recipient's own L1 account. */
    recoverySalt: z.string().regex(FIELD_HEX),
    amountAtomic: decimalSchema,
    senderTag: z.string().min(1),
  }),
  z.object({
    kind: z.literal("pot-address"),
    requestId: z.string().min(1).max(PAYMENT_REQUEST_ID_MAX_LEN),
    potAddress: z.string().regex(AZTEC_ADDRESS_HEX),
    networkId: z.string().min(1),
    memberIndex: z.number().int().min(0).max(9),
    /** The Sky escrow factory the address predicts under. */
    factory: z.string().regex(ETH_ADDRESS_HEX),
    escrowArgs: skyEscrowArgsSchema,
    senderTag: z.string().min(1),
  }),
  z
    .object({
      kind: z.literal("group-expense"),
      /** Deterministic from `groupId` + `expenseId`, so a re-broadcast dedupes. */
      requestId: z.string().min(1).max(PAYMENT_REQUEST_ID_MAX_LEN),
      /** The group's local id. Bound into the signature, so an entry cannot be replayed into
       * another group. */
      groupId: groupIdSchema,
      /** Id of this entry, minted by the recorder. Voids address it. */
      expenseId: groupIdSchema,
      /** Who paid in the real world. Need not appear in `between`. */
      payerTag: groupTagSchema,
      description: expenseDescriptionSchema,
      /** The cost, in the group token's base units. */
      amountAtomic: positiveAtomicSchema,
      /** Roster tags sharing this cost. Non-empty, deduped, at most the roster. */
      between: z.array(groupTagSchema).min(1).max(GROUP_BETWEEN_MAX),
      splitKind: z.enum(GROUP_SPLIT_KINDS),
      /** `shares`: one weight per `between` entry. `exact`: one base-unit amount per entry,
       * summing to `amountAtomic`. Absent for `equal`. */
      weights: z.array(z.string().regex(DECIMAL)).min(1).max(GROUP_BETWEEN_MAX).optional(),
      /** Epoch ms the recorder stamped. Display and ordering only. */
      recordedAt: z.number().int().nonnegative(),
      /** Whose key signed. Receivers verify against the roster pubkey for this tag. */
      recordedBy: groupTagSchema,
      /** The claimed sender. Receivers check its published XMTP binding is the DM peer before
       * anything else, exactly as `pot-signature` does. */
      senderTag: groupTagSchema,
      /** Schnorr (s || e) over the canonical expense hash. */
      signature: z.string().regex(HEX_64_BYTES),
    })
    .superRefine((v, ctx) => {
      const problem = splitInconsistency(v)
      if (problem) ctx.addIssue({ code: "custom", message: problem })
    }),
  z.object({
    kind: z.literal("group-expense-void"),
    requestId: z.string().min(1).max(PAYMENT_REQUEST_ID_MAX_LEN),
    groupId: groupIdSchema,
    /** The entry being retracted. */
    expenseId: groupIdSchema,
    /** Only the original recorder's void counts; receivers check this against the entry. */
    recordedBy: groupTagSchema,
    /** Epoch ms the retraction was stamped. Ordering and display only — outside the signature, so
     * a receiver that drops it still verifies. */
    voidedAt: z.number().int().nonnegative().optional(),
    /** The claimed sender, gated against the DM peer's published binding. */
    senderTag: groupTagSchema,
    /** Schnorr (s || e) over the canonical void hash. */
    signature: z.string().regex(HEX_64_BYTES),
  }),
  z.object({
    kind: z.literal("group-settlement"),
    requestId: z.string().min(1).max(PAYMENT_REQUEST_ID_MAX_LEN),
    groupId: groupIdSchema,
    /** Identifies the ledger state being settled, so a stale plan is never mistaken for the live
     * one. */
    round: z.string().min(1).max(GROUP_ROUND_ID_MAX_LEN),
    /** The whole netted plan in one message. Order is part of the signature: every device
     * recomputes the plan and refuses a round whose edges disagree. */
    edges: z.array(settlementEdgeSchema).min(1).max(GROUP_SETTLEMENT_EDGE_MAX),
    /** Who proposed the round; receivers verify against their roster pubkey. */
    proposedBy: groupTagSchema,
    proposedAt: z.number().int().nonnegative(),
    /** The claimed sender, gated against the DM peer's published binding. */
    senderTag: groupTagSchema,
    /** Schnorr (s || e) over the canonical round hash. */
    signature: z.string().regex(HEX_64_BYTES),
  }),
  z.object({
    kind: z.literal("group-settled"),
    requestId: z.string().min(1).max(PAYMENT_REQUEST_ID_MAX_LEN),
    groupId: groupIdSchema,
    /** Payer of the settling transfer. */
    fromTag: groupTagSchema,
    /** Payee of the settling transfer. */
    toTag: groupTagSchema,
    amountAtomic: positiveAtomicSchema,
    /** The L2 transfer that cleared the debt. The receiver resolves it on chain. */
    txHash: z.string().regex(AZTEC_ADDRESS_HEX),
    /** The round this edge belongs to. Absent on a one-off transfer settled outside a plan. */
    round: z.string().min(1).max(GROUP_ROUND_ID_MAX_LEN).optional(),
    /** Epoch ms the payer stamped. Outside the signature, like `voidedAt`. */
    settledAt: z.number().int().nonnegative().optional(),
    /** Which chain `txHash` lives on. Absent means the group's own network. */
    networkId: z.string().min(1).optional(),
    /** The claimed sender, gated against the DM peer's published binding. */
    senderTag: groupTagSchema,
    /** Schnorr (s || e) over the canonical settlement hash. */
    signature: z.string().regex(HEX_64_BYTES),
  }),
  z.object({
    kind: z.literal("group-message"),
    requestId: z.string().min(1).max(PAYMENT_REQUEST_ID_MAX_LEN),
    groupId: groupIdSchema,
    /** Minted by the author; reactions address it. */
    messageId: groupIdSchema,
    text: groupMessageTextSchema,
    /** Whose key signed. */
    sentBy: groupTagSchema,
    /** Epoch ms the author stamped. Signed, so the feed order cannot be rewritten in flight. */
    sentAt: z.number().int().nonnegative(),
    /** The claimed sender, gated against the DM peer's published binding. */
    senderTag: groupTagSchema,
    /** Schnorr (s || e) over the canonical message hash. */
    signature: z.string().regex(HEX_64_BYTES),
  }),
  z.object({
    kind: z.literal("group-reaction"),
    requestId: z.string().min(1).max(PAYMENT_REQUEST_ID_MAX_LEN),
    groupId: groupIdSchema,
    targetId: z.string().min(1).max(GROUP_REACTION_TARGET_MAX_LEN),
    symbol: z.enum(GROUP_REACTION_SYMBOLS),
    action: z.enum(GROUP_REACTION_ACTIONS),
    /** Whose key signed. */
    reactedBy: groupTagSchema,
    /** Signed: the newest add or remove per (target, symbol, member) wins. */
    reactedAt: z.number().int().nonnegative(),
    senderTag: groupTagSchema,
    /** Schnorr (s || e) over the canonical reaction hash. */
    signature: z.string().regex(HEX_64_BYTES),
  }),
  z.object({
    kind: z.literal("group-nudge"),
    requestId: z.string().min(1).max(PAYMENT_REQUEST_ID_MAX_LEN),
    groupId: groupIdSchema,
    nudgeId: groupIdSchema,
    /** Who is nudging, and whose key signed. */
    fromTag: groupTagSchema,
    /** Who is being asked to settle. */
    toTag: groupTagSchema,
    /** What they owe, when the nudger names it. */
    amountAtomic: positiveAtomicSchema.optional(),
    nudgedAt: z.number().int().nonnegative(),
    senderTag: groupTagSchema,
    /** Schnorr (s || e) over the canonical nudge hash. */
    signature: z.string().regex(HEX_64_BYTES),
  }),
  z.object({
    kind: z.literal("group-pot"),
    requestId: z.string().min(1).max(PAYMENT_REQUEST_ID_MAX_LEN),
    groupId: groupIdSchema,
    /** The pot's link fragment. It is the pot's key, so it goes only to the roster. */
    potFragment: z.string().min(1).max(PAYMENT_REQUEST_LINK_MAX_LEN),
    name: potNameSchema.optional(),
    /** Who started the pot, and whose key signed. */
    by: groupTagSchema,
    startedAt: z.number().int().nonnegative(),
    senderTag: groupTagSchema,
    /** Schnorr (s || e) over the canonical group-pot hash. */
    signature: z.string().regex(HEX_64_BYTES),
  }),
])

/** A plain bill (no `invite`, no `link`) is the one kind a transfer fulfils, so only its id must be a field. */
export const AztecPaymentRequestContentSchema = AztecPaymentRequestContentUnion.refine(
  (v) =>
    v.kind !== "request" ||
    v.invite !== undefined ||
    v.link !== undefined ||
    isFieldRequestId(v.requestId),
  { message: "a bill's requestId must fit a BN254 field", path: ["requestId"] },
)

export type PotPayoutModeWire = (typeof POT_PAYOUT_MODES)[number]
export type PotKindWire = (typeof POT_KINDS)[number]
export type GroupSplitKindWire = (typeof GROUP_SPLIT_KINDS)[number]
export type AztecGroupExpenseContent = Extract<
  AztecPaymentRequestContent,
  { kind: "group-expense" }
>
export type AztecGroupExpenseVoidContent = Extract<
  AztecPaymentRequestContent,
  { kind: "group-expense-void" }
>
export type AztecGroupSettlementContent = Extract<
  AztecPaymentRequestContent,
  { kind: "group-settlement" }
>
export type AztecGroupSettledContent = Extract<
  AztecPaymentRequestContent,
  { kind: "group-settled" }
>
export type GroupReactionSymbolWire = (typeof GROUP_REACTION_SYMBOLS)[number]
export type GroupReactionActionWire = (typeof GROUP_REACTION_ACTIONS)[number]
export type AztecGroupMessageContent = Extract<
  AztecPaymentRequestContent,
  { kind: "group-message" }
>
export type AztecGroupReactionContent = Extract<
  AztecPaymentRequestContent,
  { kind: "group-reaction" }
>
export type AztecGroupNudgeContent = Extract<AztecPaymentRequestContent, { kind: "group-nudge" }>
export type AztecGroupPotContent = Extract<AztecPaymentRequestContent, { kind: "group-pot" }>
export type AztecPotSignatureContent = Extract<
  AztecPaymentRequestContent,
  { kind: "pot-signature" }
>
export type AztecPotJoinContent = Extract<AztecPaymentRequestContent, { kind: "pot-join" }>
export type AztecPotPayoutTicketContent = Extract<
  AztecPaymentRequestContent,
  { kind: "pot-payout-ticket" }
>
export type AztecPotPaidContent = Extract<AztecPaymentRequestContent, { kind: "pot-paid" }>
export type AztecPotAddressContent = Extract<AztecPaymentRequestContent, { kind: "pot-address" }>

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
