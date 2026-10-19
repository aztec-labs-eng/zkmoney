import { useId, useState } from "react"
import { expenseShares, type GroupSplitKind } from "@obsidion/front-core"
import { Icon, PrimaryGradientButton, ScreenNavBar, TextField } from "@obsidion/web-ds"
import { decimalInput } from "../../ui/format"
import { Modal } from "../../ui/Modal"
import { money } from "./balanceRows"
import { carryOver, filledAmounts, partsInCents } from "./costSplit"
import { composeExpense, exactRemainder, type UnsignedExpense } from "./expenseForm"
import { Avatar } from "./GroupFeedItem"

const SPLIT_LABEL: Record<GroupSplitKind, string> = {
  equal: "Equal",
  exact: "Amounts",
  shares: "Shares",
}

const SPLIT_KINDS: GroupSplitKind[] = ["equal", "exact", "shares"]

/**
 * Record one real-world cost, over the group it belongs to. Every split opens filled in and the
 * amounts follow each change. The id and timestamp the entry is signed over are minted on mount, so
 * they survive every keystroke and a fresh open starts a fresh entry.
 */
export function AddCostModal({
  groupId,
  roster,
  myTag,
  decimals,
  label,
  busy,
  onAdd,
  onClose,
}: {
  groupId: string
  /** Roster tags, in roster order. */
  roster: string[]
  myTag: string
  decimals: number
  label: (tag: string) => string
  busy: boolean
  onAdd: (expense: UnsignedExpense) => void
  onClose: () => void
}) {
  const payerId = useId()
  const [payerTag, setPayerTag] = useState(myTag)
  const [description, setDescription] = useState("")
  const [amount, setAmount] = useState("")
  const [between, setBetween] = useState(roster)
  const [splitKind, setSplitKind] = useState<GroupSplitKind>("equal")
  /** Shares as typed; a member with none has one. */
  const [shares, setShares] = useState<Record<string, string>>({})
  /** Amounts as typed; everyone else shares what is left. */
  const [typed, setTyped] = useState<Record<string, string>>({})
  const [draft] = useState(() => ({ id: crypto.randomUUID(), recordedAt: Date.now() }))

  const weights =
    splitKind === "exact"
      ? filledAmounts(amount, between, typed)
      : splitKind === "shares"
      ? Object.fromEntries(between.map((tag) => [tag, shares[tag] ?? "1"]))
      : {}
  const input = {
    groupId,
    payerTag,
    description,
    amount,
    between,
    splitKind,
    weights,
    recordedBy: myTag,
    decimals,
  }
  const composed = composeExpense(input, draft)
  // Each part as it will be signed, shown before there is anything to call the cost.
  const preview = composeExpense({ ...input, description: description || "-" }, draft)
  let parts: Map<string, bigint> | undefined
  try {
    parts = preview.expense && expenseShares({ ...preview.expense, signature: "" })
  } catch {
    parts = undefined
  }
  const remainder =
    splitKind === "exact" ? exactRemainder(amount, weights, between, decimals) : undefined

  const who = (tag: string) => (tag === myTag ? "You" : label(tag))
  const toggleBetween = (tag: string) =>
    setBetween(
      between.includes(tag)
        ? between.filter((t) => t !== tag)
        : roster.filter((t) => between.includes(t) || t === tag),
    )
  const switchKind = (to: GroupSplitKind) => {
    if (to === splitKind) return
    const next = carryOver(to, amount, between, partsInCents(amount, between, splitKind, weights))
    setShares(next.weights)
    setTyped(next.typed)
    setSplitKind(to)
  }
  const typeAmount = (tag: string, text: string) =>
    setTyped((prev) => {
      const { [tag]: _, ...rest } = prev
      return text.trim() === "" ? rest : { ...prev, [tag]: decimalInput(text) }
    })

  return (
    <Modal variant="bare" className="ww-pay" label="Add a cost" onClose={onClose}>
      <ScreenNavBar title="Add a cost" leadingIcon="back" onLeading={onClose} />
      <div className="ww-pay__form ww-group-form">
        <input
          className="ww-pot-hero__input"
          aria-label="Amount"
          placeholder="$0"
          inputMode="decimal"
          value={amount ? `$${amount}` : ""}
          onChange={(e) => {
            const next = decimalInput(e.target.value.replace(/^\$/, ""))
            if (!/\.\d{3,}$/.test(next)) setAmount(next)
          }}
        />
        <TextField
          label="What for"
          placeholder="Dinner"
          value={description}
          // Sanitized on submit (`composeExpense`); trimming per keystroke would eat the space just typed.
          onChange={setDescription}
        />
        <div className="zkm-field">
          <label className="zkm-field__label" htmlFor={payerId}>
            Paid by
          </label>
          <div className="zkm-field__box">
            <Avatar tag={payerTag} size={24} />
            <select
              id={payerId}
              className="zkm-field__input"
              aria-label="Paid by"
              value={payerTag}
              onChange={(e) => setPayerTag(e.target.value)}
            >
              {roster.map((tag) => (
                <option key={tag} value={tag}>
                  {who(tag)}
                </option>
              ))}
            </select>
            <Icon name="chevron-down" size={14} color="var(--text-secondary)" />
          </div>
        </div>
        <div className="ww-seg" role="group" aria-label="Split">
          {SPLIT_KINDS.map((kind) => (
            <button
              key={kind}
              type="button"
              className="zkm-btn-reset ww-seg__option"
              data-selected={splitKind === kind || undefined}
              aria-pressed={splitKind === kind}
              onClick={() => switchKind(kind)}
            >
              {SPLIT_LABEL[kind]}
            </button>
          ))}
        </div>
        <div className="ww-group-stack">
          {roster.map((tag) => {
            const included = between.includes(tag)
            const part = parts?.get(tag)
            return (
              <div key={tag} className="ww-group-row" style={{ opacity: included ? 1 : 0.45 }}>
                <button
                  type="button"
                  className="zkm-btn-reset zkm-pressable ww-pot-row__lead"
                  aria-pressed={included}
                  aria-label={`${included ? "Leave out" : "Include"} ${who(tag)}`}
                  onClick={() => toggleBetween(tag)}
                  style={{ flex: 1, textAlign: "left" }}
                >
                  <Avatar tag={tag} />
                  <span>{who(tag)}</span>
                </button>
                {included && splitKind === "exact" && (
                  <div className="ww-pot-row__field">
                    <TextField
                      placeholder="0.00"
                      inputMode="decimal"
                      value={weights[tag] ?? ""}
                      onChange={(next: string) => typeAmount(tag, next)}
                    />
                  </div>
                )}
                {included && splitKind === "shares" && (
                  <div className="ww-group-shares">
                    <TextField
                      placeholder="1"
                      inputMode="numeric"
                      value={shares[tag] ?? "1"}
                      onChange={(next: string) => setShares((prev) => ({ ...prev, [tag]: next }))}
                    />
                  </div>
                )}
                {included && splitKind !== "exact" && (
                  <b className="ww-pot-row__amount">{money(part ?? 0n, decimals)}</b>
                )}
              </div>
            )
          })}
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
        </div>
        {composed.problem && description !== "" && (
          <span className="ww-pot-hint" data-tone="pink">
            {composed.problem}
          </span>
        )}
        <PrimaryGradientButton
          title={busy ? "Adding…" : "Add to the tab"}
          isDisabled={busy || !composed.expense}
          onClick={() => composed.expense && onAdd(composed.expense)}
        />
      </div>
    </Modal>
  )
}
