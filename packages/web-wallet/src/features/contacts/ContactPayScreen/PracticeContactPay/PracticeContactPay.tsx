import copy from "./PracticeContactPay.copy"
import { useRef, useState } from "react"
import { recordPracticePayment } from "../../../../app/practice/recordPracticePayment"
import { useLocation, useNavigate } from "react-router-dom"
import { formatUnits, parseUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { AMOUNT_MAX_DECIMALS } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { ConfirmationSheetDetailRow, PrimaryGradientButton } from "@obsidion/web-ds"
import { contactBook } from "../../../../session/contacts"
import { useSession } from "../../../../session/session"
import { amountError, fixedCents, floorToCents } from "../../../../ui/format"
import { Modal } from "../../../../ui/Modal"
import { PayModalChrome } from "../../../../ui/PayModalChrome"
import { findContactEntry } from "../../contactsView"
import { PayAmountForm } from "../../PayAmountForm"

function practiceAmount(text: string, decimals = AMOUNT_MAX_DECIMALS): bigint {
  return text && !amountError(text, decimals) ? parseUnits(text, DEFAULT_DECIMALS) : 0n
}

export function PracticeContactPay({ id, mode }: { id: string; mode: "send" | "request" }) {
  const session = useSession()
  const navigate = useNavigate()
  const state = useLocation().state
  const requestId = state?.request?.id
  const requests = useStore(session.requests.view)
  const request = requests.find(
    (r) => r.id === requestId && r.direction === "incoming" && r.status === "pending",
  )
  const contacts = useStore(contactBook(session))
  const contact = findContactEntry(contacts.records, id)
  const tag = contact?.tag
  const balance = useStore(session.balances.view)
  const prefill =
    mode === "request" &&
    typeof state?.practiceAmount === "string" &&
    practiceAmount(state.practiceAmount) > 0n
  const [amount, setAmount] = useState<string>(
    request
      ? request.amountAtomic !== undefined
        ? formatUnits(BigInt(request.amountAtomic), request.tokenDecimals ?? DEFAULT_DECIMALS)
        : String(request.amount)
      : prefill
      ? state.practiceAmount
      : "",
  )
  const [note, setNote] = useState<string>(
    request?.note ?? (prefill && typeof state.practiceNote === "string" ? state.practiceNote : ""),
  )
  const [review, setReview] = useState(!!request || prefill)
  const [error, setError] = useState("")
  const sending = useRef(false)
  const send = mode === "send"
  const atomic = practiceAmount(amount, request ? DEFAULT_DECIMALS : AMOUNT_MAX_DECIMALS)
  const overspent = send && atomic > (balance.main?.atomic ?? 0n)
  const title = send ? copy.send : copy.request
  const close = () => navigate(send ? "/send" : "/requests", { replace: true })
  const submit = async () => {
    if (
      session.namespace.id !== "practice" ||
      sending.current ||
      !tag ||
      !contact ||
      !atomic ||
      overspent
    )
      return
    sending.current = true
    try {
      await recordPracticePayment(session, {
        mode,
        atomic,
        tag,
        address: contact.address,
        note,
        requestId: request?.id,
      })
      navigate(send ? "/activity" : "/requests", { replace: true })
    } catch {
      setError(copy.saveFailed)
    }
  }
  return (
    <Modal variant="bare" label={title} className="ww-pay" onClose={close}>
      <PayModalChrome
        title={title}
        subtitle={tag ? "@" + tag : copy.practiceContacts}
        name={tag}
        onClose={close}
        onBack={review && !request ? () => setReview(false) : undefined}
      />
      {requestId && (!request || request.contactTag !== tag) ? (
        <p className="ww-pay__hint">{copy.requestUnavailable}</p>
      ) : !tag ? (
        <p className="ww-pay__hint">{copy.chooseContact}</p>
      ) : !review ? (
        <PayAmountForm
          amount={amount}
          note={note}
          isSend={send}
          onAmount={setAmount}
          onNote={setNote}
          walletBalance={fixedCents(
            balance.main && { ...balance.main, decimals: DEFAULT_DECIMALS },
          )}
          maxAmount={floorToCents(balance.main?.atomic ?? 0n, DEFAULT_DECIMALS)}
          overspent={overspent}
          balanceUnconfirmed={false}
          decimals={AMOUNT_MAX_DECIMALS}
          validAmount={atomic > 0n}
          onContinue={() => setReview(true)}
        />
      ) : (
        <div className="ww-pay__form">
          <div className="ww-pay__summary">
            <ConfirmationSheetDetailRow
              label={send ? copy.to : copy.requestFrom}
              value={"@" + tag}
            />
            <ConfirmationSheetDetailRow
              label={copy.amount}
              value={"$" + fixedCents({ atomic, decimals: DEFAULT_DECIMALS })}
            />
            {note && <ConfirmationSheetDetailRow label={copy.note} value={note} />}
          </div>
          <p className="ww-pay__hint">{send ? copy.sendHint : copy.requestHint}</p>
          {error && <p role="alert">{error}</p>}
          <PrimaryGradientButton
            title={send ? copy.confirm : copy.create}
            isDisabled={overspent || !!error}
            onClick={() => void submit()}
          />
        </div>
      )}
    </Modal>
  )
}
