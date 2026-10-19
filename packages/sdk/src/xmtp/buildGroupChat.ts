/**
 * Builders for a group's chat kinds. Pure, like the ledger builders: the schema validates, the
 * caller signs first and hands the result to the codec.
 */
import {
  AztecPaymentRequestContentSchema,
  type AztecPaymentRequestContent,
  type GroupReactionActionWire,
  type GroupReactionSymbolWire,
} from "./types.js"

export interface BuildGroupMessageArgs {
  groupId: string
  messageId: string
  /** Sanitized before signing (<= 280 UTF-8 bytes). */
  text: string
  sentBy: string
  sentAt: number
  /** Defaults to `sentBy`. */
  senderTag?: string
  /** `signGroupMessage` output. */
  signature: string
}

export function buildGroupMessage(args: BuildGroupMessageArgs): AztecPaymentRequestContent {
  return AztecPaymentRequestContentSchema.parse({
    kind: "group-message",
    requestId: groupMessageRequestId(args.groupId, args.messageId),
    groupId: args.groupId,
    messageId: args.messageId,
    text: args.text,
    sentBy: args.sentBy,
    sentAt: args.sentAt,
    senderTag: args.senderTag ?? args.sentBy,
    signature: args.signature.toLowerCase(),
  })
}

export interface BuildGroupReactionArgs {
  groupId: string
  targetId: string
  symbol: GroupReactionSymbolWire
  action: GroupReactionActionWire
  reactedBy: string
  reactedAt: number
  /** Defaults to `reactedBy`. */
  senderTag?: string
  /** `signGroupReaction` output. */
  signature: string
}

export function buildGroupReaction(args: BuildGroupReactionArgs): AztecPaymentRequestContent {
  return AztecPaymentRequestContentSchema.parse({
    kind: "group-reaction",
    requestId: groupReactionRequestId(args.groupId, args.targetId, args.symbol, args.reactedAt),
    groupId: args.groupId,
    targetId: args.targetId,
    symbol: args.symbol,
    action: args.action,
    reactedBy: args.reactedBy,
    reactedAt: args.reactedAt,
    senderTag: args.senderTag ?? args.reactedBy,
    signature: args.signature.toLowerCase(),
  })
}

export interface BuildGroupNudgeArgs {
  groupId: string
  nudgeId: string
  fromTag: string
  toTag: string
  /** Omit when the nudge names no amount. Must be positive when set. */
  amountAtomic?: string | bigint
  nudgedAt: number
  /** Defaults to `fromTag`. */
  senderTag?: string
  /** `signGroupNudge` output. */
  signature: string
}

export function buildGroupNudge(args: BuildGroupNudgeArgs): AztecPaymentRequestContent {
  const draft: Record<string, unknown> = {
    kind: "group-nudge",
    requestId: groupNudgeRequestId(args.groupId, args.nudgeId),
    groupId: args.groupId,
    nudgeId: args.nudgeId,
    fromTag: args.fromTag,
    toTag: args.toTag,
    nudgedAt: args.nudgedAt,
    senderTag: args.senderTag ?? args.fromTag,
    signature: args.signature.toLowerCase(),
  }
  if (args.amountAtomic !== undefined) draft.amountAtomic = BigInt(args.amountAtomic).toString()
  return AztecPaymentRequestContentSchema.parse(draft)
}

export interface BuildGroupPotArgs {
  groupId: string
  potFragment: string
  name?: string
  by: string
  startedAt: number
  /** Defaults to `by`. */
  senderTag?: string
  /** `signGroupPot` output. */
  signature: string
}

export function buildGroupPot(args: BuildGroupPotArgs): AztecPaymentRequestContent {
  return AztecPaymentRequestContentSchema.parse({
    kind: "group-pot",
    requestId: groupPotRequestId(args.groupId, args.startedAt),
    groupId: args.groupId,
    potFragment: args.potFragment,
    ...(args.name ? { name: args.name } : {}),
    by: args.by,
    startedAt: args.startedAt,
    senderTag: args.senderTag ?? args.by,
    signature: args.signature.toLowerCase(),
  })
}

export function groupPotRequestId(groupId: string, startedAt: number): string {
  return `grp-pot-${groupId.slice(0, 48)}-${startedAt}`
}

export function groupMessageRequestId(groupId: string, messageId: string): string {
  return `grp-msg-${groupId.slice(0, 48)}-${messageId.slice(0, 48)}`
}

/** Not unique across members; nothing keys on it. The store dedupes on the signed fields. */
export function groupReactionRequestId(
  groupId: string,
  targetId: string,
  symbol: string,
  reactedAt: number,
): string {
  return `grp-rx-${groupId.slice(0, 24)}-${targetId.slice(0, 40)}-${symbol}-${reactedAt}`
}

export function groupNudgeRequestId(groupId: string, nudgeId: string): string {
  return `grp-nudge-${groupId.slice(0, 48)}-${nudgeId.slice(0, 48)}`
}
