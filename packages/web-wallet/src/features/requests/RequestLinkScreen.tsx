import { useEffect, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import { Icon, PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import { PAYMENT_REQUEST_NOTE_MAX_LEN } from "@obsidion/sdk"
import { fireEvent, requestAmountBucket } from "../../lib/analytics"
import { amountError as validateAmount, decimalInput, requestAmountLabel } from "../../ui/format"
import { useLinkSharing, useWakeLock } from "../../ui/hooks"
import { Modal } from "../../ui/Modal"
import { PayModalChrome } from "../../ui/PayModalChrome"
import { StyledQr } from "../../ui/StyledQr"
import { useRegistrationDepositOwed } from "../onboarding/openRegistration"
import { CODE_LOGO, ReceivePaid } from "../receive/ReceiveCodeFace"
import { parseRequestAmount } from "../receive/receiveView"
import type { ReceiveCode } from "../receive/receiveCode"
import { useReceiveCode } from "../receive/useReceiveCode"
import { PAYMENTS_PATH } from "../payments/paths"
import { PaymentsScreen } from "../payments/PaymentsScreen"
import { requestShareText } from "./shareView"

/** Optional request details, then a shareable link and QR code in the paylink sheet. */
export function RequestLinkScreen() {
  const navigate = useNavigate()
  const awaitingActivation = useRegistrationDepositOwed()
  const {
    code,
    payment,
    ready,
    generate: generateCode,
    showCode,
  } = useReceiveCode(!awaitingActivation, { manual: true })
  const [phase, setPhase] = useState<"details" | "code">("details")
  const [amount, setAmount] = useState("")
  const [note, setNote] = useState("")
  const [generating, setGenerating] = useState(false)
  const [error, setError] = useState("")
  const amountError = validateAmount(amount.trim()) ?? (
    amount.trim() && parseRequestAmount(amount) === null
      ? "Enter an amount above $0, or leave it blank."
      : undefined
  )
  const canGenerate = ready && !awaitingActivation && !amountError && !generating
  const close = () => navigate(PAYMENTS_PATH, { replace: true })
  useWakeLock(phase === "code" && !!code && !payment)

  const generate = async () => {
    if (!canGenerate) return
    setGenerating(true)
    setError("")
    try {
      await generateCode({ amountInput: amount, noteInput: note })
      setPhase("code")
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't generate your code. Try again.")
    } finally {
      setGenerating(false)
    }
  }

  return (
    <>
      <PaymentsScreen />
      <Modal
        variant="bare"
        label="Request via link"
        className="ww-pay ww-request-link"
        onClose={close}
      >
        <PayModalChrome
          title="Request via link"
          subtitle={phase === "code" && code ? requestAmountLabel(code.amount) : ""}
          note={phase === "code" && !payment ? code?.note : undefined}
          emphasis={phase === "code" && !payment ? (code?.amount ? "subtitle" : "none") : "title"}
          avatar={
            <span className="ww-send-option__icon">
              <Icon name="qr-code" size={24} color="#fff" />
            </span>
          }
          onClose={close}
          onBack={phase === "code" ? () => setPhase("details") : undefined}
        />
        {phase === "details" ? (
          <div className="ww-pay__form">
            <TextField
              label="Amount (optional)"
              placeholder="Any amount"
              inputMode="decimal"
              autoFocus
              className="ww-autofocus"
              value={amount}
              onChange={(value) => setAmount(decimalInput(value))}
              onSubmit={() => void generate()}
              error={amountError}
            />
            <TextField
              label="Note (optional)"
              placeholder="What's it for?"
              value={note}
              onChange={(value) => setNote(value.slice(0, PAYMENT_REQUEST_NOTE_MAX_LEN))}
              onSubmit={() => void generate()}
            />
            {error && (
              <span className="ww-receive__error" role="alert">
                {error}
              </span>
            )}
            <PrimaryGradientButton
              title="Generate link"
              isDisabled={!canGenerate}
              isLoading={generating}
              onClick={() => void generate()}
            />
          </div>
        ) : payment ? (
          <ReceivePaid payment={payment} next={code} onShowCode={showCode} />
        ) : (
          <RequestLinkResult key={code?.requestId} code={code} />
        )}
      </Modal>
    </>
  )
}

function RequestLinkResult({ code }: { code?: ReceiveCode }) {
  const { copied, share } = useLinkSharing(code?.url, "Pay me", requestShareText(code?.amount ?? 0))
  const counted = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!code || counted.current === code.requestId) return
    counted.current = code.requestId
    fireEvent("request_created", { source: "link", amount_bucket: requestAmountBucket(code.amount) })
  }, [code])
  return (
    <div className="ww-request-link__result">
      <PrimaryGradientButton
        title={copied ? "Copied" : "Share link"}
        leadingIcon={copied ? "check" : "share"}
        isDisabled={!code}
        onClick={() => void share()}
      />
      <div className="ww-send-or ww-request-share__qr-hint zkm-type-body-med">
        <hr className="ww-divider" />
        <span>Or use QR code below</span>
        <hr className="ww-divider" />
      </div>
      <section className="ww-request-code" aria-label="Payment QR code">
        <div className="ww-request-code__qr">
          {code && <StyledQr value={code.url} icon={CODE_LOGO} label="Your pay code" size={256} />}
        </div>
        <p className="ww-request-code__copy zkm-type-body">Anyone can scan this code to pay you.</p>
      </section>
    </div>
  )
}
