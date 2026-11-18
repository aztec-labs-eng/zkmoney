import { useRef, useState } from "react"
import { practiceRecordId } from "../../../demo/practiceRecordId"
import { useLocation, useNavigate } from "react-router-dom"
import { parseUnits } from "viem"
import { DEFAULT_DECIMALS, WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import { useStore } from "@obsidion/front-core"
import { ConfirmationSheetDetailRow, PrimaryGradientButton } from "@obsidion/web-ds"
import { contactBook } from "../../../session/contacts"
import { useSession } from "../../../session/session"
import { fixedCents, floorToCents, parseAmount, usd } from "../../../ui/format"
import { Modal } from "../../../ui/Modal"
import { PayModalChrome } from "../../../ui/PayModalChrome"
import { findContactEntry } from "../contactsView"
import { PayAmountForm } from "../PayAmountForm"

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
    parseAmount(state.practiceAmount) > 0
  const [amount, setAmount] = useState<string>(
    request ? String(request.amount) : prefill ? state.practiceAmount : "",
  )
  const [note, setNote] = useState<string>(
    request?.note ?? (prefill && typeof state.practiceNote === "string" ? state.practiceNote : ""),
  )
  const [review, setReview] = useState(!!request || prefill)
  const [error, setError] = useState("")
  const sending = useRef(false)
  const send = mode === "send"
  const value = parseAmount(amount)
  const atomic = value > 0 ? parseUnits(amount, DEFAULT_DECIMALS) : 0n
  const overspent = send && atomic > (balance.main?.atomic ?? 0n)
  const title = send ? "Practice send" : "Practice request"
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
    const store = session.balanceStore
    const row = store?.view.get().records.find((r) => r.token === balance.token)
    if (!store || !row || (send && row.atomic < atomic)) {
      setError("The practice balance is unavailable.")
      return
    }
    sending.current = true
    const id = practiceRecordId()
    const now = session.page.now()
    const networkId = session.page.networkId.get() ?? session.network
    try {
      if (send) {
        await session.transfers.record({
          id,
          txHash: id,
          timestamp: now,
          networkId,
          status: "success",
          action: "send",
          amountAtomic: atomic,
          to: contact.address,
          toTag: tag,
          memo: note,
          requestId: request?.id,
          token: {
            address: row.token,
            symbol: WALLET_TOKEN_SYMBOL,
            name: WALLET_TOKEN_SYMBOL,
            decimals: DEFAULT_DECIMALS,
            amount: value,
            price: 1,
            logo: "",
          },
        })
        await store.write(row.scope, row.token, row.atomic - atomic, row.anchor, now, row.symbol)
      } else {
        await session.requests.add({
          id,
          contactTag: tag,
          direction: "outgoing",
          kind: "contact",
          status: "pending",
          amount: value,
          asset: WALLET_TOKEN_SYMBOL,
          amountAtomic: String(atomic),
          tokenAddress: row.token,
          tokenDecimals: DEFAULT_DECIMALS,
          createdAt: now,
          note,
          networkId,
        })
      }
      navigate(send ? "/activity" : "/requests", { replace: true })
    } catch {
      setError(
        "The practice wallet could not save this entry. Exit and reopen the demo to reset it.",
      )
    }
  }
  return (
    <Modal variant="bare" label={title} className="ww-pay" onClose={close}>
      <PayModalChrome
        title={title}
        subtitle={tag ? "@" + tag : "Practice contacts only"}
        name={tag}
        onClose={close}
        onBack={review && !request ? () => setReview(false) : undefined}
      />
      {requestId && (!request || request.contactTag !== tag) ? (
        <p className="ww-pay__hint">This demo request is no longer available.</p>
      ) : !tag ? (
        <p className="ww-pay__hint">Choose a saved demo contact to try this action.</p>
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
          validAmount={atomic > 0n}
          onContinue={() => setReview(true)}
        />
      ) : (
        <div className="ww-pay__form">
          <div className="ww-pay__summary">
            <ConfirmationSheetDetailRow label={send ? "To" : "Request from"} value={"@" + tag} />
            <ConfirmationSheetDetailRow label="Amount" value={usd(value)} />
            {note && <ConfirmationSheetDetailRow label="Note" value={note} />}
          </div>
          <p className="ww-pay__hint">
            {send
              ? "Only your demo balance and activity will change. No funds will move."
              : "This request stays in your demo wallet. No message will be sent."}
          </p>
          {error && <p role="alert">{error}</p>}
          <PrimaryGradientButton
            title={send ? "Confirm practice send" : "Create practice request"}
            isDisabled={overspent || !!error}
            onClick={() => void submit()}
          />
        </div>
      )}
    </Modal>
  )
}
