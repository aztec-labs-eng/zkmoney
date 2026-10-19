import { useState } from "react"
import {
  expenseShares,
  formatTimeLabel,
  GROUP_REACTION_SYMBOL_ORDER,
  type GroupFeedItem,
  type GroupReactionSymbol,
} from "@obsidion/front-core"
import { expenseShareLine, money } from "./balanceRows"
import { normalizeTag } from "./groupStore"

export const REACTION_FACE: Record<GroupReactionSymbol, string> = {
  heart: "❤️",
  thumbs: "👍",
  laugh: "😂",
  fire: "🔥",
}

export interface FeedContext {
  myTag: string
  decimals: number
  label: (tag: string) => string
}

/** One feed item said in words, for the rows that are not chat bubbles. */
export function feedLine(item: GroupFeedItem, { myTag, decimals, label }: FeedContext): string {
  const who = (tag: string) => (normalizeTag(tag) === myTag ? "You" : label(normalizeTag(tag)))
  const whom = (tag: string) => (normalizeTag(tag) === myTag ? "you" : label(normalizeTag(tag)))
  switch (item.kind) {
    case "message":
      return `${who(item.message.sentBy)}: ${item.message.text}`
    case "expense":
      return `${who(item.expense.payerTag)} paid ${money(item.expense.amount, decimals)} for ${
        item.expense.description
      }`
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

/** A cost as a compact card: who paid what for what, and the viewer's own share. */
function ExpenseCard({
  item,
  ctx,
  onVoid,
}: {
  item: Extract<GroupFeedItem, { kind: "expense" }>
  ctx: FeedContext
  onVoid?: () => void
}) {
  const { expense, voided } = item
  let share: bigint | undefined
  try {
    share = expenseShares(expense).get(ctx.myTag)
  } catch {
    share = undefined
  }
  const payer = normalizeTag(expense.payerTag)
  const mine = normalizeTag(expense.recordedBy) === ctx.myTag
  return (
    <div className="ww-links__row">
      <span className="ww-links__text">
        <span
          className="ww-links__title"
          style={voided ? { textDecoration: "line-through" } : undefined}
        >
          {feedLine(item, ctx)}
        </span>
        <span className="ww-links__sub">
          {voided
            ? "Removed"
            : `Split ${expense.between.length} ways · ${expenseShareLine(
                share,
                ctx.decimals,
                payer === ctx.myTag,
              )}`}
        </span>
      </span>
      {mine && !voided && onVoid && (
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-pot-row__action"
          aria-label={`Remove ${expense.description}`}
          onClick={onVoid}
        >
          Remove
        </button>
      )}
    </div>
  )
}

/** One feed item: a chat bubble for a message, a card for a cost, a plain line for the rest. */
export function GroupFeedRow({
  item,
  ctx,
  onVoid,
  onReact,
}: {
  item: GroupFeedItem
  ctx: FeedContext
  onVoid?: () => void
  /** Present on the chat screen, where reactions show and toggle. */
  onReact?: (symbol: GroupReactionSymbol, action: "add" | "remove") => void
}) {
  const mine =
    item.kind === "message" && normalizeTag(item.message.sentBy) === ctx.myTag ? "right" : "left"
  const body =
    item.kind === "message" ? (
      <div className="ww-chat__row" data-side={mine}>
        <div className="ww-bubble" data-side={mine}>
          {mine === "left" && (
            <span className="ww-bubble__time">{ctx.label(normalizeTag(item.message.sentBy))}</span>
          )}
          <span className="ww-bubble__memo">{item.message.text}</span>
          <span className="ww-bubble__time">{formatTimeLabel(item.at)}</span>
        </div>
      </div>
    ) : item.kind === "expense" ? (
      <ExpenseCard item={item} ctx={ctx} onVoid={onVoid} />
    ) : (
      <span className="ww-chat__date">{feedLine(item, ctx)}</span>
    )
  if (!onReact) return body
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      {body}
      <Reactions item={item} side={mine} onReact={onReact} />
    </div>
  )
}

function Reactions({
  item,
  side,
  onReact,
}: {
  item: GroupFeedItem
  side: "left" | "right"
  onReact: (symbol: GroupReactionSymbol, action: "add" | "remove") => void
}) {
  const [picking, setPicking] = useState(false)
  const held = new Set(item.reactions.filter((r) => r.mine).map((r) => r.symbol))
  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        gap: 6,
        justifyContent: side === "right" ? "flex-end" : "flex-start",
      }}
    >
      {item.reactions.map((r) => (
        <button
          key={r.symbol}
          type="button"
          className="zkm-btn-reset zkm-pressable ww-bubble__pill"
          data-gold={r.mine || undefined}
          aria-pressed={r.mine}
          aria-label={`${r.symbol} ${r.count}`}
          onClick={() => onReact(r.symbol, r.mine ? "remove" : "add")}
        >
          {REACTION_FACE[r.symbol]} {r.count}
        </button>
      ))}
      {picking ? (
        GROUP_REACTION_SYMBOL_ORDER.filter((symbol) => !held.has(symbol)).map((symbol) => (
          <button
            key={symbol}
            type="button"
            className="zkm-btn-reset zkm-pressable ww-bubble__pill"
            aria-label={`React ${symbol}`}
            onClick={() => {
              setPicking(false)
              onReact(symbol, "add")
            }}
          >
            {REACTION_FACE[symbol]}
          </button>
        ))
      ) : (
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-bubble__pill"
          aria-label="Add a reaction"
          onClick={() => setPicking(true)}
        >
          +
        </button>
      )}
    </div>
  )
}
