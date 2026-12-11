import { amountError, decimalInput } from "../parts/format"
import { PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import { TRANSFER_MEMO_MAX_BYTES, truncateUtf8 } from "@obsidion/sdk"
import balanceCopy from "../parts/balance.copy"
import { LocalPasskeyHint } from "../identity/LocalPasskeyHint/LocalPasskeyHint"
import { useCurrentOperation } from "@obsidion/wallet-features/flows/operations/useOperations"
import { useOpenSession } from "../../session/session"
import { busyLabelOf } from "@obsidion/wallet-features/operations/operationCopy"
import { SponsoredActionNotice, useSponsoredActionBlock } from "../allowance/SponsoredActionNotice"
import copy from "@obsidion/wallet-features/contacts/PayAmountForm.copy"
import confirmCopy from "@obsidion/wallet-features/contacts/PayConfirmForm.copy"

export function PayAmountForm({
  amount,
  note,
  isSend,
  walletBalance,
  maxAmount,
  overspent,
  balanceUnconfirmed,
  limitError,
  validAmount,
  onAmount,
  onNote,
  onContinue,
  submitLabel,
  sends,
}: {
  amount: string
  note: string
  isSend: boolean
  /** Two-decimal display balance. */
  walletBalance: string
  /** Balance floored to cents, for MAX. */
  maxAmount?: string
  overspent: boolean
  balanceUnconfirmed: boolean
  limitError?: string
  validAmount: boolean
  onAmount: (value: string) => void
  onNote: (value: string) => void
  onContinue: () => void
  submitLabel?: string
  /** The form is the send's last step: its button asks for the passkey, once the rail is up. */
  sends?: { ready: boolean; busy: boolean }
}) {
  const busyLabel = busyLabelOf(useCurrentOperation(useOpenSession()))
  const unsponsored = useSponsoredActionBlock(!!sends)
  const checking = isSend && balanceUnconfirmed
  const held = !!sends && (!sends.ready || sends.busy || !!unsponsored)
  const blocked = !validAmount || overspent || !!limitError || checking || held
  const go = () => !blocked && onContinue()
  const label = sends?.busy
    ? busyLabel
    : sends && !sends.ready
    ? confirmCopy.connecting
    : checking
    ? balanceCopy.checking
    : submitLabel ?? (isSend ? copy.send : copy.request)
  return (
    <div className="ww-pay__form">
      <div className="ww-pay__field">
        <span className="ww-pay__available">
          {copy.available}{" "}
          <b className="ww-available" aria-busy={balanceUnconfirmed}>
            ${walletBalance}
          </b>
        </span>
        <TextField
          label={copy.amount}
          placeholder="$0.00"
          inputMode="decimal"
          autoFocus
          className="ww-autofocus"
          value={amount}
          onChange={(v) => onAmount(decimalInput(v))}
          onSubmit={go}
          error={overspent ? copy.overspent : limitError ?? amountError(amount)}
          trailing={
            isSend && (
              <button
                type="button"
                className="zkm-btn-reset ww-pay__max"
                disabled={checking}
                onClick={() => maxAmount != null && onAmount(maxAmount)}
              >
                {copy.max}
              </button>
            )
          }
        />
      </div>
      <TextField
        label={copy.note}
        placeholder={copy.notePlaceholder}
        autoCapitalize="sentences"
        spellCheck
        value={note}
        onChange={(v) => onNote(truncateUtf8(v, TRANSFER_MEMO_MAX_BYTES))}
        onSubmit={go}
      />
      {sends && <SponsoredActionNotice reason={unsponsored} />}
      {sends && <LocalPasskeyHint />}
      <PrimaryGradientButton title={label} isDisabled={blocked} onClick={onContinue} />
    </div>
  )
}
