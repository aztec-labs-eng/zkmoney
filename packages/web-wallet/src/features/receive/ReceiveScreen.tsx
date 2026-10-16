import { useCallback, useEffect, useRef } from "react"
import { useNavigate } from "react-router-dom"
import { GradientText, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import { PanelScrollArea } from "../../ui/PanelScrollArea"
import { StyledQr } from "../../ui/StyledQr"
import { useWakeLock } from "../../ui/hooks"
import { fireEvent, requestAmountBucket } from "../../lib/analytics"
import { useRegistrationDepositOwed } from "../onboarding/openRegistration"
import { PAYMENTS_PATH } from "../payments/paths"
import { PrintedCard, printedCodeHost, useSaveCard } from "./PrintedCard"
import { CODE_LOGO, ReceivePaid } from "./ReceiveCodeFace"
import { useReceiveCode } from "./useReceiveCode"

/** The menu's generic payment code, displayed inside the wallet card. */
export function ReceiveScreen() {
  const navigate = useNavigate()
  const awaitingActivation = useRegistrationDepositOwed()
  const { tag, code, payment, failed, showCode } = useReceiveCode(!awaitingActivation)
  const card = useSaveCard(tag ?? "")
  const closeSlot = useRef<HTMLSpanElement>(null)
  const close = useCallback(() => navigate(PAYMENTS_PATH, { replace: true }), [navigate])
  useWakeLock(!!code && !payment)

  const counted = useRef(false)
  useEffect(() => {
    if (!code || counted.current) return
    counted.current = true
    fireEvent("request_created", { source: "link", amount_bucket: requestAmountBucket(code.amount) })
  }, [code])
  useEffect(() => closeSlot.current?.querySelector("button")?.focus(), [])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !document.querySelector("dialog[open]")
      ) {
        event.preventDefault()
        close()
      }
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [close])

  return (
    <div className="ww-panel ww-receive">
      <div className="ww-panel__head ww-modal__head">
        <span className="ww-modal__head-slot">
          <TopNavIconButton icon="arrow-left" ariaLabel="Back" onClick={close} />
        </span>
        <span className="ww-modal__head-title">
          <GradientText className="zkm-type-page-title">Your QR code</GradientText>
        </span>
        <span className="ww-modal__head-slot" ref={closeSlot}>
          <TopNavIconButton icon="x" ariaLabel="Close QR code" onClick={close} />
        </span>
      </div>
      <PanelScrollArea
        innerClassName={`ww-receive__body${payment ? "" : " ww-receive__body--expanded"}`}
      >
        {payment ? (
          <ReceivePaid payment={payment} next={code} onShowCode={showCode} />
        ) : awaitingActivation || !tag ? (
          <div className="ww-empty">
            <span className="zkm-type-body">Your code shows once your name is active.</span>
            <PrimaryGradientButton title="Deposit funds" onClick={() => navigate("/deposit")} />
          </div>
        ) : (
          <section className="ww-receive-expanded" aria-label="Your code">
            <div className="ww-receive-expanded__code">
              <div
                className={`ww-receive-expanded__qr${code ? "" : " ww-deposit-sheet__qr--pulse"}`}
                aria-busy={!code}
              >
                {code && (
                  <StyledQr value={code.url} icon={CODE_LOGO} label="Your pay code" size={512} />
                )}
              </div>
            </div>
            <p className="ww-request-code__copy zkm-type-body" aria-live="polite">
              {code
                ? "Anyone can scan this code to pay you."
                : failed
                ? "Your code couldn't be generated. Retrying…"
                : "Generating your code…"}
            </p>
            <div className="ww-receive-expanded__print">
              <div className="ww-receive__actions">
                <PrimaryGradientButton
                  title="Save"
                  buttonStyle="dark"
                  leadingIcon="download"
                  isLoading={card.saving}
                  isDisabled={!code}
                  onClick={() => void card.save()}
                />
                <PrimaryGradientButton
                  title="Print"
                  buttonStyle="dark"
                  leadingIcon="print"
                  isDisabled={!code}
                  onClick={() => window.print()}
                />
              </div>
              <span className="ww-receive-expanded__note">
                Save and Print use {printedCodeHost(tag)}, which never expires.
              </span>
            </div>
            <PrintedCard tag={tag} />
          </section>
        )}
      </PanelScrollArea>
    </div>
  )
}
