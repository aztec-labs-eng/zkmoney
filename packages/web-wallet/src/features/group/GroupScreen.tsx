import { useEffect, useState, type ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import { buildGroupFeed } from "@obsidion/front-core"
import { Card, HomeQuickActionsRow, Icon, ScreenNavBar } from "@obsidion/web-ds"
import { showReportableError } from "../../errors/errorModal"
import { getConfig } from "../../config/env"
import { Modal } from "../../ui/Modal"
import { PayModalChrome } from "../../ui/PayModalChrome"
import { useBack } from "../../ui/hooks"
import { AddCostModal } from "./AddCostModal"
import { balanceRows, heroPosition, heroSub, plural } from "./balanceRows"
import type { UnsignedExpense } from "./expenseForm"
import { addExpense, voidExpense } from "./groupActions"
import { groupChatRows } from "./groupChatRows"
import { GroupActivityRow } from "./GroupFeedItem"
import { groupRoute } from "./groupManifest"
import { GroupPotCard, GroupPotProposals } from "./groupPot"
import { memberJoinStates, needsSetup } from "./groupSetup"
import { unverifiableMembers } from "./groupInvites"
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
 * One group's home: where the viewer stands, the three things to do, the group's pot when it has
 * one, and the latest activity. Nothing here is on chain: the ledger is replicated per device and
 * every entry carries its recorder's signature.
 */
export function GroupScreen() {
  const navigate = useNavigate()
  const back = useBack("/pots")
  const g = useGroup()
  const { group, groupId, ledger, chat, pots, requests, myTag, decimals, label, nets, netsError } =
    g
  const [busy, setBusy] = useState<Busy>()
  const [adding, setAdding] = useState(false)
  const [showMembers, setShowMembers] = useState(false)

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
  const ctx = { myTag, decimals, label }
  const latest = groupChatRows(buildGroupFeed(ledger, chat, myTag), pots, [])
    .slice(-HOME_FEED_ITEMS)
    .reverse()

  const add = (expense: UnsignedExpense) =>
    void run("add", async () => {
      await addExpense(group, myTag, expense)
      setAdding(false)
    })

  return (
    <GroupShell
      title={group.name ?? "Group"}
      subtitle={plural(group.members.length, "member")}
      onBack={back}
    >
      <div className="ww-pot-hero">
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

      <div style={{ marginTop: 16 }}>
        <HomeQuickActionsRow
          actions={[
            { title: "Add a cost", icon: "plus", disabled: !!busy, onClick: () => setAdding(true) },
            {
              title: "Settle up",
              icon: "check",
              onClick: () => navigate(groupRoute(groupId, "settle")),
            },
            { title: "Members", icon: "person", onClick: () => setShowMembers(true) },
          ]}
        />
      </div>

      {netsError && (
        <Card radius={16} padding={16} style={{ marginTop: 16 }}>
          <span className="ww-pot-hint" data-tone="pink">
            These balances don't add up: {netsError}. Ask whoever added the last cost to check the
            group.
          </span>
        </Card>
      )}

      {waiting.length > 0 && (
        <span className="ww-pot-hint" style={{ display: "block", marginTop: 16 }}>
          Waiting on {plural(waiting.length, "member")} to join. Nothing they add counts until they
          do.
        </span>
      )}

      <GroupPotCard group={group} />

      <div className="ww-pot-label" style={{ marginTop: 24 }}>
        <span className="zkm-field__label">Activity</span>
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-pot-row__action"
          onClick={() => navigate(groupRoute(groupId, "chat"))}
        >
          Open chat
        </button>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <GroupPotProposals group={group} />
        {latest.length === 0 ? (
          <span className="ww-pot-hint">Nothing yet. Add the first thing someone paid for.</span>
        ) : (
          latest.map((row) => (
            <GroupActivityRow
              key={row.key}
              row={row}
              ctx={ctx}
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

      {adding && (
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
            {(nets
              ? balanceRows(nets, decimals, myTag, label)
              : roster.map((tag) => ({
                  tag,
                  label: tag === myTag ? "You" : label(tag),
                  detail: "",
                  tone: undefined,
                }))
            ).map((row) => (
              <div key={row.tag} className="ww-pot-row">
                <span className="ww-pot-row__who">{row.label}</span>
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

export function GroupShell({
  title,
  subtitle,
  onBack,
  children,
}: {
  title: string
  subtitle?: string
  onBack: () => void
  children: ReactNode
}) {
  return (
    <div className="ww-pot-page">
      <section className="ww-pot-card">
        <ScreenNavBar title={title} subtitle={subtitle} leadingIcon="back" onLeading={onBack} />
        {children}
      </section>
    </div>
  )
}
