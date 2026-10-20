import { useState } from "react"
import { formatUnits } from "viem"
import { buildSettlementPlan, settlementRoundView, type Settlement } from "@obsidion/front-core"
import { Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import { showReportableError } from "../../errors/errorModal"
import { useBack } from "../../ui/hooks"
import { sendToContact } from "../contacts/contactPay"
import { usePaylinkDeps } from "../paylink/usePaylinkDeps"
import {
  inSentence,
  money,
  oweLine,
  owedFor,
  settlementRows,
  type SettlementRow,
} from "./balanceRows"
import { announceSettledEdge, liveRound, proposeSettlement, sendNudge } from "./groupActions"
import { Avatar } from "./GroupFeedItem"
import { groupRoute } from "./groupManifest"
import { potTitle, ProgressBar, useGroupPots } from "./groupPot"
import { GroupShell } from "./GroupScreen"
import { rosterTags } from "./groupStore"
import { useGroup } from "./useGroup"

const sum = (rows: SettlementRow[]) => rows.reduce((total, r) => total + r.amount, 0n)

/**
 * Settle up: the viewer's own side first, then everyone's netted transfers. Paying is an ordinary
 * private transfer; the first payment proposes the round the ledger implies, so every device checks
 * the same plan. Once anyone has paid, the round's progress shows edge by edge.
 */
export function GroupSettleScreen() {
  const g = useGroup()
  const { group, groupId, ledger, nets, myTag, decimals, label } = g
  const back = useBack(groupRoute(groupId))
  const deps = usePaylinkDeps()
  const pot = useGroupPots([groupId]).get(groupId)
  const [busy, setBusy] = useState<string>()
  const [nudged, setNudged] = useState<Set<string>>(new Set())

  if (!group) {
    return (
      <GroupShell title="Settle up" onBack={back}>
        <span className="ww-pot-hint" style={{ marginTop: 24 }}>
          This group isn't on this device.
        </span>
      </GroupShell>
    )
  }

  const roster = rosterTags(group)
  const live = liveRound(group, myTag, ledger)
  const round = live && !live.refusal ? settlementRoundView(live.round, ledger.settled) : undefined
  let planEdges: Settlement[] = []
  try {
    planEdges = buildSettlementPlan({
      groupId,
      roster,
      expenses: ledger.expenses,
      settled: ledger.settled,
    }).edges
  } catch {
    planEdges = []
  }
  const order = (tag: string) => (tag === myTag ? -1 : roster.indexOf(tag))
  const rows = settlementRows(round?.edges ?? planEdges, decimals, myTag, label).sort(
    (a, b) => order(a.fromTag) - order(b.fromTag),
  )
  const toPay = rows.filter((r) => r.direction === "owe" && !r.paid)
  const paidByMe = rows.filter((r) => r.direction === "owe" && r.paid)
  const toReceive = rows.filter((r) => r.direction === "owed" && !r.paid)
  const paidCount = rows.filter((r) => r.paid).length
  const others = rows.filter((r) => r.direction !== "owe" && !r.paid)
  const owedToOthers = (nets ?? []).filter((n) => n.tag !== myTag && n.net > 0n)

  const run = async (key: string, context: string, fn: () => Promise<unknown>) => {
    setBusy(key)
    try {
      await fn()
      g.refresh()
    } catch (e) {
      showReportableError(e, context)
    } finally {
      setBusy(undefined)
    }
  }

  const pay = (row: SettlementRow) =>
    void run(`pay:${row.toTag}`, "group:settle-pay", async () => {
      if (!deps) throw new Error("wallet is still connecting")
      const roundId = round?.round ?? (await proposeSettlement(group, myTag, ledger)).round.round
      const payee = group.members.find((m) => m.tag === row.toTag)
      const { txHash } = await sendToContact(
        deps,
        {
          tag: row.toTag,
          senderTag: myTag,
          amountDisplay: formatUnits(row.amount, decimals),
          ...(payee?.address ? { expectedL2Address: payee.address } : {}),
          note: group.name ? `Settling ${group.name}` : "Settling up",
        },
        () => {},
      )
      await announceSettledEdge(group, myTag, {
        round: roundId,
        toTag: row.toTag,
        amount: row.amount,
        txHash,
      })
    })

  const nudge = (rowsToNudge: SettlementRow[]) =>
    void run(`nudge:${rowsToNudge.map((r) => r.fromTag).join(",")}`, "group:nudge", async () => {
      for (const row of rowsToNudge) {
        await sendNudge(group, myTag, row.fromTag, row.amount)
      }
      setNudged((prev) => new Set([...prev, ...rowsToNudge.map((r) => r.fromTag)]))
    })

  const roundCard = round && paidCount > 0 && (
    <div className="ww-group-card" style={{ marginTop: 16 }}>
      <div className="ww-pot-row">
        <b style={{ fontSize: 15 }}>This round</b>
        <b style={{ fontSize: 13 }}>
          {paidCount} of {rows.length} paid
        </b>
      </div>
      <ProgressBar percent={(paidCount * 100) / rows.length} />
      {rows.map((r) => (
        <div key={`${r.fromTag}-${r.toTag}`} className="ww-pot-row">
          <span className="ww-pot-row__lead">
            <Avatar tag={r.fromTag} />
            <span className="ww-pot-row__who">{r.line}</span>
          </span>
          <span className="ww-pot-row__status">
            <b
              data-tone={r.paid ? "green" : undefined}
              style={r.paid ? undefined : { color: "var(--text-secondary)", opacity: 0.7 }}
            >
              {r.paid ? "Paid" : "Waiting"}
            </b>
          </span>
        </div>
      ))}
    </div>
  )

  // The viewer has paid their side of a round: say so, and show who the round still waits on.
  if (paidByMe.length > 0 && toPay.length === 0) {
    return (
      <GroupShell title="Settle up" onBack={back} className="ww-group-fill">
        <span className="ww-group-done">
          <Icon name="check" size={36} strokeWidth={1.8} color="var(--accent-green)" />
        </span>
        <h2>
          {paidByMe.length === 1
            ? `You paid ${label(paidByMe[0]!.toTag)} ${money(paidByMe[0]!.amount, decimals, {
                cents: true,
              })}`
            : `You paid ${money(sum(paidByMe), decimals, { cents: true })}`}
        </h2>
        <span className="ww-pot-hint" style={{ textAlign: "center", fontSize: 13, marginTop: 8 }}>
          Your side of the {group.name ?? "group"} tab is clear.
        </span>
        {roundCard}
        <div style={{ marginTop: "auto", paddingTop: 24 }}>
          <PrimaryGradientButton title="Back to the group" onClick={back} />
        </div>
      </GroupShell>
    )
  }

  return (
    <GroupShell title="Settle up" onBack={back}>
      <div className="ww-group-card" style={{ marginTop: 16 }}>
        <div className="ww-pot-hero ww-group-hero">
          {toPay.length > 0 ? (
            <>
              <span className="ww-pot-hero__label">You owe</span>
              <span className="ww-pot-hero__amount" data-tone="warn">
                {money(sum(toPay), decimals, { cents: true })}
              </span>
              <span className="ww-pot-hero__sub">
                {oweLine(toPay, ledger.expenses, myTag, label)}
              </span>
            </>
          ) : toReceive.length > 0 ? (
            <>
              <span className="ww-pot-hero__label">You're owed</span>
              <span className="ww-pot-hero__amount" data-tone="green">
                {money(sum(toReceive), decimals, { cents: true })}
              </span>
            </>
          ) : (
            <span className="ww-pot-hero__amount" data-tone="green" style={{ fontSize: 24 }}>
              {rows.length > 0 ? "Your side is clear" : "Everyone is square"}
            </span>
          )}
        </div>
        {toPay.map((r) => (
          <PrimaryGradientButton
            key={r.toTag}
            title={
              busy === `pay:${r.toTag}`
                ? "Paying…"
                : `Pay ${label(r.toTag)} ${money(r.amount, decimals)}`
            }
            isDisabled={!!busy || !deps}
            onClick={() => pay(r)}
          />
        ))}
        {toPay.length === 0 && toReceive.length > 0 && (
          <PrimaryGradientButton
            title={toReceive.every((r) => nudged.has(r.fromTag)) ? "Nudged" : "Nudge everyone"}
            isDisabled={!!busy || toReceive.every((r) => nudged.has(r.fromTag))}
            onClick={() => nudge(toReceive.filter((r) => !nudged.has(r.fromTag)))}
          />
        )}
      </div>

      {live?.refusal !== undefined && (
        <span className="ww-pot-hint" data-tone="pink" style={{ display: "block", marginTop: 16 }}>
          {label(live.round.proposedBy)} proposed a settle up that doesn't match this group's costs:{" "}
          {live.refusal}. Nothing has been accepted.
        </span>
      )}

      {roundCard}

      {rows.length > 0 && (
        <>
          <div className="ww-group-head">
            <span className="ww-pot-eyebrow">Everyone</span>
            <span className="zkm-btn-reset ww-pot-member" style={{ color: "var(--text-primary)" }}>
              Fewest payments
            </span>
          </div>
          <div className="ww-group-stack">
            {others.map((r) => {
              const what = owedFor(ledger.expenses, r.toTag, r.fromTag)
              return (
                <div key={`${r.fromTag}-${r.toTag}`} className="ww-group-row">
                  <Avatar tag={r.fromTag} />
                  <span className="ww-links__text">
                    <span>
                      {label(r.fromTag)} owes {r.toTag === myTag ? "you" : label(r.toTag)}{" "}
                      <b>{money(r.amount, decimals)}</b>
                    </span>
                    {what && <span className="ww-links__sub">{what}</span>}
                  </span>
                  <button
                    type="button"
                    className="zkm-btn-reset zkm-pressable ww-pot-pill"
                    disabled={!!busy || nudged.has(r.fromTag)}
                    onClick={() => nudge([r])}
                  >
                    {nudged.has(r.fromTag) ? "Nudged" : "Nudge"}
                  </button>
                </div>
              )
            })}
            {owedToOthers.map((n) => {
              const paid = ledger.expenses
                .filter((e) => e.payerTag === n.tag)
                .map((e) => inSentence(e.description))
              return (
                <div key={n.tag} className="ww-group-row">
                  <Avatar tag={n.tag} />
                  <span className="ww-links__text">
                    <span>
                      {label(n.tag)} is owed <b data-tone="green">{money(n.net, decimals)}</b>
                    </span>
                    {paid.length > 0 && (
                      <span className="ww-links__sub">
                        Paid for {paid.slice(0, 2).join(" and ")}
                      </span>
                    )}
                  </span>
                </div>
              )
            })}
          </div>
          {pot && !pot.ended && (
            <div className="ww-group-card ww-group-note" style={{ marginTop: 16 }}>
              <b>Waiting for the {potTitle(pot.name)}?</b>
              <p>Leave it open. When the pot pays out, debts come off everyone's share first.</p>
            </div>
          )}
        </>
      )}
    </GroupShell>
  )
}
