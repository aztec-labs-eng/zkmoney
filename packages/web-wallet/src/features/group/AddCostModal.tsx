import { useState } from "react"
import { expenseShares, type GroupSplitKind } from "@obsidion/front-core"
import { Icon, PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import { Modal } from "../../ui/Modal"
import { PayModalChrome } from "../../ui/PayModalChrome"
import { money } from "./balanceRows"
import { composeExpense, exactRemainder, type UnsignedExpense } from "./expenseForm"

const SPLIT_LABEL: Record<GroupSplitKind, string> = {
  equal: "Equal",
  exact: "Amounts",
  shares: "Shares",
}

const SPLIT_KINDS: GroupSplitKind[] = ["equal", "exact", "shares"]

/**
 * Record one real-world cost, over the group it belongs to. The id and timestamp the entry is
 * signed over are minted on mount, so they survive every keystroke and a fresh open starts a
 * fresh entry.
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
  const [payerTag, setPayerTag] = useState(myTag)
  const [description, setDescription] = useState("")
  const [amount, setAmount] = useState("")
  const [between, setBetween] = useState(roster)
  const [splitKind, setSplitKind] = useState<GroupSplitKind>("equal")
  const [weights, setWeights] = useState<Record<string, string>>({})
  const [draft] = useState(() => ({ id: crypto.randomUUID(), recordedAt: Date.now() }))

  const composed = composeExpense(
    {
      groupId,
      payerTag,
      description,
      amount,
      between,
      splitKind,
      weights,
      recordedBy: myTag,
      decimals,
    },
    draft,
  )
  const remainder =
    splitKind === "exact" ? exactRemainder(amount, weights, between, decimals) : undefined
  let shares: Map<string, bigint> | undefined
  try {
    shares = composed.expense && expenseShares({ ...composed.expense, signature: "" })
  } catch {
    shares = undefined
  }

  const who = (tag: string) => (tag === myTag ? "You" : label(tag))
  const toggleBetween = (tag: string) =>
    setBetween(
      between.includes(tag)
        ? between.filter((t) => t !== tag)
        : roster.filter((t) => between.includes(t) || t === tag),
    )

  return (
    <Modal variant="bare" className="ww-pay" label="Add a cost" onClose={onClose}>
      <PayModalChrome
        title="Add a cost"
        subtitle=""
        onClose={onClose}
        avatar={
          <span className="ww-send-option__icon">
            <Icon name="plus" size={24} color="#fff" />
          </span>
        }
      />
      <div className="ww-pay__form">
        <TextField
          label="Amount"
          placeholder="0.00"
          inputMode="decimal"
          value={amount}
          onChange={setAmount}
        />
        <TextField
          label="What for"
          placeholder="Dinner"
          value={description}
          // Sanitized on submit (`composeExpense`); trimming per keystroke would eat the space just typed.
          onChange={setDescription}
        />
        <div>
          <div className="ww-pot-label">
            <span className="zkm-field__label">Paid by</span>
          </div>
          <div className="ww-seg ww-seg--wrap" role="group" aria-label="Paid by">
            {roster.map((tag) => (
              <button
                key={tag}
                type="button"
                className="zkm-btn-reset ww-seg__option"
                data-selected={payerTag === tag || undefined}
                aria-pressed={payerTag === tag}
                onClick={() => setPayerTag(tag)}
              >
                {who(tag)}
              </button>
            ))}
          </div>
        </div>
        <div>
          <div className="ww-seg" role="group" aria-label="Split">
            {SPLIT_KINDS.map((kind) => (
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
          <div className="ww-pay__summary" style={{ marginTop: 12 }}>
            {roster.map((tag) => {
              const included = between.includes(tag)
              return (
                <div key={tag} className="ww-pot-row">
                  <button
                    type="button"
                    className="zkm-btn-reset zkm-pressable ww-pot-row__who"
                    aria-pressed={included}
                    onClick={() => toggleBetween(tag)}
                    style={{ textAlign: "left", opacity: included ? 1 : 0.45 }}
                  >
                    {who(tag)}
                  </button>
                  {included && splitKind === "equal" && shares?.has(tag) && (
                    <span className="ww-pot-row__status">{money(shares.get(tag)!, decimals)}</span>
                  )}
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
