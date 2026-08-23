import { PrimaryGradientButton, TextField } from "@obsidion/web-ds"

/** XMTP transfer/request content types reject longer memos. */
const NOTE_MAX_CHARS = 500

export function PayAmountForm({
  amount,
  note,
  isSend,
  walletBalance,
  maxBalance,
  overspent,
  validAmount,
  onAmount,
  onNote,
  onContinue,
}: {
  amount: string
  note: string
  isSend: boolean
  /** Two-decimal display balance. */
  walletBalance: string
  /** Exact balance for MAX; the rounded display value can over- or under-shoot it. */
  maxBalance?: number
  overspent: boolean
  validAmount: boolean
  onAmount: (value: string) => void
  onNote: (value: string) => void
  onContinue: () => void
}) {
  const go = () => validAmount && !overspent && onContinue()
  return (
    <div className="ww-pay__form">
      <div className="ww-pay__field">
        <span className="ww-pay__available">
          Available: <b>${walletBalance}</b>
        </span>
        <TextField
          label="Amount"
          placeholder="$0.00"
          inputMode="decimal"
          autoFocus
          value={amount}
          onChange={onAmount}
          onSubmit={go}
          error={overspent ? "Balance not enough" : undefined}
          trailing={
            isSend && (
              <button
                type="button"
                className="zkm-btn-reset ww-pay__max"
                onClick={() => maxBalance != null && onAmount(String(maxBalance))}
              >
                MAX
              </button>
            )
          }
        />
      </div>
      <TextField
        label="Add note (optional)"
        placeholder="e.g. dinner"
        value={note}
        onChange={(v) => onNote(v.slice(0, NOTE_MAX_CHARS))}
        onSubmit={go}
      />
      <PrimaryGradientButton
        title={isSend ? "Send money" : "Request money"}
        isDisabled={!validAmount || overspent}
        onClick={onContinue}
      />
    </div>
  )
}
