import { useState } from "react"
import { formatUnits } from "viem"
import { buildSettlementPlan, settlementRoundView, type Settlement } from "@obsidion/front-core"
import { Card, PrimaryGradientButton } from "@obsidion/web-ds"
import { showReportableError } from "../../errors/errorModal"
import { useBack } from "../../ui/hooks"
import { sendToContact } from "../contacts/contactPay"
import { usePaylinkDeps } from "../paylink/usePaylinkDeps"
import { money, owedFor, settlementRows, type SettlementRow } from "./balanceRows"
import { announceSettledEdge, liveRound, proposeSettlement, sendNudge } from "./groupActions"
import { groupRoute } from "./groupManifest"
import { ProgressBar } from "./groupPot"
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
  const { group, groupId, ledger, myTag, decimals, label } = g
  const back = useBack(groupRoute(groupId))
  const deps = usePaylinkDeps()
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

  const live = liveRound(group, myTag, ledger)
  const round = live && !live.refusal ? settlementRoundView(live.round, ledger.settled) : undefined
  let planEdges: Settlement[] = []
  try {
    planEdges = buildSettlementPlan({
      groupId,
      roster: rosterTags(group),
      expenses: ledger.expenses,
      settled: ledger.settled,
    }).edges
  } catch {
    planEdges = []
  }
  const rows = settlementRows(round?.edges ?? planEdges, decimals, myTag, label)
  const toPay = rows.filter((r) => r.direction === "owe" && !r.paid)
  const toReceive = rows.filter((r) => r.direction === "owed" && !r.paid)
  const paidCount = rows.filter((r) => r.paid).length
  const who = (tag: string) => (tag === myTag ? "you" : label(tag))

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

  return (
    <GroupShell title="Settle up" onBack={back}>
      <Card radius={16} padding={16} style={{ marginTop: 16 }}>
        <div className="ww-pot-hero" style={{ paddingTop: 0 }}>
          {toPay.length > 0 ? (
            <>
              <span className="ww-pot-hero__label">You owe</span>
              <span className="ww-pot-hero__amount" data-tone="warn">
                {money(sum(toPay), decimals)}
              </span>
              <span className="ww-pot-hero__sub">
                {toPay
                  .map((r) => {
                    const what = owedFor(ledger.expenses, r.toTag, myTag)
                    return `to ${who(r.toTag)}${what ? ` for ${what}` : ""}`
                  })
                  .join(" · ")}
              </span>
            </>
          ) : toReceive.length > 0 ? (
            <>
              <span className="ww-pot-hero__label">You're owed</span>
              <span className="ww-pot-hero__amount" data-tone="green">
                {money(sum(toReceive), decimals)}
              </span>
            </>
          ) : (
            <span className="ww-pot-hero__amount" data-tone="green" style={{ fontSize: 24 }}>
              {rows.length > 0 ? "Your side is clear" : "Everyone is square"}
            </span>
          )}
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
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
      </Card>

      {live?.refusal !== undefined && (
        <span className="ww-pot-hint" data-tone="pink" style={{ display: "block", marginTop: 16 }}>
          {label(live.round.proposedBy)} proposed a settle up that doesn't match this group's costs:{" "}
          {live.refusal}. Nothing has been accepted.
        </span>
      )}

      {round && paidCount > 0 && (
        <Card radius={16} padding={16} style={{ marginTop: 16 }}>
          <div className="ww-pot-label">
            <span className="zkm-field__label">This round</span>
            <span className="ww-pot-label__count">
              {paidCount} of {rows.length} paid
            </span>
          </div>
          <ProgressBar percent={(paidCount * 100) / rows.length} />
          <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 12 }}>
            {rows.map((r) => (
              <div key={`${r.fromTag}-${r.toTag}`} className="ww-pot-row">
                <span className="ww-pot-row__who">{r.line}</span>
                <span className="ww-pot-row__status">
                  <span data-tone={r.paid ? "green" : undefined}>
                    {r.paid ? "Paid" : "Waiting"}
                  </span>
                </span>
              </div>
            ))}
          </div>
        </Card>
      )}

      {rows.length > 0 && (
        <>
          <div className="ww-pot-label" style={{ marginTop: 24 }}>
            <span className="zkm-field__label">Everyone</span>
            <span className="ww-bubble__pill">Fewest payments</span>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {rows
              .filter((r) => !r.paid)
              .map((r) => (
                <div key={`${r.fromTag}-${r.toTag}`} className="ww-pot-row">
                  <span className="ww-pot-row__who">{r.text}</span>
                  {r.direction !== "owe" && (
                    <button
                      type="button"
                      className="zkm-btn-reset zkm-pressable ww-pot-row__action"
                      disabled={!!busy || nudged.has(r.fromTag)}
                      onClick={() => nudge([r])}
                    >
                      {nudged.has(r.fromTag) ? "Nudged" : "Nudge"}
                    </button>
                  )}
                </div>
              ))}
          </div>
        </>
      )}
    </GroupShell>
  )
}
