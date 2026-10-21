import { Fragment, useEffect, useState, type ReactNode } from "react"
import { Navigate, useLocation, useNavigate } from "react-router-dom"
import {
  aggregateReactions,
  buildGroupFeed,
  formatDateLabel,
  sanitizeGroupMessage,
  type GroupReactionSymbol,
} from "@obsidion/front-core"
import {
  GlassCircleButton,
  Icon,
  ScreenNavBar,
  TextField,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { showReportableError } from "../../errors/errorModal"
import { getConfig } from "../../config/env"
import { accountLocalStorage } from "../../platform/storage/accountLocalStorage"
import { MessagingBanner } from "../../platform/xmtp/MessagingBanner"
import { Modal } from "../../ui/Modal"
import { PayModalChrome } from "../../ui/PayModalChrome"
import { useBack } from "../../ui/hooks"
import { AddCostModal } from "./AddCostModal"
import {
  balanceRows,
  heroPosition,
  heroSub,
  nameList,
  plural,
  type BalanceRow,
} from "./balanceRows"
import type { UnsignedExpense } from "./expenseForm"
import { addExpense, sendMessage, setReaction, voidExpense } from "./groupActions"
import { groupChatRows } from "./groupChatRows"
import { chatSeenAt, useMarkChatSeen } from "./groupChatSeen"
import { Avatar, chatPlaces, ChatRow } from "./GroupFeedItem"
import { GROUP_PATH, groupRoute } from "./groupManifest"
import { GroupPotCard, pickPot, useGroupPotList } from "./groupPot"
import { memberJoinStates, needsSetup } from "./groupSetup"
import { unverifiableMembers } from "./groupInvites"
import { forgetGroup, normalizeTag } from "./groupStore"
import { LeaveGroupSheet } from "./LeaveGroupSheet"
import { useUndelivered } from "./messageOutbox"
import { useGroup } from "./useGroup"

/**
 * One group's home: where the viewer stands, what to do next, the group's pot, and everything the
 * group has said and done in one time-ordered feed with the composer under it. Nothing here is on
 * chain except the pot: the ledger and chat are replicated per device and every entry carries its
 * author's signature.
 */
export function GroupScreen() {
  const navigate = useNavigate()
  const back = useBack("/pots")
  const g = useGroup()
  const { group, groupId, ledger, chat, requests, myTag, decimals, label, nets, netsError } = g
  const pots = useGroupPotList(groupId)
  const [saving, setSaving] = useState(false)
  const [adding, setAdding] = useState(false)
  const [showMembers, setShowMembers] = useState(false)
  const undelivered = useUndelivered()
  const [draft, setDraft] = useState("")
  const [sending, setSending] = useState(false)
  const [menu, setMenu] = useState(false)
  const [leaveOpen, setLeaveOpen] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [seenAt] = useState(() => chatSeenAt(accountLocalStorage, groupId))
  useMarkChatSeen(groupId, chat.messages)

  const setup = !!group && !!requests && needsSetup(group, memberJoinStates(group, myTag, requests))
  useEffect(() => {
    if (setup) navigate(groupRoute(groupId, "setup"), { replace: true })
  }, [setup, groupId, navigate])

  useEffect(() => {
    if (!menu) return
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMenu(false)
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [menu])

  if (!getConfig().splitLinksEnabled) {
    return (
      <GroupShell title="Group" onBack={back}>
        <span className="ww-pot-hint" style={{ marginTop: 24 }}>
          Groups aren't enabled in this build.
        </span>
      </GroupShell>
    )
  }
  if (!group) {
    return (
      <GroupShell title="Group" onBack={back}>
        <span className="ww-pot-hint" style={{ marginTop: 24 }}>
          This group isn't on this device. Open the invite your group sent you.
        </span>
      </GroupShell>
    )
  }

  // Report contexts stay literal: zkmoney-api exports only a static vocabulary.
  const attempt = async (context: string, fn: () => Promise<unknown>) => {
    try {
      await fn()
      g.refresh()
    } catch (e) {
      showReportableError(e, context)
    }
  }

  const add = async (expense: UnsignedExpense) => {
    setSaving(true)
    await attempt("group:add-expense", async () => {
      await addExpense(group, myTag, expense)
      setAdding(false)
    })
    setSaving(false)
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

  // The others learn from a signed chat line; the outbox holds it until messaging is up.
  const leave = async () => {
    setLeaving(true)
    try {
      await sendMessage(group, myTag, "Left the group")
    } catch (e) {
      setLeaving(false)
      showReportableError(e, "group:message")
      return
    }
    forgetGroup(accountLocalStorage, groupId)
    navigate("/pots", { replace: true })
  }

  const react = (targetId: string) => (symbol: GroupReactionSymbol, action: "add" | "remove") =>
    void attempt("group:reaction", () => setReaction(group, myTag, targetId, symbol, action))

  const roster = group.members.map((m) => m.tag)
  const hero = heroPosition(nets, decimals, myTag)
  const waiting = unverifiableMembers(group).filter((tag) => tag !== myTag)
  const ctx = { myTag, decimals, label, undelivered }
  const pot = pickPot(pots)
  const open = pot && !pot.ended ? pot : undefined
  const feed = groupChatRows(
    buildGroupFeed(ledger, chat, myTag),
    pots.flatMap((p) => p.events),
    open?.proposals ?? [],
    aggregateReactions(chat.reactions, myTag),
  )
  const places = chatPlaces(feed, myTag, formatDateLabel)
  // The first message from someone else since the group was last open here.
  const firstNew =
    seenAt > 0
      ? feed.findIndex(
          (row) =>
            row.kind === "feed" &&
            row.item.kind === "message" &&
            normalizeTag(row.item.message.sentBy) !== myTag &&
            row.item.message.sentAt > seenAt,
        )
      : -1
  const balances = nets
    ? balanceRows(nets, decimals, myTag, label)
    : roster.map(
        (tag): BalanceRow => ({
          tag,
          label: tag === myTag ? "You" : label(tag),
          detail: "",
          net: 0n,
        }),
      )

  return (
    <GroupShell
      title={group.name ?? "Group"}
      onBack={back}
      className="ww-group-fill ww-group-home"
      trailing={
        <TopNavIconButton
          icon="ellipsis"
          ariaLabel="Group settings"
          onClick={() => setLeaveOpen(true)}
        />
      }
    >
      <div className="ww-pot-hero ww-group-hero">
        <span className="ww-pot-hero__label">{hero.label}</span>
        <span
          className="ww-pot-hero__amount"
          data-tone={hero.tone}
          style={hero.figure ? undefined : { fontSize: 24 }}
        >
          {hero.amount}
        </span>
        <span className="ww-pot-hero__sub">
          {heroSub(nets, decimals, myTag, label, ledger.expenses.length)}
        </span>
      </div>

      <div className="zkm-quick-actions ww-group-actions">
        {(
          [
            ["Add a cost", "plus-line", () => setAdding(true)],
            ["Settle up", "check", () => navigate(groupRoute(groupId, "settle"))],
            ["Members", "users-line", () => setShowMembers(true)],
          ] as const
        ).map(([title, icon, onClick]) => (
          <button
            key={title}
            type="button"
            className="zkm-btn-reset zkm-pressable zkm-quick-action"
            disabled={title === "Add a cost" && saving}
            onClick={onClick}
          >
            <span className="zkm-quick-action__tile">
              <Icon name={icon} size={20} strokeWidth={1.8} color="var(--text-primary)" />
            </span>
            <span className="zkm-quick-action__caption">{title}</span>
          </button>
        ))}
      </div>

      {netsError && (
        <span className="ww-pot-hint" data-tone="pink" style={{ display: "block", marginTop: 12 }}>
          These balances don't add up: {netsError}. Ask whoever added the last cost to check the
          group.
        </span>
      )}
      <GroupPotCard groupId={groupId} pot={pot} />
      {waiting.length > 0 && (
        <span className="ww-pot-hint ww-group-wait">
          Waiting on {nameList(waiting.map(label))} to join. Nothing they add counts until they do.
        </span>
      )}

      <div className="ww-group-feed">
        {feed.length === 0 && (
          <span className="ww-chat__date">Nothing yet. Add the first thing someone paid for.</span>
        )}
        {feed.map((row, i) => {
          const day = formatDateLabel(row.at)
          const newDay = i === 0 || formatDateLabel(feed[i - 1]!.at) !== day
          return (
            <Fragment key={row.key}>
              {newDay && <span className="ww-chat__date">{day}</span>}
              {i === firstNew && <span className="ww-chat__date">New</span>}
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
          roster={roster}
          myTag={myTag}
          decimals={decimals}
          label={label}
          busy={saving}
          onAdd={(expense) => void add(expense)}
          onClose={() => setAdding(false)}
        />
      )}

      {leaveOpen && (
        <LeaveGroupSheet
          {...(group.name ? { name: group.name } : {})}
          net={nets?.find((n) => n.tag === myTag)?.net ?? 0n}
          decimals={decimals}
          {...(open ? { pot: open } : {})}
          busy={leaving}
          onSettle={() => navigate(groupRoute(groupId, "settle"))}
          onLeave={() => void leave()}
          onClose={() => setLeaveOpen(false)}
        />
      )}

      {showMembers && (
        <Modal
          variant="bare"
          className="ww-pay"
          label="Members"
          onClose={() => setShowMembers(false)}
        >
          <PayModalChrome
            title="Members"
            subtitle={plural(group.members.length, "member")}
            onClose={() => setShowMembers(false)}
            avatar={
              <span className="ww-send-option__icon">
                <Icon name="person" size={24} color="#fff" />
              </span>
            }
          />
          <div className="ww-pay__summary">
            {balances.map((row) => (
              <div key={row.tag} className="ww-pot-row">
                <span className="ww-pot-row__lead">
                  <Avatar tag={row.tag} />
                  <span className="ww-pot-row__who">{row.label}</span>
                </span>
                <span className="ww-pot-row__status">
                  <span data-tone={row.tone}>{row.detail}</span>
                </span>
              </div>
            ))}
          </div>
        </Modal>
      )}
    </GroupShell>
  )
}

/** The chat lives on the group home; old chat links land there. */
export function GroupChatRedirect() {
  const { hash } = useLocation()
  return <Navigate to={`${GROUP_PATH}${hash}`} replace />
}

export function GroupShell({
  title,
  subtitle,
  onBack,
  trailing,
  className,
  children,
}: {
  title: string
  subtitle?: string
  onBack: () => void
  trailing?: ReactNode
  className?: string
  children: ReactNode
}) {
  return (
    <div className="ww-pot-page">
      <section className={["ww-pot-card ww-group-shell", className].filter(Boolean).join(" ")}>
        <ScreenNavBar
          title={title}
          {...(subtitle ? { subtitle } : {})}
          leadingIcon="back"
          onLeading={onBack}
          trailing={trailing}
        />
        <MessagingBanner starting />
        {children}
      </section>
    </div>
  )
}
