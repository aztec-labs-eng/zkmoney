import { useCallback, useEffect, useMemo, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { formatUnits } from "viem"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import {
  expenseShares,
  groupNets,
  RequestStorage,
  sanitizeExpenseDescription,
  useContactsDirectory,
  type GroupExpense,
  type GroupLedgerView,
  type GroupSplitKind,
  type MemberNet,
} from "@obsidion/front-core"
import { Card, PrimaryGradientButton, ScreenNavBar, TextField } from "@obsidion/web-ds"
import { showReportableError } from "../../errors/errorModal"
import { getConfig } from "../../config/env"
import { useBack } from "../../ui/hooks"
import { sendToContact } from "../contacts/contactPay"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { usePaylinkDeps } from "../paylink/usePaylinkDeps"
import { balanceRows, expenseShareLine, money, myBalanceLine, settlementRows } from "./balanceRows"
import { composeExpense, exactRemainder, type ExpenseFormInput } from "./expenseForm"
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
import { unverifiableMembers } from "./groupInvites"
import { syncGroupsFromRequests } from "./groupSync"

type Busy = "add" | "void" | "settle" | "pay" | undefined

const SPLIT_LABEL: Record<GroupSplitKind, string> = {
  equal: "Equally",
  shares: "By shares",
  exact: "Exact amounts",
}

const emptyLedger = (): GroupLedgerView => ({
  expenses: [],
  voided: [],
  voids: [],
  rounds: [],
  settled: [],
  malformed: 0,
})

/**
 * One group: what everyone has paid for, who is up and who is down, and the one settle-up that
 * moves real money. Nothing here is on chain — the ledger is replicated per device and every entry
 * carries its recorder's signature — until the Pay action, which is an ordinary private transfer.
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
    rememberGroup(localStorage, {
      groupId: manifest.groupId,
      ...(manifest.name ? { name: manifest.name } : {}),
      members: manifest.members,
      role: "joined",
    })
    return manifest.groupId
  }, [fragment])

  const [group, setGroup] = useState<GroupRecord | null>(() => loadGroup(localStorage, groupId))
  const [ledger, setLedger] = useState<GroupLedgerView>(emptyLedger)
  const [busy, setBusy] = useState<Busy>()

  // Add-expense form.
  const [payer, setPayer] = useState<string>()
  const [description, setDescription] = useState("")
  const [amount, setAmount] = useState("")
  const [between, setBetween] = useState<string[]>()
  const [splitKind, setSplitKind] = useState<GroupSplitKind>("equal")
  const [weights, setWeights] = useState<Record<string, string>>({})
  // Minted once per composition: re-minting on every keystroke would orphan the entry the form is
  // describing, and the id and timestamp are both signed over.
  const [draft, setDraft] = useState(() => ({ id: crypto.randomUUID(), recordedAt: Date.now() }))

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
          syncGroupsFromRequests(localStorage, rows)
          setGroup(loadGroup(localStorage, groupId))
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

  const payerTag = payer ?? myTag
  const splitBetween = between ?? roster
  const formInput: ExpenseFormInput = {
    groupId,
    payerTag,
    description,
    amount,
    between: splitBetween,
    splitKind,
    weights,
    recordedBy: myTag,
    decimals,
  }
  const composed = composeExpense(formInput, draft)
  const remainder =
    splitKind === "exact" ? exactRemainder(amount, weights, splitBetween, decimals) : undefined

  const resetForm = () => {
    setDescription("")
    setAmount("")
    setWeights({})
    setBetween(undefined)
    setSplitKind("equal")
    setPayer(undefined)
    setDraft({ id: crypto.randomUUID(), recordedAt: Date.now() })
  }

  const run = async (kind: Busy, fn: () => Promise<unknown>, action: string) => {
    setBusy(kind)
    try {
      await fn()
      readLedger()
    } catch (e) {
      showReportableError(e, action)
    } finally {
      setBusy(undefined)
    }
  }

  const round = liveRound(group, myTag, ledger)
  const missingKeys = unverifiableMembers(group).filter((tag) => tag !== myTag)

  const toggleBetween = (tag: string) => {
    const next = splitBetween.includes(tag)
      ? splitBetween.filter((t) => t !== tag)
      : [...roster.filter((t) => splitBetween.includes(t) || t === tag)]
    setBetween(next)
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
      "group:settle-pay",
    )

  return (
    <Shell
      title={title}
      subtitle={nets ? myBalanceLine(nets, decimals, myTag) : undefined}
      onBack={back}
    >
      <div className="ww-pot-hero">
        <span className="ww-pot-hero__label">Everyone's costs so far</span>
        <span className="ww-pot-hero__amount">
          {money(
            ledger.expenses.reduce((sum, e) => sum + e.amount, 0n),
            decimals,
          )}
        </span>
        <span className="ww-pot-hero__sub">
          {group.members.length} members · {ledger.expenses.length}{" "}
          {ledger.expenses.length === 1 ? "entry" : "entries"}
        </span>
      </div>

      {netsError ? (
        <Card radius={16} padding={16} style={{ marginTop: 16 }}>
          <div className="ww-pot-label">
            <span className="zkm-field__label">Balances</span>
          </div>
          <span className="ww-pot-hint" data-tone="pink">
            These balances don't add up: {netsError}. Ask whoever added the last cost to check the
            group.
          </span>
        </Card>
      ) : (
        <Card radius={16} padding={16} style={{ marginTop: 16 }}>
          <div className="ww-pot-label">
            <span className="zkm-field__label">Balances</span>
          </div>
          {balanceRows(nets!, decimals, myTag, label).map((row) => (
            <div key={row.tag} className="ww-pot-row">
              <span className="ww-pot-row__who">{row.label}</span>
              <span className="ww-pot-row__status">
                <span data-tone={row.tone}>{row.detail}</span>
              </span>
            </div>
          ))}
          {missingKeys.length > 0 && (
            <span className="ww-pot-hint" style={{ display: "block", marginTop: 8 }}>
              Waiting on {missingKeys.map((t) => `@${t}`).join(", ")} to join. Nothing they add
              counts until they do.
            </span>
          )}
        </Card>
      )}

      <Card radius={16} padding={16} style={{ marginTop: 12 }}>
        <div className="ww-pot-label">
          <span className="zkm-field__label">Add what you paid for</span>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <TextField
            label="What was it for"
            placeholder="Dinner"
            value={description}
            onChange={(next: string) => setDescription(sanitizeExpenseDescription(next))}
          />
          <TextField
            label="Amount"
            placeholder="0.00"
            inputMode="decimal"
            value={amount}
            onChange={setAmount}
          />
          <div>
            <div className="ww-pot-label">
              <span className="zkm-field__label">Who paid</span>
            </div>
            <div className="ww-seg" role="group" aria-label="Who paid">
              {roster.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  className="zkm-btn-reset ww-seg__option"
                  data-selected={payerTag === tag || undefined}
                  aria-pressed={payerTag === tag}
                  onClick={() => setPayer(tag)}
                >
                  {tag === myTag ? "You" : label(tag)}
                </button>
              ))}
            </div>
          </div>
          <div>
            <div className="ww-pot-label">
              <span className="zkm-field__label">Split</span>
            </div>
            <div className="ww-seg" role="group" aria-label="Split">
              {(["equal", "shares", "exact"] as GroupSplitKind[]).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  className="zkm-btn-reset ww-seg__option"
                  data-selected={splitKind === kind || undefined}
                  aria-pressed={splitKind === kind}
                  onClick={() => setSplitKind(kind)}
                >
                  {SPLIT_LABEL[kind]}
                </button>
              ))}
            </div>
          </div>
          <div>
            <div className="ww-pot-label">
              <span className="zkm-field__label">Split between</span>
              <span className="ww-pot-label__count">{splitBetween.length}</span>
            </div>
            {roster.map((tag) => {
              const included = splitBetween.includes(tag)
              return (
                <div key={tag} className="ww-pot-row">
                  <button
                    type="button"
                    className="zkm-btn-reset zkm-pressable ww-pot-row__who"
                    aria-pressed={included}
                    onClick={() => toggleBetween(tag)}
                    style={{ textAlign: "left", opacity: included ? 1 : 0.45 }}
                  >
                    {tag === myTag ? "You" : label(tag)}
                  </button>
                  {included && splitKind !== "equal" && (
                    <div className="ww-pot-row__field">
                      <TextField
                        placeholder={splitKind === "shares" ? "1" : "0.00"}
                        inputMode={splitKind === "shares" ? "numeric" : "decimal"}
                        value={weights[tag] ?? ""}
                        onChange={(next: string) =>
                          setWeights((prev) => ({ ...prev, [tag]: next }))
                        }
                      />
                    </div>
                  )}
                </div>
              )
            })}
          </div>
          {remainder !== undefined && remainder !== 0n && (
            <div className="ww-pot-row">
              <span className="ww-pot-row__who ww-pot-muted">
                {remainder > 0n ? "Still to assign" : "Over the total"}
              </span>
              <span className="ww-pot-row__status">
                <span data-tone="pink">{money(remainder, decimals)}</span>
              </span>
            </div>
          )}
          {composed.problem && description !== "" && (
            <span className="ww-pot-hint" data-tone="pink">
              {composed.problem}
            </span>
          )}
          <PrimaryGradientButton
            title={busy === "add" ? "Adding…" : "Add cost"}
            isDisabled={!!busy || !composed.expense}
            onClick={() =>
              composed.expense &&
              void run(
                "add",
                async () => {
                  await addExpense(group, myTag, composed.expense!)
                  resetForm()
                },
                "group:add-expense",
              )
            }
          />
        </div>
      </Card>

      <Card radius={16} padding={16} style={{ marginTop: 12 }}>
        <div className="ww-pot-label">
          <span className="zkm-field__label">Costs</span>
          <span className="ww-pot-label__count">{ledger.expenses.length}</span>
        </div>
        {ledger.expenses.length === 0 ? (
          <span className="ww-pot-hint">Nothing yet. Add the first thing someone paid for.</span>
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
                  void run("void", () => voidExpense(group, myTag, expense), "group:void-expense")
                }
              />
            ))
        )}
      </Card>

      <Card radius={16} padding={16} style={{ marginTop: 12 }}>
        <div className="ww-pot-label">
          <span className="zkm-field__label">Settle up</span>
        </div>
        {round?.refusal ? (
          <span className="ww-pot-hint" data-tone="pink">
            @{round.round.proposedBy} proposed a settle up that doesn't match this group's costs:{" "}
            {round.refusal}. Nothing has been accepted. Ask them to start it again.
          </span>
        ) : round?.edges ? (
          <>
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
                        void payEdge({ toTag: row.toTag, amount: row.amount }, round.round.round)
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
            <span className="ww-pot-hint" style={{ display: "block", marginTop: 8 }}>
              Each payment is an ordinary private transfer. Everyone sees it land.
            </span>
          </>
        ) : nets && nets.every((n) => n.net === 0n) ? (
          <span className="ww-pot-hint">Everyone is square. Nothing to settle.</span>
        ) : (
          <>
            <span className="ww-pot-hint">
              Nets everyone down to the fewest transfers, then each person pays their part.
            </span>
            <div style={{ marginTop: 12 }}>
              <PrimaryGradientButton
                title={busy === "settle" ? "Working it out…" : "Settle up"}
                isDisabled={!!busy || !nets || !!netsError}
                onClick={() =>
                  void run(
                    "settle",
                    () => proposeSettlement(group, myTag, ledger),
                    "group:settle-propose",
                  )
                }
              />
            </div>
          </>
        )}
      </Card>

      <div style={{ marginTop: 16 }}>
        <PrimaryGradientButton
          title="Done"
          buttonStyle="dark"
          onClick={() => navigate("/pots", { replace: true })}
        />
      </div>
    </Shell>
  )
}

/** One cost: who paid, what for, the total, and this member's own share of it. */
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
    <div className="ww-pot-row">
      <span className="ww-pot-row__who">
        {payer === myTag ? "You" : label(payer)}{" "}
        <span className="ww-pot-muted">{expense.description}</span>
      </span>
      <span className="ww-pot-row__status">
        <span>{money(expense.amount, decimals)}</span>
        <span className="ww-pot-muted">{expenseShareLine(share, decimals, payer === myTag)}</span>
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
