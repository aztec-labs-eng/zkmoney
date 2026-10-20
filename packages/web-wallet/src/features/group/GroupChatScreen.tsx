import { Fragment, useEffect, useState } from "react"
import { useNavigate } from "react-router-dom"
import {
  aggregateReactions,
  buildGroupFeed,
  formatDateLabel,
  sanitizeGroupMessage,
  type GroupReactionSymbol,
} from "@obsidion/front-core"
import { GlassCircleButton, Icon, TextField } from "@obsidion/web-ds"
import { showReportableError } from "../../errors/errorModal"
import { useBack } from "../../ui/hooks"
import { AddCostModal } from "./AddCostModal"
import type { UnsignedExpense } from "./expenseForm"
import { addExpense, sendMessage, setReaction, voidExpense } from "./groupActions"
import { groupChatRows } from "./groupChatRows"
import { useMarkChatSeen } from "./groupChatSeen"
import { chatPlaces, ChatRow } from "./GroupFeedItem"
import { groupRoute } from "./groupManifest"
import { useGroupPots } from "./groupPot"
import { GroupShell } from "./GroupScreen"
import { useUndelivered } from "./messageOutbox"
import { useGroup } from "./useGroup"

/**
 * Everything the group has said and done in one time-ordered feed: messages, costs, settle-ups,
 * nudges, ended pots and the open pot's proposals, each with its reactions. Every item is signed by its author
 * and checked against the roster before it lands here.
 */
export function GroupChatScreen() {
  const navigate = useNavigate()
  const g = useGroup()
  const { group, groupId, ledger, chat, pots, myTag, decimals, label } = g
  const back = useBack(groupRoute(groupId))
  const pot = useGroupPots([groupId]).get(groupId)
  const [draft, setDraft] = useState("")
  const [sending, setSending] = useState(false)
  const [menu, setMenu] = useState(false)
  const [adding, setAdding] = useState(false)
  const undelivered = useUndelivered()
  useMarkChatSeen(groupId, chat.messages)

  useEffect(() => {
    if (!menu) return
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMenu(false)
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [menu])

  if (!group) {
    return (
      <GroupShell title="Group" onBack={back}>
        <span className="ww-pot-hint" style={{ marginTop: 24 }}>
          This group isn't on this device.
        </span>
      </GroupShell>
    )
  }

  const attempt = async (context: string, fn: () => Promise<unknown>) => {
    try {
      await fn()
      g.refresh()
    } catch (e) {
      showReportableError(e, context)
    }
  }

  const send = async () => {
    if (!sanitizeGroupMessage(draft) || sending) return
    setSending(true)
    await attempt("group:message", async () => {
      await sendMessage(group, myTag, draft)
      setDraft("")
    })
    setSending(false)
  }

  const react = (targetId: string) => (symbol: GroupReactionSymbol, action: "add" | "remove") =>
    void attempt("group:reaction", () => setReaction(group, myTag, targetId, symbol, action))

  const add = (expense: UnsignedExpense) =>
    void attempt("group:add-expense", async () => {
      await addExpense(group, myTag, expense)
      setAdding(false)
    })

  const ctx = { myTag, decimals, label, undelivered }
  const open = pot && !pot.ended ? pot : undefined
  const feed = groupChatRows(
    buildGroupFeed(ledger, chat, myTag),
    // The open pot has its card on the group home.
    pots.filter((p) => p.potFragment !== open?.fragment),
    open?.proposals ?? [],
    aggregateReactions(chat.reactions, myTag),
  )

  const places = chatPlaces(feed, myTag, formatDateLabel)

  return (
    <GroupShell title={group.name ?? "Group"} onBack={back} className="ww-group-fill">
      <div className="ww-group-feed">
        {feed.length === 0 && <span className="ww-chat__date">Nothing here yet.</span>}
        {feed.map((row, i) => {
          const day = formatDateLabel(row.at)
          const newDay = i === 0 || formatDateLabel(feed[i - 1]!.at) !== day
          return (
            <Fragment key={row.key}>
              {newDay && <span className="ww-chat__date">{day}</span>}
              <ChatRow
                row={row}
                place={places[i]!}
                ctx={ctx}
                need={open?.need ?? 0}
                onOpenPot={(fragment) => navigate(`/pots/pot#${fragment}`)}
                onOpenProposal={(hash) =>
                  open && navigate(open.path, { state: { proposal: hash } })
                }
                onReact={react}
                onVoid={(item) =>
                  void attempt("group:void-expense", () => voidExpense(group, myTag, item.expense))
                }
              />
            </Fragment>
          )
        })}
      </div>

      <div className="ww-group-composer">
        {menu && (
          <div className="ww-links__actions">
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-bubble__btn"
              onClick={() => {
                setMenu(false)
                setAdding(true)
              }}
            >
              Add a cost
            </button>
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-bubble__btn"
              onClick={() => {
                setMenu(false)
                if (open) navigate(open.path, { state: { potScreen: "propose" } })
                else navigate(groupRoute(groupId, "pot"))
              }}
            >
              {open ? "Propose" : "Start a pot"}
            </button>
          </div>
        )}
        <GlassCircleButton
          ariaLabel="Add a cost or proposal"
          ariaExpanded={menu}
          onClick={() => setMenu((m) => !m)}
        >
          <Icon name="plus-line" size={20} strokeWidth={1.8} color="#fff" />
        </GlassCircleButton>
        <TextField
          value={draft}
          onChange={setDraft}
          placeholder="Message the group"
          onSubmit={() => void send()}
          style={{ flex: 1 }}
        />
        <GlassCircleButton
          ariaLabel="Send"
          disabled={sending || !sanitizeGroupMessage(draft)}
          onClick={() => void send()}
          style={{ background: "var(--gradient-brand)" }}
        >
          <Icon name="arrow-right-line" size={20} strokeWidth={1.8} color="#fff" />
        </GlassCircleButton>
      </div>

      {adding && (
        <AddCostModal
          groupId={groupId}
          roster={group.members.map((m) => m.tag)}
          myTag={myTag}
          decimals={decimals}
          label={label}
          busy={false}
          onAdd={add}
          onClose={() => setAdding(false)}
        />
      )}
    </GroupShell>
  )
}
