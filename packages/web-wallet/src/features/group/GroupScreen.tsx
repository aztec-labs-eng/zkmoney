import { useCallback, useEffect, useMemo, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { formatUnits } from "viem"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import {
  expenseShares,
  getActiveNetworkId,
  groupNets,
  RequestStorage,
  resolveAssetConstants,
  useContactsDirectory,
  type GroupExpense,
  type GroupLedgerView,
  type MemberNet,
} from "@obsidion/front-core"
import { Card, PrimaryGradientButton, ScreenNavBar } from "@obsidion/web-ds"
import { showReportableError } from "../../errors/errorModal"
import { getConfig } from "../../config/env"
import { getRequestBroadcaster } from "../../platform/xmtp/xmtpLifecycle"
import { useBack } from "../../ui/hooks"
import { sendToContact } from "../contacts/contactPay"
import { resolveXmtpAddress } from "../contacts/requestActions"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { usePaylinkDeps } from "../paylink/usePaylinkDeps"
import { inviteRowState, useInviteResend, type InviteDelivery } from "../paylink/inviteResend"
import { AddCostModal } from "./AddCostModal"
import { balanceRows, expenseShareLine, heroPosition, money, settlementRows } from "./balanceRows"
import type { UnsignedExpense } from "./expenseForm"
import {
  addExpense,
  announceSettledEdge,
  ledgerStore,
  liveRound,
  proposeSettlement,
  voidExpense,
} from "./groupActions"
import { parseGroupManifest } from "./groupManifest"
import { loadGroup, memberLabel, normalizeTag, rememberGroup, type GroupRecord } from "./groupStore"
import { groupXmtpDeps, sendGroupInvites, unverifiableMembers } from "./groupInvites"
import { syncGroupsFromRequests } from "./groupSync"
import { accountLocalStorage } from "../../platform/storage/accountLocalStorage"

type Busy = "add" | "void" | "settle" | "pay" | undefined

// Report contexts stay literal here: zkmoney-api exports only a static vocabulary.
const REPORT_CONTEXT: Record<Exclude<Busy, undefined>, string> = {
  add: "group:add-expense",
  void: "group:void-expense",
  settle: "group:settle-propose",
  pay: "group:settle-pay",
}

/** What happened, and what it means: the two things a group is read for. */
type Tab = "costs" | "balances"

const emptyLedger = (): GroupLedgerView => ({
  expenses: [],
  voided: [],
  voids: [],
  rounds: [],
  settled: [],
  malformed: 0,
})

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`

/**
 * One group: where the viewer stands, the settle-up when there is one, and behind a tab either the
 * history of what was paid or what it nets out to. Nothing here is on chain — the ledger is
 * replicated per device and every entry carries its recorder's signature — until the Pay action,
 * which is an ordinary private transfer.
 *
 * The route's fragment is either a group id or a roster announcement. Opening an announcement is
 * what materialises the group on a device that has not seen it yet.
 */
export function GroupScreen() {
  const navigate = useNavigate()
  const back = useBack("/pots")
  const fragment = useLocation().hash.replace(/^#/, "")
  const deps = usePaylinkDeps()
  const decimals = tokenDecimalsForNetwork(getConfig().network)
  const { contacts } = useContactsDirectory()
  const myTag = normalizeTag(loadWalletIdentity()?.handle ?? "")

  // An announcement fragment names the group and its roster; a bare id names one already held.
  const groupId = useMemo(() => {
    const manifest = parseGroupManifest(fragment)
    if (!manifest) return fragment
    rememberGroup(accountLocalStorage, {
      groupId: manifest.groupId,
      ...(manifest.name ? { name: manifest.name } : {}),
      members: manifest.members,
      role: "joined",
    })
    return manifest.groupId
  }, [fragment])

  const [group, setGroup] = useState<GroupRecord | null>(() => loadGroup(accountLocalStorage, groupId))
  const [ledger, setLedger] = useState<GroupLedgerView>(emptyLedger)
  const [busy, setBusy] = useState<Busy>()
  const [tab, setTab] = useState<Tab>("costs")
  const [adding, setAdding] = useState(false)
  // tag → what this member's last resend reported. Absent until one is tried: the original invite
  // went out from the create screen, and its outcome does not survive to here.
  const [inviteOutcomes, setInviteOutcomes] = useState<Record<string, InviteDelivery>>({})
  const resend = useInviteResend()

  const readLedger = useCallback(() => {
    void ledgerStore()
      .list(groupId)
      .then(setLedger)
      .catch(() => setLedger(emptyLedger()))
  }, [groupId])

  useEffect(() => {
    readLedger()
    return ledgerStore().subscribe((id) => {
      if (id === groupId.toLowerCase()) readLedger()
    })
  }, [groupId, readLedger])

  // The roster arrives on the invite rail, so a member's signing key can land after this screen is
  // already open. Re-read the group whenever a request row changes.
  useEffect(() => {
    const sync = () =>
      void RequestStorage.get()
        .list()
        .then((rows) => {
          syncGroupsFromRequests(accountLocalStorage, rows)
          setGroup(loadGroup(accountLocalStorage, groupId))
        })
        .catch(() => {})
    sync()
    return RequestStorage.get().subscribe(sync)
  }, [groupId])

  if (!getConfig().splitLinksEnabled) {
    return (
      <Shell title="Group" onBack={back}>
        <span className="ww-pot-hint" style={{ marginTop: 24 }}>
          Groups aren't enabled in this build.
        </span>
      </Shell>
    )
  }
  if (!group) {
    return (
      <Shell title="Group" onBack={back}>
        <span className="ww-pot-hint" style={{ marginTop: 24 }}>
          This group isn't on this device. Open the invite your group sent you.
        </span>
      </Shell>
    )
  }

  const title = group.name ?? "Group"
  const roster = group.members.map((m) => m.tag)
  const label = (tag: string) => {
    const member = group.members.find((m) => m.tag === tag)
    const contact = contacts.find((c) => c.tag?.toLowerCase() === tag)
    return contact?.name ?? memberLabel(member, tag)
  }

  // Nets sum to zero by construction. A throw means the ledger and the roster disagree, which is
  // worth saying out loud — the alternative is a plausible-looking set of wrong balances.
  let nets: MemberNet[] | undefined
  let netsError: string | undefined
  try {
    nets = groupNets(ledger.expenses, roster, ledger.settled)
  } catch (e) {
    netsError = e instanceof Error ? e.message : String(e)
  }

  const run = async (kind: Exclude<Busy, undefined>, fn: () => Promise<unknown>) => {
    setBusy(kind)
    try {
      await fn()
      readLedger()
    } catch (e) {
      showReportableError(e, REPORT_CONTEXT[kind])
    } finally {
      setBusy(undefined)
    }
  }

  const round = liveRound(group, myTag, ledger)
  const missingKeys = unverifiableMembers(group).filter((tag) => tag !== myTag)
  const hero = heroPosition(nets, decimals, myTag)
  const spent = ledger.expenses.reduce((sum, e) => sum + e.amount, 0n)
  const square = !!nets && nets.every((n) => n.net === 0n)

  /** Re-announce one member's existing invitation. `addIfAbsent` keeps the row single. */
  const resendInvite = async (tag: string) => {
    const xmtp = groupXmtpDeps({
      tokenAddress: deps?.tokenService?.tokenAddress?.toString(),
      requesterTag: loadWalletIdentity()?.handle,
      networkId: getActiveNetworkId(),
      token: resolveAssetConstants(getConfig().network).DAI,
      broadcaster: getRequestBroadcaster(),
      resolveXmtpAddress,
      store: RequestStorage.get(),
      origin: location.origin,
    })
    if (!xmtp) {
      setInviteOutcomes((prev) => ({ ...prev, [tag]: { delivered: false, reason: "failed" } }))
      return
    }
    const [outcome] = await sendGroupInvites(group, xmtp, [tag])
    if (outcome) {
      setInviteOutcomes((prev) => ({
        ...prev,
        [tag]: {
          delivered: outcome.delivered,
          ...(outcome.reason ? { reason: outcome.reason } : {}),
        },
      }))
    }
  }

  const payEdge = (edge: { toTag: string; amount: bigint }, roundId: string) =>
    run(
      "pay",
      async () => {
        if (!deps) throw new Error("wallet is still connecting")
        const payee = group.members.find((m) => m.tag === edge.toTag)
        const { txHash } = await sendToContact(
          deps,
          {
            tag: edge.toTag,
            senderTag: myTag,
            amountDisplay: formatUnits(edge.amount, decimals),
            ...(payee?.address ? { expectedL2Address: payee.address } : {}),
            note: group.name ? `Settling ${group.name}` : "Settling up",
          },
          () => {},
        )
        await announceSettledEdge(group, myTag, {
          round: roundId,
          toTag: edge.toTag,
          amount: edge.amount,
          txHash,
        })
      },
    )

  const add = (expense: UnsignedExpense) =>
    void run(
      "add",
      async () => {
        await addExpense(group, myTag, expense)
        setAdding(false)
      },
    )

  return (
    <Shell title={title} subtitle={plural(group.members.length, "member")} onBack={back}>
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
          {ledger.expenses.length === 0
            ? "Nothing added yet"
            : `${money(spent, decimals)} across ${plural(ledger.expenses.length, "cost")}`}
        </span>
      </div>

      {missingKeys.length > 0 && (
        <Card radius={16} padding={16} style={{ marginTop: 16 }}>
          <span className="ww-pot-hint" style={{ display: "block" }}>
            Waiting on {plural(missingKeys.length, "member")} to join. Nothing they add counts until
            they do.
          </span>
          <div className="ww-pay__summary" style={{ marginTop: 12 }}>
            {missingKeys.map((tag) => {
              const row = inviteRowState({
                joined: false,
                joinLabel: "Invited",
                delivery: inviteOutcomes[tag],
                resend: resend.stateFor(tag),
              })
              return (
                <div key={tag} className="ww-pot-row">
                  <span className="ww-pot-row__who">{label(tag)}</span>
                  <span className="ww-pot-row__status">
                    <span data-tone={row.tone}>{row.label}</span>
                    <button
                      type="button"
                      className="zkm-btn-reset zkm-pressable ww-pot-row__action"
                      disabled={row.resendDisabled}
                      onClick={() => void resend.run(tag, () => resendInvite(tag))}
                    >
                      {row.resendLabel}
                    </button>
                  </span>
                </div>
              )
            })}
          </div>
        </Card>
      )}

      {netsError && (
        <Card radius={16} padding={16} style={{ marginTop: 16 }}>
          <span className="ww-pot-hint" data-tone="pink">
            These balances don't add up: {netsError}. Ask whoever added the last cost to check the
            group.
          </span>
        </Card>
      )}

      {round && (
        <Card radius={16} padding={16} style={{ marginTop: 16 }}>
          <div className="ww-pot-label">
            <span className="zkm-field__label">Settle up</span>
          </div>
          {round.refusal !== undefined ? (
            <span className="ww-pot-hint" data-tone="pink">
              @{round.round.proposedBy} proposed a settle up that doesn't match this group's costs:{" "}
              {round.refusal}. Nothing has been accepted. Ask them to start it again.
            </span>
          ) : round.edges.length === 0 ? (
            <span className="ww-pot-hint">Nothing for you in this round.</span>
          ) : (
            <>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {settlementRows(round.edges, decimals, myTag, label).map((row) => (
                  <div key={`${row.fromTag}-${row.toTag}`} className="ww-pot-row">
                    <span className="ww-pot-row__who">{row.text}</span>
                    <span className="ww-pot-row__status">
                      {row.paid ? (
                        <span data-tone="green">Paid</span>
                      ) : row.direction === "owe" ? (
                        <button
                          type="button"
                          className="zkm-btn-reset zkm-pressable ww-pot-row__action"
                          disabled={!!busy || !deps}
                          onClick={() =>
                            void payEdge(
                              { toTag: row.toTag, amount: row.amount },
                              round.round.round,
                            )
                          }
                        >
                          {busy === "pay" ? "Paying…" : "Pay"}
                        </button>
                      ) : (
                        <span>Waiting</span>
                      )}
                    </span>
                  </div>
                ))}
              </div>
              <span className="ww-pot-hint" style={{ display: "block", marginTop: 8 }}>
                Each payment is an ordinary private transfer. Everyone sees it land.
              </span>
            </>
          )}
        </Card>
      )}

      <div className="ww-links__actions" style={{ marginTop: 16 }}>
        <PrimaryGradientButton
          title="Add a cost"
          isDisabled={!!busy}
          onClick={() => setAdding(true)}
        />
        {!round && !square && !!nets && (
          <PrimaryGradientButton
            title={busy === "settle" ? "Working it out…" : "Settle up"}
            buttonStyle="dark"
            isDisabled={!!busy}
            onClick={() =>
              void run(
                "settle",
                () => proposeSettlement(group, myTag, ledger),
              )
            }
          />
        )}
      </div>
      {!round && nets && (
        <span className="ww-pot-hint" style={{ display: "block", marginTop: 8 }}>
          {square
            ? "Everyone is square. Nothing to settle."
            : "Nets everyone down to the fewest transfers, then each person pays their part."}
        </span>
      )}

      <Card radius={16} padding={16} style={{ marginTop: 16 }}>
        <div className="ww-seg" role="group" aria-label="What to show">
          {(["costs", "balances"] as Tab[]).map((option) => (
            <button
              key={option}
              type="button"
              className="zkm-btn-reset ww-seg__option"
              data-selected={tab === option || undefined}
              aria-pressed={tab === option}
              onClick={() => setTab(option)}
            >
              {option === "costs" ? "Costs" : "Balances"}
            </button>
          ))}
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 14, marginTop: 16 }}>
          {tab === "costs" ? (
            ledger.expenses.length === 0 ? (
              <span className="ww-pot-hint">
                Nothing yet. Add the first thing someone paid for.
              </span>
            ) : (
              [...ledger.expenses]
                .reverse()
                .map((expense) => (
                  <ExpenseRow
                    key={expense.id}
                    expense={expense}
                    decimals={decimals}
                    myTag={myTag}
                    label={label}
                    busy={!!busy}
                    onVoid={() =>
                      void run(
                        "void",
                        () => voidExpense(group, myTag, expense),
                      )
                    }
                  />
                ))
            )
          ) : nets ? (
            balanceRows(nets, decimals, myTag, label).map((row) => (
              <div key={row.tag} className="ww-pot-row">
                <span className="ww-pot-row__who">{row.label}</span>
                <span className="ww-pot-row__status">
                  <span data-tone={row.tone}>{row.detail}</span>
                </span>
              </div>
            ))
          ) : (
            <span className="ww-pot-hint">Nothing to show until the costs add up.</span>
          )}
        </div>
      </Card>

      <div style={{ marginTop: 16 }}>
        <PrimaryGradientButton
          title="Done"
          buttonStyle="dark"
          onClick={() => navigate("/pots", { replace: true })}
        />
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
    </Shell>
  )
}

/** One cost: what it was for, who paid, this member's own share, and the total. */
function ExpenseRow({
  expense,
  decimals,
  myTag,
  label,
  busy,
  onVoid,
}: {
  expense: GroupExpense
  decimals: number
  myTag: string
  label: (tag: string) => string
  busy: boolean
  onVoid: () => void
}) {
  let share: bigint | undefined
  try {
    share = expenseShares(expense).get(myTag)
  } catch {
    share = undefined
  }
  const payer = normalizeTag(expense.payerTag)
  const mine = normalizeTag(expense.recordedBy) === myTag
  return (
    <div className="ww-links__row">
      <span className="ww-links__text">
        <span className="ww-links__title">{expense.description}</span>
        <span className="ww-links__sub">
          {payer === myTag ? "You paid" : `${label(payer)} paid`} ·{" "}
          {expenseShareLine(share, decimals, payer === myTag)}
        </span>
      </span>
      <span className="ww-pot-row__status">
        <span className="ww-links__title">{money(expense.amount, decimals)}</span>
        {mine && (
          <button
            type="button"
            className="zkm-btn-reset zkm-pressable ww-pot-row__action"
            aria-label={`Remove ${expense.description}`}
            disabled={busy}
            onClick={onVoid}
          >
            Remove
          </button>
        )}
      </span>
    </div>
  )
}

function Shell({
  title,
  subtitle,
  onBack,
  children,
}: {
  title: string
  subtitle?: string
  onBack: () => void
  children: React.ReactNode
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
