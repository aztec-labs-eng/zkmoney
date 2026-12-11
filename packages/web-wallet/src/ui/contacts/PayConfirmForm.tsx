import { ConfirmationSheetDetailRow, Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import { usd } from "../parts/format"
import { LocalPasskeyHint } from "../identity/LocalPasskeyHint/LocalPasskeyHint"
import { useCurrentOperation } from "@obsidion/wallet-features/flows/operations/useOperations"
import { useOpenSession } from "../../session/session"
import { busyLabelOf } from "@obsidion/wallet-features/operations/operationCopy"
import { SponsoredActionNotice, useSponsoredActionBlock } from "../allowance/SponsoredActionNotice"
import balanceCopy from "../parts/balance.copy"
import { fmt } from "../../lib/fmt"
import copy from "@obsidion/wallet-features/contacts/PayConfirmForm.copy"

export function PayConfirmForm({
  title,
  amount,
  note,
  ready,
  busy,
  overspent,
  balanceUnconfirmed,
  limitError,
  isSend,
  payee,
  onConfirm,
  onAddMoney,
}: {
  title: string
  amount: number
  note: string
  ready: boolean
  /** Another tx flow is running; the wallet is single-flight. */
  busy: boolean
  overspent: boolean
  balanceUnconfirmed: boolean
  limitError?: string
  isSend: boolean
  /** Paying a request or a pay page: the amount leads, with the balance under it. */
  payee?: { tag: string; savesContact: boolean; amount: string; balance?: string }
  onConfirm: () => void
  /** Opens Add money; the button offers it in place of the send while the balance is short. */
  onAddMoney?: () => void
}) {
  const busyLabel = busyLabelOf(useCurrentOperation(useOpenSession()))
  const unsponsored = useSponsoredActionBlock(isSend)
  // A send waits for this session's balance read; paying a request opens here.
  const checking = isSend && balanceUnconfirmed
  const cta = payee ? copy.pay : copy.confirm[isSend ? "send" : "request"]
  return (
    <div className="ww-pay__form">
      {payee ? (
        <>
          <div className="ww-paylink-summary">
            <span className="ww-paylink-summary__amount">{payee.amount}</span>
            {payee.balance && (
              <span className="ww-paylink-summary__note" aria-busy={checking}>
                {fmt(copy.balance, { amount: payee.balance })}
              </span>
            )}
          </div>
          {payee.savesContact && (
            <p className="ww-pay__notice">
              <Icon name="user-follow" size={16} color="currentColor" />
              {fmt(copy.savesContact, { tag: payee.tag })}
            </p>
          )}
        </>
      ) : (
        <div className="ww-pay__summary">
          <ConfirmationSheetDetailRow label={copy.type} value={title} />
          <ConfirmationSheetDetailRow label={copy.amount} value={usd(amount)} />
          {note.trim() && <ConfirmationSheetDetailRow label={copy.note} value={note.trim()} />}
        </div>
      )}
      {/* Reachable when the balance lands after Continue — the CTA is dead without this. */}
      {overspent && !payee ? (
        <span className="ww-pay__error">{copy.overspent}</span>
      ) : (
        limitError && <span className="ww-pay__error">{limitError}</span>
      )}
      <SponsoredActionNotice reason={unsponsored} />
      {/* A request is not signed with the passkey. */}
      {isSend && <LocalPasskeyHint />}
      {overspent && onAddMoney && !checking && !busy ? (
        <PrimaryGradientButton title={copy.addMoney} onClick={onAddMoney} />
      ) : (
        <PrimaryGradientButton
          title={
            busy ? busyLabel : !ready ? copy.connecting : checking ? balanceCopy.checking : cta
          }
          isDisabled={!ready || checking || overspent || !!limitError || busy || !!unsponsored}
          onClick={onConfirm}
        />
      )}
    </div>
  )
}
