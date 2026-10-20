import { Fragment, useState } from "react"
import {
  expenseShares,
  GROUP_REACTION_SYMBOL_ORDER,
  type GroupFeedItem,
  type GroupReactionSymbol,
  type ReactionSummary,
} from "@obsidion/front-core"
import { GradientInitialAvatar, Icon, type IconName } from "@obsidion/web-ds"
import { relativeTimeLabel } from "../../ui/format"
import { expenseShareLine, inSentence, money } from "./balanceRows"
import type { GroupChatRow } from "./groupChatRows"
import type { GroupPotProposalRow } from "./groupPot"
import { ProgressBar } from "./groupPot"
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

const shortTime = (ms: number) => relativeTimeLabel(ms).replace(/ ago$/, "")

function viewerShare(item: ExpenseItem, myTag: string): bigint | undefined {
  try {
    return expenseShares(item.expense).get(myTag)
  } catch {
    return undefined
  }
}

function RemoveButton({ item, onVoid }: { item: ExpenseItem; onVoid: () => void }) {
  return (
    <button
      type="button"
      className="zkm-btn-reset zkm-pressable ww-pot-row__action"
      aria-label={`Remove ${item.expense.description}`}
      onClick={onVoid}
    >
      Remove
    </button>
  )
}

/** One row of the group home's activity, as a card. Messages stay in the chat. */
export function HomeActivityRow({
  row,
  ctx,
  desk,
  onOpenPot,
  onVoid,
}: {
  row: GroupChatRow
  ctx: FeedContext
  /** One line per item, as the wide layout has room for. */
  desk?: boolean
  onOpenPot: (fragment: string) => void
  onVoid?: (item: ExpenseItem) => void
}) {
  if (row.kind === "proposal") return null
  if (row.kind === "pot") {
    const by = normalizeTag(row.pot.by)
    const text = `${by === ctx.myTag ? "You" : ctx.label(by)} started ${row.pot.name ?? "a pot"}`
    return (
      <button
        type="button"
        className="zkm-btn-reset zkm-pressable ww-group-row"
        aria-label={text}
        onClick={() => onOpenPot(row.pot.potFragment)}
      >
        <Avatar tag={by} />
        <span className="ww-links__text" style={{ textAlign: "left" }}>
          <span>
            <Emph text={text} />
          </span>
        </span>
        <span className="ww-group-row__time">{shortTime(row.at)}</span>
      </button>
    )
  }
  const { item } = row
  if (item.kind === "message") return null
  const mine = item.kind === "expense" && normalizeTag(item.expense.recordedBy) === ctx.myTag
  return (
    <div className="ww-group-row">
      <Avatar tag={feedActor(item)} />
      <span className="ww-links__text">
        <span
          style={
            item.kind === "expense" && item.voided ? { textDecoration: "line-through" } : undefined
          }
        >
          <Emph text={feedLine(item, ctx)} />
          {desk && item.kind === "expense" && !item.voided && (
            <span className="ww-pot-muted"> · split {item.expense.between.length} ways</span>
          )}
        </span>
        {item.kind === "expense" && (!desk || item.voided) && (
          <span className="ww-links__sub">
            {item.voided
              ? "Removed"
              : `Split ${item.expense.between.length} ways · ${expenseShareLine(
                  viewerShare(item, ctx.myTag),
                  ctx.decimals,
                  normalizeTag(item.expense.payerTag) === ctx.myTag,
                )}`}
          </span>
        )}
        {undelivered(item, ctx) && <NotDelivered />}
      </span>
      {mine && !item.voided && onVoid ? (
        <RemoveButton item={item} onVoid={() => onVoid(item)} />
      ) : (
        <span className="ww-group-row__time">{shortTime(item.at)}</span>
      )}
    </div>
  )
}

/** A cost in the chat: the total and what it is, with the viewer's side of it. */
function ChatExpense({
  item,
  ctx,
  onVoid,
}: {
  item: ExpenseItem
  ctx: FeedContext
  onVoid?: () => void
}) {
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
    <div className="ww-group-row ww-group-indent" style={{ alignItems: "flex-start" }}>
      <span
        className="ww-links__text"
        style={voided ? { textDecoration: "line-through" } : undefined}
      >
        <span>
          <b>{money(expense.amount, ctx.decimals)}</b> · {expense.description}
        </span>
      </span>
      <span className="ww-links__sub" style={{ flex: "none", maxWidth: 110 }}>
        {side}
      </span>
      {normalizeTag(expense.recordedBy) === ctx.myTag && !voided && onVoid && (
        <RemoveButton item={item} onVoid={onVoid} />
      )}
    </div>
  )
}

/** Where a chat row sits in its author's run of rows. */
export interface ChatPlace {
  /** The run's author; undefined for a centred line. */
  author?: string
  /** The viewer's own message, set on the right. */
  right: boolean
  /** Last of the run: carries the author's avatar and its reactions row. */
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
    const right = row.kind === "feed" && row.item.kind === "message" && a === myTag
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
  if (row.kind === "pot") {
    const by = normalizeTag(row.pot.by)
    const text = `${by === ctx.myTag ? "You" : ctx.label(by)} started ${row.pot.name ?? "a pot"}`
    return (
      <button
        type="button"
        className="zkm-btn-reset zkm-pressable ww-group-sys"
        aria-label={text}
        onClick={() => onOpenPot(row.pot.potFragment)}
      >
        <Avatar tag={by} size={18} />
        <span>
          <Emph text={text} />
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
  if (row.kind === "proposal") {
    body = (
      <div className="ww-group-indent">
        <ProposalCard
          proposal={row.proposal}
          need={need}
          chat
          onOpen={() => onOpenProposal(row.proposal.hash)}
        />
      </div>
    )
    reactions = row.reactions
    target = row.proposal.hash
  } else if (row.item.kind === "expense") {
    const item = row.item
    body = <ChatExpense item={item} ctx={ctx} onVoid={() => onVoid(item)} />
    reactions = item.reactions
    target = item.id
  } else {
    const item = row.item as Extract<GroupFeedItem, { kind: "message" }>
    const side = place.right ? "right" : "left"
    body = (
      <div className={`ww-chat__row${place.right ? "" : " ww-group-indent"}`} data-side={side}>
        <div className="ww-bubble" data-side={side}>
          <span className="ww-bubble__memo">{item.message.text}</span>
        </div>
      </div>
    )
    reactions = item.reactions
    target = item.id
  }

  const chips = (
    <Reactions
      reactions={reactions}
      side={place.right ? "right" : "left"}
      onReact={onReact(target)}
    />
  )
  return (
    <>
      {body}
      {row.kind === "feed" && undelivered(row.item, ctx) && (
        <NotDelivered {...(place.right ? { align: "right" as const } : {})} />
      )}
      {place.right ? (
        reactions.length > 0 && chips
      ) : place.last ? (
        <div
          className="ww-group-cluster"
          title={place.author ? ctx.label(place.author) : undefined}
        >
          <Avatar tag={place.author ?? "?"} />
          {chips}
        </div>
      ) : (
        reactions.length > 0 && <div className="ww-group-indent">{chips}</div>
      )}
    </>
  )
}

function Reactions({
  reactions,
  side,
  onReact,
}: {
  reactions: ReactionSummary[]
  side: "left" | "right"
  onReact: ReactFn
}) {
  const [picking, setPicking] = useState(false)
  // One reaction each: the viewer's own chip takes it back.
  const reacted = reactions.some((r) => r.mine)
  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        gap: 6,
        justifyContent: side === "right" ? "flex-end" : "flex-start",
      }}
    >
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
      {reacted ? null : picking ? (
        GROUP_REACTION_SYMBOL_ORDER.map((symbol) => (
          <button
            key={symbol}
            type="button"
            className="zkm-btn-reset zkm-pressable ww-group-react"
            data-symbol={symbol}
            aria-label={`React ${symbol}`}
            onClick={() => {
              setPicking(false)
              onReact(symbol, "add")
            }}
          >
            <ReactionFace symbol={symbol} />
          </button>
        ))
      ) : (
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
  )
}

/** What the asker wants, as the group home says it. */
function askLine(p: GroupPotProposalRow, potName?: string): string {
  const pot = potName ? `the ${potName} pot` : "the pot"
  const wants = `${p.by} ${p.by === "You" ? "want" : "wants"}`
  const why = p.memo ? ` for ${inSentence(p.memo)}` : ""
  if (p.ask) return `${wants} ${p.ask} from ${pot}${why}`
  return `${wants} to ${inSentence(p.label)}${why}`
}

/** A pot proposal waiting on approvals. Approving happens on the pot, where the funds are checked. */
export function ProposalCard({
  proposal,
  need,
  potName,
  chat,
  desk,
  onOpen,
  onLater,
}: {
  proposal: GroupPotProposalRow
  need: number
  /** Named on desktop, where the pot card is not beside it. */
  potName?: string
  /** The chat says the proposal itself, the home says who asked. */
  chat?: boolean
  desk?: boolean
  onOpen: () => void
  /** Puts the card away until the next visit. */
  onLater?: () => void
}) {
  const text = chat
    ? `${proposal.label}${proposal.action === "pay" ? " from the pot" : ""}`
    : askLine(proposal, desk ? potName : undefined)
  const action = proposal.mine ? (
    <span className="ww-pot-row__status">Approved</span>
  ) : (
    <>
      <button
        type="button"
        className="zkm-btn-reset zkm-pressable ww-pot-pill"
        data-primary=""
        onClick={onOpen}
      >
        Approve
      </button>
      {onLater && (
        <button type="button" className="zkm-btn-reset zkm-pressable ww-pot-pill" onClick={onLater}>
          Not now
        </button>
      )}
    </>
  )
  const progress = (
    <span className="ww-group-row__progress" data-quiet={desk || undefined}>
      <ProgressBar percent={need ? (proposal.approvals * 100) / need : 0} />
      {proposal.approvals} of {need}
    </span>
  )
  return (
    <div className="ww-group-row" data-accent="">
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-links__main"
          aria-label={proposal.label}
          onClick={onOpen}
        >
          {!chat && <Avatar tag={proposal.byTag ?? proposal.by} />}
          <span className="ww-links__text">
            <span>
              <Emph text={text} />
            </span>
            {chat && proposal.memo && <span className="ww-links__sub">{proposal.memo}</span>}
            {desk && progress}
          </span>
        </button>
        {desk && action}
      </div>
      {!desk && (
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ flex: 1 }}>{progress}</span>
          {action}
        </div>
      )}
    </div>
  )
}
