import { PrimaryGradientButton, TextField } from "@obsidion/web-ds"

export function PayAmountForm({
  amount,
  note,
  isSend,
  walletBalance,
  overspent,
  validAmount,
  onAmount,
  onNote,
  onContinue,
}: {
  amount: string
  note: string
  isSend: boolean
  walletBalance: string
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
                onClick={() => onAmount(walletBalance)}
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
        onChange={onNote}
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
