import { Fragment, useState } from "react"
import {
  expenseShares,
  GROUP_REACTION_SYMBOL_ORDER,
  type GroupFeedItem,
  type GroupReactionSymbol,
  type ReactionSummary,
} from "@obsidion/front-core"
import { GradientInitialAvatar, Icon, type IconName } from "@obsidion/web-ds"
import { inSentence, money } from "./balanceRows"
import type { GroupChatRow } from "./groupChatRows"
import type { GroupPotProposalRow } from "./groupPot"
import { potTitle, ProgressBar } from "./groupPot"
import type { GroupPotEvent } from "./groupPotEvents"
import { normalizeTag } from "./groupStore"

export const REACTION_FACE: Record<GroupReactionSymbol, string> = {
  heart: "❤️",
  thumbs: "👍",
  laugh: "😂",
  fire: "🔥",
}

/** Reactions drawn as line icons where the icon set has one. */
const REACTION_ICON: Partial<Record<GroupReactionSymbol, IconName>> = {
  heart: "heart-line",
  thumbs: "thumb-up-line",
}

function ReactionFace({ symbol }: { symbol: GroupReactionSymbol }) {
  const icon = REACTION_ICON[symbol]
  return icon ? <Icon name={icon} size={14} strokeWidth={1.8} /> : <>{REACTION_FACE[symbol]}</>
}

export interface FeedContext {
  myTag: string
  decimals: number
  label: (tag: string) => string
  /** Signatures of this wallet's entries some member has not received yet. */
  undelivered?: ReadonlySet<string>
}

type ExpenseItem = Extract<GroupFeedItem, { kind: "expense" }>
type ReactFn = (symbol: GroupReactionSymbol, action: "add" | "remove") => void

/** Tags and dollar figures in a sentence, set bold. */
export function Emph({ text }: { text: string }) {
  return (
    <>
      {text
        .split(/(@[\w.-]+|<?\$[\d,]+(?:\.\d+)?)/)
        .map((part, i) => (i % 2 ? <b key={i}>{part}</b> : <Fragment key={i}>{part}</Fragment>))}
    </>
  )
}

export function Avatar({ tag, size = 28 }: { tag: string; size?: number }) {
  return <GradientInitialAvatar name={tag} size={size} style={{ flex: "none" }} />
}

/** Who an item is about: its author, or who paid. */
export function feedActor(item: GroupFeedItem): string {
  switch (item.kind) {
    case "message":
      return normalizeTag(item.message.sentBy)
    case "expense":
      return normalizeTag(item.expense.payerTag)
    case "void":
      return normalizeTag(item.entry.recordedBy)
    case "round":
      return normalizeTag(item.round.proposedBy)
    case "settled":
      return normalizeTag(item.edge.fromTag)
    case "nudge":
      return normalizeTag(item.nudge.fromTag)
  }
}

/** One feed item said in words, for the rows that are not chat bubbles. */
export function feedLine(item: GroupFeedItem, { myTag, decimals, label }: FeedContext): string {
  const who = (tag: string) => (normalizeTag(tag) === myTag ? "You" : label(normalizeTag(tag)))
  const whom = (tag: string) => (normalizeTag(tag) === myTag ? "you" : label(normalizeTag(tag)))
  switch (item.kind) {
    case "message":
      return `${who(item.message.sentBy)}: ${item.message.text}`
    case "expense":
      return `${who(item.expense.payerTag)} paid ${money(
        item.expense.amount,
        decimals,
      )} for ${inSentence(item.expense.description)}`
    case "void":
      return `${who(item.entry.recordedBy)} removed ${item.expense.description}`
    case "round":
      return `${who(item.round.proposedBy)} started a settle up`
    case "settled":
      return `${who(item.edge.fromTag)} paid ${whom(item.edge.toTag)} ${money(
        item.edge.amount,
        decimals,
      )}`
    case "nudge":
      return `${who(item.nudge.fromTag)} nudged ${whom(item.nudge.toTag)}${
        item.nudge.amount ? ` about ${money(item.nudge.amount, decimals)}` : ""
      }`
  }
}

/** The signature an item's own entry carries. */
function itemSignature(item: GroupFeedItem): string | undefined {
  switch (item.kind) {
    case "message":
      return item.message.signature
    case "expense":
      return item.expense.signature
    case "void":
      return item.entry.signature
    case "round":
      return item.round.signature
    case "settled":
      return item.edge.signature
    case "nudge":
      return item.nudge.signature
  }
}

function undelivered(item: GroupFeedItem, ctx: FeedContext): boolean {
  const signature = itemSignature(item)
  return !!signature && !!ctx.undelivered?.has(signature)
}

function NotDelivered({ align }: { align?: "right" | "center" }) {
  return (
    <span className="ww-pot-hint" style={{ display: "block", fontSize: 12, textAlign: align }}>
      Not delivered yet
    </span>
  )
}

/** A pot event said in words. */
export function potEventLine(event: GroupPotEvent, ctx: FeedContext): string {
  const { myTag, decimals, label } = ctx
  const who = (tag?: string) =>
    !tag ? "Someone" : normalizeTag(tag) === myTag ? "You" : label(normalizeTag(tag))
  switch (event.kind) {
    case "started":
      return `${who(event.by)} started ${potTitle(event.name)}${
        event.goal ? ` · goal ${money(event.goal, decimals)}` : ""
      }`
    case "add":
      return `${who(event.tag)} added ${potEventKey(event, ctx)} to ${event.name}`
    case "approved":
      return `${event.label} from ${potTitle(event.name)} · approved`
    case "ended":
      return `${potTitle(event.name)} ${
        event.ended === "closed" ? "paid out" : "refunded everyone"
      }`
  }
}

/** The part of a pot event's line set bold. */
function potEventKey(event: GroupPotEvent, { decimals }: FeedContext): string {
  switch (event.kind) {
    case "add":
      return money(event.amount, decimals)
    case "approved":
      return event.label
    default:
      return potTitle(event.name)
  }
}

function BoldPart({ text, part }: { text: string; part: string }) {
  const i = text.indexOf(part)
  if (i < 0) return <>{text}</>
  return (
    <>
      {text.slice(0, i)}
      <b>{part}</b>
      {text.slice(i + part.length)}
    </>
  )
}

const POT_EVENT_ICON: Record<GroupPotEvent["kind"], IconName> = {
  started: "lock",
  add: "plus-line",
  approved: "check",
  ended: "check-circle",
}

function viewerShare(item: ExpenseItem, myTag: string): bigint | undefined {
  try {
    return expenseShares(item.expense).get(myTag)
  } catch {
    return undefined
  }
}

function RemoveButton({
  item,
  side,
  onVoid,
}: {
  item: ExpenseItem
  side: "left" | "right"
  onVoid: (item: ExpenseItem) => void
}) {
  return (
    <button
      type="button"
      className="zkm-btn-reset zkm-pressable ww-group-remove"
      data-side={side}
      aria-label={`Remove ${item.expense.description}`}
      onClick={() => onVoid(item)}
    >
      Remove
    </button>
  )
}

/** A cost in the chat: the total and what it is, with the viewer's side of it. */
function ChatExpense({ item, ctx }: { item: ExpenseItem; ctx: FeedContext }) {
  const { expense, voided } = item
  const share = viewerShare(item, ctx.myTag)
  const paidByMe = normalizeTag(expense.payerTag) === ctx.myTag
  const side = voided
    ? "Removed"
    : paidByMe
    ? "you paid"
    : share
    ? `you owe ${money(share, ctx.decimals)}`
    : "not your share"
  return (
    <div className="ww-group-row" data-cost="">
      <span
        className="ww-links__text"
        style={voided ? { textDecoration: "line-through" } : undefined}
      >
        <span>
          <b>{money(expense.amount, ctx.decimals)}</b> · {expense.description}
        </span>
      </span>
      <span className="ww-links__sub" style={{ flex: "none" }}>
        {side}
      </span>
    </div>
  )
}

/** Where a chat row sits in its author's run of rows. */
export interface ChatPlace {
  /** The run's author; undefined for a centred line. */
  author?: string
  /** The viewer's own message or cost, set on the right. */
  right: boolean
  /** Last of the run: carries the author's avatar beside it. */
  last: boolean
}

/** Which rows run together under one avatar: consecutive items by one author on one day. */
export function chatPlaces(
  rows: GroupChatRow[],
  myTag: string,
  day: (at: number) => string,
): ChatPlace[] {
  const author = (row: GroupChatRow): string | undefined =>
    row.kind === "proposal"
      ? row.proposal.byTag ?? row.proposal.by
      : row.kind === "feed" && (row.item.kind === "message" || row.item.kind === "expense")
      ? feedActor(row.item)
      : undefined
  return rows.map((row, i) => {
    const a = author(row)
    const next = rows[i + 1]
    const right = row.kind === "feed" && a === myTag
    return {
      ...(a ? { author: a } : {}),
      right,
      last: !next || author(next) !== a || day(next.at) !== day(row.at),
    }
  })
}

/** One row of the group chat: a bubble, a card, or a centred line, with its reactions. */
export function ChatRow({
  row,
  place,
  ctx,
  need,
  onOpenPot,
  onOpenProposal,
  onVoid,
  onReact,
}: {
  row: GroupChatRow
  place: ChatPlace
  ctx: FeedContext
  need: number
  onOpenPot: (fragment: string) => void
  onOpenProposal: (hash: string) => void
  onVoid: (item: ExpenseItem) => void
  onReact: (targetId: string) => ReactFn
}) {
  const [picking, setPicking] = useState(false)
  if (row.kind === "pot") {
    const text = potEventLine(row.event, ctx)
    return (
      <button
        type="button"
        className="zkm-btn-reset zkm-pressable ww-group-sys"
        aria-label={text}
        onClick={() => onOpenPot(row.event.fragment)}
      >
        <Icon name={POT_EVENT_ICON[row.event.kind]} size={14} strokeWidth={1.8} />
        <span>
          <BoldPart text={text} part={potEventKey(row.event, ctx)} />
        </span>
      </button>
    )
  }
  if (row.kind === "feed" && row.item.kind !== "message" && row.item.kind !== "expense") {
    return (
      <>
        <span className="ww-group-sys">
          <Avatar tag={feedActor(row.item)} size={18} />
          <span>
            <Emph text={feedLine(row.item, ctx)} />
          </span>
        </span>
        {undelivered(row.item, ctx) && <NotDelivered align="center" />}
      </>
    )
  }

  let body
  let reactions: ReactionSummary[]
  let target: string
  let removable: ExpenseItem | undefined
  const side = place.right ? "right" : "left"
  if (row.kind === "proposal") {
    body = (
      <ProposalCard
        proposal={row.proposal}
        need={need}
        onOpen={() => onOpenProposal(row.proposal.hash)}
      />
    )
    reactions = row.reactions
    target = row.proposal.hash
  } else if (row.item.kind === "expense") {
    const item = row.item
    body = <ChatExpense item={item} ctx={ctx} />
    reactions = item.reactions
    target = item.id
    if (normalizeTag(item.expense.recordedBy) === ctx.myTag && !item.voided) removable = item
  } else {
    const item = row.item as Extract<GroupFeedItem, { kind: "message" }>
    body = (
      <div className="ww-bubble" data-side={side}>
        <span className="ww-bubble__memo">{item.message.text}</span>
      </div>
    )
    reactions = item.reactions
    target = item.id
  }

  // One reaction each: the viewer's own chip takes it back.
  const reacted = reactions.some((r) => r.mine)
  const react = onReact(target)
  const lead = !place.right && place.last
  return (
    <>
      {/* Tapping an item opens the reaction picker; the + chip is the keyboard's way in. */}
      <div
        className="ww-group-item"
        data-side={side}
        data-lead={lead ? "" : undefined}
        title={lead && place.author ? ctx.label(place.author) : undefined}
        onClick={(e) => {
          if (!reacted && !(e.target as Element).closest("button")) setPicking((p) => !p)
        }}
      >
        {lead && <Avatar tag={place.author ?? "?"} />}
        {body}
        {!reacted && !picking && (
          <button
            type="button"
            className="zkm-btn-reset zkm-pressable ww-group-react"
            data-round=""
            aria-label="Add a reaction"
            onClick={() => setPicking(true)}
          >
            +
          </button>
        )}
      </div>
      {row.kind === "feed" && undelivered(row.item, ctx) && (
        <NotDelivered {...(place.right ? { align: "right" as const } : {})} />
      )}
      {(reactions.length > 0 || picking) && (
        <Reactions
          reactions={reactions}
          side={side}
          picking={picking && !reacted}
          onReact={(symbol, action) => {
            setPicking(false)
            react(symbol, action)
          }}
        />
      )}
      {removable && <RemoveButton item={removable} side={side} onVoid={onVoid} />}
    </>
  )
}

function Reactions({
  reactions,
  side,
  picking,
  onReact,
}: {
  reactions: ReactionSummary[]
  side: "left" | "right"
  picking: boolean
  onReact: ReactFn
}) {
  return (
    <div className="ww-group-reactions" data-side={side}>
      {reactions.map((r) => (
        <button
          key={r.symbol}
          type="button"
          className="zkm-btn-reset zkm-pressable ww-group-react"
          data-symbol={r.symbol}
          data-mine={r.mine || undefined}
          aria-pressed={r.mine}
          aria-label={`${r.symbol} ${r.count}`}
          onClick={() => onReact(r.symbol, r.mine ? "remove" : "add")}
        >
          <ReactionFace symbol={r.symbol} /> {r.count}
        </button>
      ))}
      {picking &&
        GROUP_REACTION_SYMBOL_ORDER.map((symbol) => (
          <button
            key={symbol}
            type="button"
            className="zkm-btn-reset zkm-pressable ww-group-react"
            data-symbol={symbol}
            aria-label={`React ${symbol}`}
            onClick={() => onReact(symbol, "add")}
          >
            <ReactionFace symbol={symbol} />
          </button>
        ))}
    </div>
  )
}

/** A pot proposal waiting on approvals. Approving happens on the pot, where the funds are checked. */
export function ProposalCard({
  proposal,
  need,
  onOpen,
}: {
  proposal: GroupPotProposalRow
  need: number
  onOpen: () => void
}) {
  return (
    <div className="ww-group-row" data-accent="">
      <button
        type="button"
        className="zkm-btn-reset zkm-pressable ww-links__main"
        aria-label={proposal.label}
        onClick={onOpen}
      >
        <span className="ww-links__text">
          <span>
            <Emph text={`${proposal.label}${proposal.action === "pay" ? " from the pot" : ""}`} />
          </span>
          {proposal.memo && <span className="ww-links__sub">{proposal.memo}</span>}
        </span>
      </button>
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <span className="ww-group-row__progress" style={{ flex: 1 }}>
          <ProgressBar percent={need ? (proposal.approvals * 100) / need : 0} />
          {proposal.approvals} of {need}
        </span>
        {proposal.mine ? (
          <span className="ww-pot-row__status">Approved</span>
        ) : (
          <button
            type="button"
            className="zkm-btn-reset zkm-pressable ww-pot-pill"
            data-primary=""
            onClick={onOpen}
          >
            Approve
          </button>
        )}
      </div>
    </div>
  )
}
