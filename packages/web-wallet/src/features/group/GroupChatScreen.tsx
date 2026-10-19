import { Fragment, useState } from "react"
import { useNavigate } from "react-router-dom"
import {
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
import { GroupFeedRow } from "./GroupFeedItem"
import { groupRoute } from "./groupManifest"
import { useGroupPots } from "./groupPot"
import { GroupShell } from "./GroupScreen"
import { useGroup } from "./useGroup"

/**
 * Everything the group has said and done in one time-ordered feed: messages, costs, settle-ups and
 * nudges, each with its reactions. Every item is signed by its author and checked against the
 * roster before it lands here.
 */
export function GroupChatScreen() {
  const navigate = useNavigate()
  const g = useGroup()
  const { group, groupId, ledger, chat, myTag, decimals, label } = g
  const back = useBack(groupRoute(groupId))
  const pot = useGroupPots([groupId]).get(groupId)
  const [draft, setDraft] = useState("")
  const [sending, setSending] = useState(false)
  const [menu, setMenu] = useState(false)
  const [adding, setAdding] = useState(false)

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

  const ctx = { myTag, decimals, label }
  const feed = buildGroupFeed(ledger, chat, myTag)

  return (
    <GroupShell title={group.name ?? "Group"} onBack={back}>
      <div style={{ display: "flex", flexDirection: "column", gap: 16, marginTop: 16 }}>
        {feed.length === 0 && <span className="ww-chat__date">Nothing here yet.</span>}
        {feed.map((item, i) => {
          const day = formatDateLabel(item.at)
          const newDay = i === 0 || formatDateLabel(feed[i - 1]!.at) !== day
          return (
            <Fragment key={`${item.kind}:${item.id}`}>
              {newDay && <span className="ww-chat__date">{day}</span>}
              <GroupFeedRow
                item={item}
                ctx={ctx}
                onReact={react(item.id)}
                {...(item.kind === "expense"
                  ? {
                      onVoid: () =>
                        void attempt("group:void-expense", () =>
                          voidExpense(group, myTag, item.expense),
                        ),
                    }
                  : {})}
              />
            </Fragment>
          )
        })}
      </div>

      {menu && (
        <div className="ww-links__actions" style={{ marginTop: 16 }}>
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
          {pot && !pot.ended ? (
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-bubble__btn"
              onClick={() => navigate(pot.path, { state: { potScreen: "propose" } })}
            >
              Propose
            </button>
          ) : (
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-bubble__btn"
              onClick={() => navigate(groupRoute(groupId, "pot"))}
            >
              Start a pot
            </button>
          )}
        </div>
      )}
      <div
        style={{
          position: "sticky",
          bottom: 0,
          display: "flex",
          alignItems: "center",
          gap: 8,
          marginTop: 16,
          paddingTop: 8,
        }}
      >
        <GlassCircleButton ariaLabel="Add a cost or proposal" onClick={() => setMenu((m) => !m)}>
          <Icon name="plus" size={18} color="#fff" />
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
        >
          <Icon name="send" size={18} color="#fff" />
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
