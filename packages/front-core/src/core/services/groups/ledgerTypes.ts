/**
 * A group is a shared ledger of real-world costs, not a pooled escrow. A member pays for something
 * in the world and records it; the split says who the cost is shared between; every device derives
 * the same running net per member. Money moves once, at settle-up, over the ordinary transfer rail.
 *
 * Every amount is atomic (base units of the group's token) and every one of them is a bigint. Rows
 * are append-only: a correction is a void plus a new entry, never an edit.
 */

/** How a cost is divided across the members it is shared between. */
export type GroupSplitKind = "equal" | "shares" | "exact"

/**
 * One real-world cost, as recorded and signed by the member who entered it.
 *
 * Strings are held exactly as the recorder signed them — the signature covers the bytes, not a
 * normalized rendering of them, so nothing may rewrite a tag or a description in flight. The
 * arithmetic normalizes tags on the way in instead.
 */
export interface GroupExpense {
  /** Minted by the recorder; the join key for voids. `expenseId` on the wire. */
  id: string
  groupId: string
  /** Who actually paid in the real world. Need not appear in `between`. */
  payerTag: string
  /** Free text. Sanitize before signing, never after. */
  description: string
  amount: bigint
  /** Roster tags this cost is split across. Non-empty, no duplicates, a subset of the roster. */
  between: string[]
  splitKind: GroupSplitKind
  /** `shares`: one integer weight per `between` entry. `exact`: one amount each, summing to
   * `amount`. Absent for `equal`. */
  weights?: bigint[]
  recordedAt: number
  /** The member who entered it — the signer, and the only one whose void counts. */
  recordedBy: string
  /** Schnorr (s || e) over `canonicalExpenseHash`. */
  signature: string
}

/** The recorder retracting one of their own entries. Anyone else's void is inert. */
export interface GroupExpenseVoid {
  groupId: string
  expenseId: string
  /** The original recorder's tag — the only void that counts. */
  recordedBy: string
  /** Schnorr (s || e) over `canonicalVoidHash`. */
  signature: string
  /** When this device saw it. Local only, outside the signature. */
  voidedAt?: number
}

/** One transfer the settle-up plan calls for. */
export interface Settlement {
  fromTag: string
  toTag: string
  amount: bigint
}

/**
 * A whole settle-up round: the edge list one member proposed, signed. Every device recomputes the
 * plan from its own ledger and refuses a round whose edges do not match, so a member cannot propose
 * a settlement in their own favour.
 */
export interface GroupSettlementRound {
  groupId: string
  /** Derived from the ledger state being settled — see `settlementRoundId`. */
  round: string
  edges: Settlement[]
  proposedBy: string
  proposedAt: number
  /** Schnorr (s || e) over `canonicalSettlementRoundHash`. */
  signature: string
}

/**
 * One settle-up transfer that actually happened. The signature covers the group, the two tags, the
 * amount and the tx hash — not the round, which each device resolves locally against the rounds it
 * holds, and not the timestamp.
 */
export interface GroupSettledEdge {
  groupId: string
  fromTag: string
  toTag: string
  amount: bigint
  /** The L2 transfer that cleared the debt. */
  txHash: string
  /** Schnorr (s || e) over `canonicalSettledEdgeHash`. Absent leaves the sender-binding gate as the
   * only evidence, which holds only when the payer is the sender. */
  signature?: string
  /** The round this edge belongs to, resolved locally at ingestion. */
  round?: string
  /** When this device saw it. Local only, outside the signature. */
  settledAt?: number
}

/** One chat line in a group. Signed by its author, never edited. */
export interface GroupMessage {
  groupId: string
  /** Minted by the author; reactions address it. `messageId` on the wire. */
  id: string
  /** Sanitize before signing, never after. */
  text: string
  sentBy: string
  sentAt: number
  /** Schnorr (s || e) over `canonicalMessageHash`. */
  signature: string
}

export type GroupReactionSymbol = "heart" | "thumbs" | "laugh" | "fire"

/** The fixed reaction set, in display order. */
export const GROUP_REACTION_SYMBOL_ORDER: readonly GroupReactionSymbol[] = [
  "heart",
  "thumbs",
  "laugh",
  "fire",
]

/** One member adding or removing one symbol on one target. The newest per (target, symbol, member)
 * is the state. */
export interface GroupReaction {
  groupId: string
  /** An expense, message or nudge id, a round id, or a pot proposal hash. */
  targetId: string
  symbol: GroupReactionSymbol
  action: "add" | "remove"
  reactedBy: string
  reactedAt: number
  /** Schnorr (s || e) over `canonicalReactionHash`. */
  signature: string
}

/** One member's reaction slot: the newest event in it is the state. */
export function reactionSlot(r: Pick<GroupReaction, "targetId" | "symbol" | "reactedBy">): string {
  return `${r.targetId}\u0000${r.symbol}\u0000${normalizeGroupTag(r.reactedBy)}`
}

/** Later wins; on a tie a remove wins, so every device lands on the same state. */
export function reactionSupersedes(next: GroupReaction, current: GroupReaction): boolean {
  if (next.reactedAt !== current.reactedAt) return next.reactedAt > current.reactedAt
  return next.action === "remove" && current.action === "add"
}

/** One member asking another to settle up. */
export interface GroupNudge {
  groupId: string
  /** `nudgeId` on the wire. */
  id: string
  fromTag: string
  toTag: string
  /** What `toTag` owes, when the nudger named it. */
  amount?: bigint
  nudgedAt: number
  /** Schnorr (s || e) over `canonicalNudgeHash`. */
  signature: string
}

/** A pot started inside a group, as announced to the roster. */
export interface GroupPot {
  groupId: string
  /** The pot's link fragment, which is also its key. */
  potFragment: string
  name?: string
  /** Who started it, and whose key signed. */
  by: string
  startedAt: number
  /** Schnorr (s || e) over `canonicalGroupPotHash`. */
  signature: string
}

/** Paid minus owed for one roster member. `net = paid - owed + settled`. */
export interface MemberNet {
  tag: string
  /** Real-world costs this member fronted. */
  paid: bigint
  /** The sum of this member's shares of every live expense. */
  owed: bigint
  /** Settlement transfers sent minus received. Zero until a round is paid. */
  settled: bigint
  /** Positive: the group owes them. Negative: they owe the group. */
  net: bigint
}

/** Amounts stay well inside the field so a canonical hash is always representable. */
export const MAX_LEDGER_AMOUNT = 1n << 128n

/** Cap on an expense description as measured on the wire. */
export const EXPENSE_DESCRIPTION_MAX_BYTES = 64

/** Cap on a chat message as measured on the wire. */
export const GROUP_MESSAGE_MAX_BYTES = 280

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g

/**
 * Normalizes peer-supplied text for display and hashing. Over-long text is truncated on a codepoint
 * boundary rather than rejected, so a fat-fingered entry is never lost whole. Never throws.
 */
function sanitizeGroupText(value: unknown, maxBytes: number): string {
  if (typeof value !== "string") return ""
  const text = value.replace(CONTROL_CHARS, " ").trim().replace(/\s+/g, " ")
  const encoder = new TextEncoder()
  if (encoder.encode(text).length <= maxBytes) return text
  let kept = ""
  let bytes = 0
  for (const char of text) {
    const width = encoder.encode(char).length
    if (bytes + width > maxBytes) break
    kept += char
    bytes += width
  }
  return kept.trimEnd()
}

export function sanitizeExpenseDescription(value: unknown): string {
  return sanitizeGroupText(value, EXPENSE_DESCRIPTION_MAX_BYTES)
}

export function sanitizeGroupMessage(value: unknown): string {
  return sanitizeGroupText(value, GROUP_MESSAGE_MAX_BYTES)
}

/**
 * The single spelling of a tag every device agrees on. Comparison, sorting, hashing and storage all
 * run on this form, so `Alice`, `@alice` and ` alice ` are one member, not three.
 */
export function normalizeGroupTag(tag: unknown): string {
  if (typeof tag !== "string") return ""
  return tag.trim().replace(/^@+/, "").trim().toLowerCase()
}

/** Ascending by codepoint — the tiebreak every deterministic ordering in the ledger falls back to. */
export function compareTags(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}
