import { useEffect, useState, type ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import { buildGroupFeed, buildSettlementPlan, type Settlement } from "@obsidion/front-core"
import { Icon, PrimaryGradientButton, ScreenNavBar, TopNavIconButton } from "@obsidion/web-ds"
import { showReportableError } from "../../errors/errorModal"
import { getConfig } from "../../config/env"
import { accountLocalStorage } from "../../platform/storage/accountLocalStorage"
import { MessagingBanner } from "../../platform/xmtp/MessagingBanner"
import { Modal } from "../../ui/Modal"
import { PayModalChrome } from "../../ui/PayModalChrome"
import { useBack } from "../../ui/hooks"
import { usePhoneLayout } from "../../ui/usePhoneLayout"
import { AddCostModal } from "./AddCostModal"
import {
  balanceRows,
  heroPosition,
  heroSub,
  money,
  oweLine,
  paidLine,
  plural,
  settlementRows,
  type BalanceRow,
} from "./balanceRows"
import type { UnsignedExpense } from "./expenseForm"
import { addExpense, voidExpense } from "./groupActions"
import { groupChatRows } from "./groupChatRows"
import { chatSeenAt, unreadChatCount } from "./groupChatSeen"
import { Avatar, HomeActivityRow } from "./GroupFeedItem"
import { GroupAvatar } from "./GroupListRows"
import { groupRoute } from "./groupManifest"
import { GroupPotCard, GroupPotProposals } from "./groupPot"
import { memberJoinStates, needsSetup } from "./groupSetup"
import { unverifiableMembers } from "./groupInvites"
import { rosterTags } from "./groupStore"
import { useUndelivered } from "./messageOutbox"
import { useGroup } from "./useGroup"

type Busy = "add" | "void" | undefined

// Report contexts stay literal here: zkmoney-api exports only a static vocabulary.
const REPORT_CONTEXT: Record<Exclude<Busy, undefined>, string> = {
  add: "group:add-expense",
  void: "group:void-expense",
}

/** How many feed items the home shows before "Open chat". */
const HOME_FEED_ITEMS = 4

/**
 * One group's home: where the viewer stands, what to do next, the chat with its unread count, the group's pot when it has
 * one, and the latest activity. Nothing here is on chain: the ledger is replicated per device and
 * every entry carries its recorder's signature.
 */
export function GroupScreen() {
  const navigate = useNavigate()
  const back = useBack("/pots")
  const phone = usePhoneLayout()
  const g = useGroup()
  const { group, groupId, ledger, chat, pots, requests, myTag, decimals, label, nets, netsError } =
    g
  const [busy, setBusy] = useState<Busy>()
  const [adding, setAdding] = useState(false)
  const [showMembers, setShowMembers] = useState(false)
  const undelivered = useUndelivered()

  const setup = !!group && !!requests && needsSetup(group, memberJoinStates(group, myTag, requests))
  useEffect(() => {
    if (setup) navigate(groupRoute(groupId, "setup"), { replace: true })
  }, [setup, groupId, navigate])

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

  const run = async (kind: Exclude<Busy, undefined>, fn: () => Promise<unknown>) => {
    setBusy(kind)
    try {
      await fn()
      g.refresh()
    } catch (e) {
      showReportableError(e, REPORT_CONTEXT[kind])
    } finally {
      setBusy(undefined)
    }
  }

  const roster = group.members.map((m) => m.tag)
  const hero = heroPosition(nets, decimals, myTag)
  const waiting = unverifiableMembers(group).filter((tag) => tag !== myTag)
  const ctx = { myTag, decimals, label, undelivered }
  // Messages stay in the chat; the pot card already stands for the pot.
  const latest = groupChatRows(buildGroupFeed(ledger, chat, myTag), pots, [])
    .filter((row) => row.kind === "feed" && row.item.kind !== "message")
    .slice(-HOME_FEED_ITEMS)
    .reverse()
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

  const add = (expense: UnsignedExpense) =>
    void run("add", async () => {
      await addExpense(group, myTag, expense)
      setAdding(false)
    })

  const openChat = () => navigate(groupRoute(groupId, "chat"))
  const unread = unreadChatCount(chat.messages, myTag, chatSeenAt(accountLocalStorage, groupId))
  const unreadBadge = unread > 0 && (
    <span className="ww-pot-badge" aria-hidden>
      {unread > 99 ? "99+" : unread}
    </span>
  )
  const chatLabel = unread > 0 ? `Chat, ${unread} new` : "Chat"
  const notices = (
    <>
      {netsError && (
        <span className="ww-pot-hint" data-tone="pink" style={{ display: "block", marginTop: 16 }}>
          These balances don't add up: {netsError}. Ask whoever added the last cost to check the
          group.
        </span>
      )}
      {waiting.length > 0 && (
        <span className="ww-pot-hint" style={{ display: "block", marginTop: 16 }}>
          Waiting on {plural(waiting.length, "member")} to join. Nothing they add counts until they
          do.
        </span>
      )}
    </>
  )

  const activity = (
    <>
      <div className="ww-group-head">
        {phone ? (
          <>
            <span className="ww-pot-eyebrow">Activity</span>
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-group-link"
              onClick={openChat}
            >
              Open chat
            </button>
          </>
        ) : (
          <button
            type="button"
            className="zkm-btn-reset zkm-pressable ww-pot-eyebrow"
            aria-label="Open chat"
            onClick={openChat}
          >
            Activity
          </button>
        )}
      </div>
      <div className="ww-group-stack">
        <GroupPotProposals group={group} desk={!phone} />
        {latest.length === 0 ? (
          <span className="ww-pot-hint">Nothing yet. Add the first thing someone paid for.</span>
        ) : (
          latest.map((row) => (
            <HomeActivityRow
              key={row.key}
              row={row}
              ctx={ctx}
              desk={!phone}
              onOpenPot={(fragment) => navigate(`/pots/pot#${fragment}`)}
              {...(!busy
                ? {
                    onVoid: (item) =>
                      void run("void", () => voidExpense(group, myTag, item.expense)),
                  }
                : {})}
            />
          ))
        )}
      </div>
    </>
  )

  const addModal = adding && (
    <AddCostModal
      groupId={groupId}
      roster={roster}
      myTag={myTag}
      decimals={decimals}
      label={label}
      busy={busy === "add"}
      onAdd={add}
      onClose={() => setAdding(false)}
    />
  )

  if (!phone) {
    let edges: Settlement[] = []
    try {
      edges = buildSettlementPlan({
        groupId,
        roster: rosterTags(group),
        expenses: ledger.expenses,
        settled: ledger.settled,
      }).edges
    } catch {
      edges = []
    }
    const toPay = settlementRows(edges, decimals, myTag, label).filter((r) => r.direction === "owe")
    const byNet = [...balances].sort((a, b) => (a.net === b.net ? 0 : a.net > b.net ? -1 : 1))
    return (
      <div className="ww-pot-page">
        <div className="ww-group-desk">
          <section className="ww-group-stack" style={{ gap: 16, minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
              <GroupAvatar name={group.name ?? "Group"} size={52} />
              <span className="ww-links__text">
                <h1>{group.name ?? "Group"}</h1>
                <span className="ww-links__sub">
                  {plural(group.members.length, "member")} ·{" "}
                  {plural(ledger.expenses.length, "cost")}
                </span>
              </span>
              <button
                type="button"
                className="zkm-btn-reset zkm-pressable ww-pot-pill"
                style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
                aria-label={chatLabel}
                onClick={openChat}
              >
                <Icon name="message" size={16} color="var(--text-primary)" />
                Chat
                {unreadBadge}
              </button>
              <button
                type="button"
                className="zkm-btn-reset zkm-pressable ww-pot-pill"
                data-primary=""
                disabled={!!busy}
                onClick={() => setAdding(true)}
              >
                Add a cost
              </button>
            </div>
            <div
              className="ww-group-card"
              style={{ flexDirection: "row", alignItems: "center", padding: 20 }}
            >
              <div
                className="ww-pot-hero ww-group-hero"
                style={{ flex: 1, padding: 0, alignItems: "flex-start", textAlign: "left" }}
              >
                <span className="ww-pot-hero__label">{hero.label}</span>
                <span
                  className="ww-pot-hero__amount"
                  data-tone={hero.tone}
                  style={hero.figure ? { fontSize: 36 } : { fontSize: 24 }}
                >
                  {hero.amount}
                </span>
                <span className="ww-pot-hero__sub">
                  {toPay.length > 0
                    ? oweLine(toPay, ledger.expenses, myTag, label)
                    : heroSub(nets, decimals, myTag, label, ledger.expenses.length)}
                </span>
              </div>
              <PrimaryGradientButton
                title="Settle up"
                style={{ width: 180, height: 50 }}
                onClick={() => navigate(groupRoute(groupId, "settle"))}
              />
            </div>
            {notices}
            <div>{activity}</div>
          </section>
          <aside className="ww-group-stack" style={{ gap: 16 }}>
            <GroupPotCard group={group} desk />
            <div className="ww-group-card" style={{ gap: 14 }}>
              <b style={{ fontSize: 16 }}>Balances</b>
              {byNet.map((row) => (
                <div key={row.tag} className="ww-pot-row">
                  <span className="ww-pot-row__lead">
                    <Avatar tag={row.tag} size={36} />
                    <span>
                      <b style={{ fontSize: 14 }}>{row.label}</b>
                      <small>{paidLine(ledger.expenses, row.tag, decimals)}</small>
                    </span>
                  </span>
                  <span className="ww-pot-row__status">
                    <b data-tone={row.tone}>{standing(row, decimals)}</b>
                  </span>
                </div>
              ))}
            </div>
          </aside>
        </div>
        {addModal}
      </div>
    )
  }

  return (
    <GroupShell
      title={group.name ?? "Group"}
      onBack={back}
      trailing={
        <TopNavIconButton
          icon="ellipsis"
          ariaLabel="Group details"
          onClick={() => setShowMembers(true)}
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
            ["Chat", "message", openChat],
            ["Members", "users-line", () => setShowMembers(true)],
          ] as const
        ).map(([title, icon, onClick]) => (
          <button
            key={title}
            type="button"
            className="zkm-btn-reset zkm-pressable zkm-quick-action"
            disabled={title === "Add a cost" && !!busy}
            aria-label={title === "Chat" ? chatLabel : undefined}
            onClick={onClick}
          >
            <span className="zkm-quick-action__tile">
              <Icon name={icon} size={20} strokeWidth={1.8} color="var(--text-primary)" />
              {title === "Chat" && unreadBadge}
            </span>
            <span className="zkm-quick-action__caption">{title}</span>
          </button>
        ))}
      </div>

      {notices}
      <GroupPotCard group={group} />
      {activity}
      {addModal}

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

/** A balance as a column says it, in the third person even for the viewer. */
const standing = (row: BalanceRow, decimals: number) =>
  row.net === 0n ? "settled up" : `${row.net > 0n ? "is owed" : "owes"} ${money(row.net, decimals)}`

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
