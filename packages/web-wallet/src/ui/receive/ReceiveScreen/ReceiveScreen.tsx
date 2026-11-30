import { useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { useNavigate } from "react-router-dom"
import { GradientText, Icon, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import {
  bestEffort,
  requestAmountBucket,
  NO_SERVICE,
  parseRequestAmount,
  serviceStatus,
  type ReceiveCodes,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { PAYMENT_REQUEST_NOTE_MAX_LEN } from "@obsidion/sdk"
import { useAnalytics } from "../../../lib/analytics"
import { amountError } from "../../parts/format"
import { BrandLockup } from "../../parts/BrandLockup"
import { StyledQr } from "../../parts/StyledQr"
import { usePhoneLayout } from "../../parts/usePhoneLayout"
import { useBack, useLinkSharing, useWakeLock } from "../../parts/hooks"
import { requestShareText } from "@obsidion/wallet-features/requests/shareView"
import { useShortRequestLink } from "@obsidion/wallet-features/flows/requests/useShortRequestLink"
import { useRegistrationDepositOwed } from "@obsidion/wallet-features/flows/registration/useOpenRegistration"
import { REQUESTS_PATH } from "@obsidion/wallet-features/requests/nonContactView"
import {
  RecipientNotUpgradedError,
  requestFromContact,
} from "@obsidion/wallet-features/flows/contacts/contactPay"
import { errorCopy } from "@obsidion/wallet-features/errorCatalog"
import { recipientNotUpgradedCopy } from "@obsidion/wallet-features/migration/upgradeCopy"
import { PrintedCard, printedCodeHost, useSaveCard } from "../PrintedCard/PrintedCard"
import { CODE_LOGO, ReceiveCodeCard, ReceivePaid } from "../ReceiveCodeFace"
import { RequestContactPicker } from "../RequestContactPicker/RequestContactPicker"
import { openReceiveFlow } from "@obsidion/wallet-features/flows/receive/receiveFlow"
import { shownPayment } from "@obsidion/wallet-features/flows/receive/watchRequestPayment"
import receiveCodeCopy from "@obsidion/wallet-features/receive/receiveCode.copy"
import copy from "@obsidion/wallet-features/receive/ReceiveScreen/ReceiveScreen.copy"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { useContactDirectory } from "../../../session/contacts"
import { useDomEffect } from "../../parts/useDomEffect"
import { reloadPage } from "../../../platform/storage/walletStorage"
import { useScreenFlow } from "../../parts/useScreenFlow"

/** Dev demo: Receive's code with no wallet. A production build drops it and its import. */
const demoCode = (tag: string, codes: ReceiveCodes) =>
  import("../../../dev/demoReceiveCode").then(({ demoCodeDeps, demoPayment }) => ({
    deps: demoCodeDeps(tag, codes),
    payment: demoPayment(location.search),
  }))

/**
 * New request, routed at /receive: the amount and note, then who from. A contact gets it in their
 * Received list; anyone else scans the code or opens the link. Full screen shows the live code and
 * saves or prints the permanent one.
 */
export function ReceiveScreen() {
  const analytics = useAnalytics()
  const navigate = useNavigate()
  const back = useBack(REQUESTS_PATH)
  const session = useSession()
  // A request names the tag as payee, so until the name is activated the way on is the deposit.
  const awaitingActivation = useRegistrationDepositOwed(session)
  const registrationsUnread = useStore(session.registrations.view, (view) => view.failed)
  const contacts = useContactDirectory()
  const tag = useStore(session.identity, (identity) => identity.value?.handle)
  const codes = session.receiveCodes
  const demo =
    import.meta.env.DEV && session.page.demo.active() && codes
      ? (demoTag: string) => demoCode(demoTag, codes)
      : undefined
  const flow = useScreenFlow({ contacts: contacts.contacts }, (latest) =>
    openReceiveFlow({ session, demo }, latest),
  )
  const form = useStore(flow.state)
  const { code } = form
  // Approval can land after the receipt shows, so `added` follows the contacts.
  const payment = useMemo(
    () => shownPayment(form.payment, contacts.contacts),
    [form.payment, contacts.contacts],
  )
  const shortLink = useShortRequestLink(session, code)
  const publishing = shortLink.status === "publishing"
  const {
    copied,
    copy: copyLink,
    share,
  } = useLinkSharing(shortLink.url, copy.shareTitle, requestShareText(code?.amount ?? 0))
  const [full, setFull] = useState(false)
  useWakeLock(!!code && !payment)

  // A link request counts once handed out: copied, shared or shown full screen. Codes re-mint
  // unseen, so minting is no measure.
  const counted = useRef<string | undefined>(undefined)
  const handOut = () => {
    if (!code || counted.current === code.requestId) return
    counted.current = code.requestId
    analytics.fireEvent("request_created", {
      source: "link",
      amount_bucket: requestAmountBucket(code.amount),
    })
  }

  const enterFull = () => {
    handOut()
    setFull(true)
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
    document.documentElement.requestFullscreen?.().catch(() => {})
  }
  const exitFull = () => {
    setFull(false)
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
  }
  // A payment closes full screen onto the paid state; the next code shows only after Show code.
  useDomEffect(() => {
    if (payment) exitFull()
  }, [payment])
  // Leaving browser full screen leaves ours too, and Escape closes ours where there is none.
  useDomEffect(() => {
    if (!full) return
    const onChange = () => !document.fullscreenElement && setFull(false)
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setFull(false)
    document.addEventListener("fullscreenchange", onChange)
    document.addEventListener("keydown", onKey)
    const overflow = document.documentElement.style.overflow
    document.documentElement.style.overflow = "hidden"
    return () => {
      document.documentElement.style.overflow = overflow
      document.removeEventListener("fullscreenchange", onChange)
      document.removeEventListener("keydown", onKey)
    }
  }, [full])

  const amountProblem = amountError(form.amount.trim())
  const phone = usePhoneLayout()
  const card = useSaveCard(tag ?? "")
  const tokenBuilt = useStore(session.token ?? NO_SERVICE, serviceStatus) === "ready"
  const walletBuilt = useStore(session.wallet, serviceStatus) === "ready"
  const [who, setWho] = useState<"contact" | "anyone">("anyone")
  const [sending, setSending] = useState<string>()
  const [sendError, setSendError] = useState("")
  const [sendHint, setSendHint] = useState("")
  const [shake, setShake] = useState(false)
  const amountInput = useRef<HTMLInputElement>(null)
  const amount = parseRequestAmount(form.amount)

  const requestContact = async (contact: string) => {
    const requesterTag = session.identity.get().value?.handle
    if (!amount) {
      setShake(true)
      amountInput.current?.focus()
      return
    }
    if (!tokenBuilt || !walletBuilt || !requesterTag) return
    setSending(contact)
    setSendError("")
    setSendHint("")
    try {
      await requestFromContact(session, {
        tag: contact,
        requesterTag,
        amountDisplay: String(amount),
        note: form.note.trim() || undefined,
      })
      analytics.fireEvent("request_created", {
        source: "contact",
        amount_bucket: requestAmountBucket(amount),
      })
      // The contact's request is the one row; the code holding the same amount would be a second.
      await bestEffort("unknown", flow.clearAmount())
      navigate(REQUESTS_PATH)
    } catch (e) {
      if (e instanceof RecipientNotUpgradedError) {
        setSendHint(recipientNotUpgradedCopy.requestHint(contact))
      } else {
        setSendError(
          // eslint-disable-next-line local/message-in-state -- ZKM-1895
          errorCopy(e) ?? (e instanceof Error ? e.message : copy.sendFailed),
        )
      }
      setSending(undefined)
    }
  }

  const tab = (value: typeof who, label: string, icon: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={who === value}
      className="zkm-btn-reset ww-request-who__tab"
      onClick={() => setWho(value)}
    >
      <Icon name={icon} size={18} />
      {label}
    </button>
  )

  const content = payment ? (
    <ReceivePaid payment={payment} next={code} onShowCode={flow.showCode} />
  ) : awaitingActivation || !tag ? (
    <div className="ww-receive__card">
      <span className="ww-receive__eyebrow">{receiveCodeCopy.scanToPay}</span>
      <button
        type="button"
        className="zkm-btn-reset ww-receive__qr ww-receive__qr--empty"
        onClick={() => navigate("/deposit")}
      >
        {copy.notActive}
      </button>
    </div>
  ) : registrationsUnread ? (
    <div className="ww-receive__card">
      <span className="ww-receive__eyebrow">{receiveCodeCopy.scanToPay}</span>
      <button
        type="button"
        className="zkm-btn-reset ww-receive__qr ww-receive__qr--empty"
        onClick={() => void reloadPage()}
      >
        {receiveCodeCopy.unread}
      </button>
    </div>
  ) : (
    <>
      <section className="ww-request-form">
        <label className={`zkm-field${amountProblem ? " zkm-field--error" : ""}`}>
          <span className="zkm-field__label">{copy.amount}</span>
          <span
            className="zkm-field__box ww-request-form__amount"
            data-shake={shake || undefined}
            onAnimationEnd={() => setShake(false)}
          >
            <span className="ww-request-form__currency">$</span>
            <input
              ref={amountInput}
              className="zkm-field__input"
              aria-label={copy.amount}
              placeholder="0.00"
              inputMode="decimal"
              value={form.amount}
              onChange={(e) => flow.setAmount(e.target.value.replace(/^\$/, ""))}
            />
            <span className="ww-request-form__unit">{copy.unit}</span>
          </span>
          {amountProblem && <span className="zkm-field__error">{amountProblem}</span>}
        </label>
        <label className="zkm-field">
          <span className="zkm-field__label ww-request-form__label">
            {copy.note} <i>{copy.optional}</i>
          </span>
          <span className="zkm-field__box">
            <input
              className="zkm-field__input"
              aria-label={copy.note}
              maxLength={PAYMENT_REQUEST_NOTE_MAX_LEN}
              placeholder={copy.notePlaceholder}
              value={form.note}
              onChange={(e) => flow.setNote(e.target.value)}
            />
          </span>
        </label>
        {form.failed && <span className="ww-receive__error">{receiveCodeCopy.notUpdated}</span>}
      </section>
      <span className="ww-receive__who">{copy.whoFrom}</span>
      <div className="ww-request-who" role="tablist" aria-label={copy.whoFromLabel} data-who={who}>
        {tab("contact", copy.aContact, "person")}
        {tab("anyone", copy.anyone, "link")}
      </div>
      {who === "anyone" ? (
        <div role="tabpanel" className="ww-request-anyone">
          <div className="ww-request-anyone__code">
            <button
              type="button"
              className={`zkm-btn-reset ww-request-anyone__qr${
                code ? "" : " ww-deposit-sheet__qr--pulse"
              }`}
              aria-label={copy.fillScreen}
              disabled={!code}
              onClick={enterFull}
            >
              {code && (
                <StyledQr
                  value={shortLink.qrUrl ?? code.url}
                  icon={CODE_LOGO}
                  busy={publishing}
                  label={receiveCodeCopy.payCodeLabel}
                  size={128}
                />
              )}
            </button>
            <span className="ww-request-anyone__text">
              <b>{copy.scanOrShare}</b>
              <span>{copy.payFrom}</span>
              <button
                type="button"
                className="zkm-btn-reset ww-receive__full"
                disabled={!code}
                onClick={enterFull}
              >
                <Icon name="qr-code" size={14} />
                {copy.fullScreen}
              </button>
            </span>
          </div>
        </div>
      ) : (
        <div role="tabpanel">
          <RequestContactPicker
            sending={sending}
            dimmed={!amount}
            onRequest={(tag) => void requestContact(tag)}
          />
          {sendError && <span className="ww-receive__error">{sendError}</span>}
          {sendHint && <span className="ww-receive__hint">{sendHint}</span>}
        </div>
      )}
      {who === "anyone" && (
        <section className="ww-receive__rows">
          <PrimaryGradientButton
            title={phone ? copy.shareLink : copied ? copy.copied : copy.copyLink}
            leadingIcon={phone ? "share" : copied ? "check" : "copy"}
            isDisabled={!code}
            onClick={() => {
              handOut()
              shortLink.publish()
              void (phone ? share() : copyLink())
            }}
          />
          {shortLink.status === "failed" && (
            <span className="ww-receive__error">{copy.notPublished}</span>
          )}
        </section>
      )}
    </>
  )

  return (
    <div className="ww-panel ww-receive">
      <div className="ww-panel__head ww-modal__head">
        <span className="ww-modal__head-slot">
          <TopNavIconButton icon="arrow-left" ariaLabel={copy.back} onClick={back} />
        </span>
        <span className="ww-modal__head-title">
          <GradientText size={24} weight={700}>
            {copy.title}
          </GradientText>
        </span>
        <span className="ww-modal__head-slot" />
      </div>
      <div className="ww-panel__scroll ww-receive__body">{content}</div>

      {full &&
        !payment &&
        tag &&
        code &&
        createPortal(
          <div className="ww-receive-full" role="dialog" aria-label={copy.yourCode}>
            <div className="ww-receive-full__bar">
              <BrandLockup />
              <TopNavIconButton icon="x" ariaLabel={copy.closeFullScreen} onClick={exitFull} />
            </div>
            <ReceiveCodeCard tag={tag} code={code} url={shortLink.qrUrl} busy={publishing} />
            <div className="ww-receive-full__print">
              <div className="ww-receive__actions">
                <PrimaryGradientButton
                  title={copy.save}
                  buttonStyle="secondary"
                  leadingIcon="download"
                  isLoading={card.saving}
                  onClick={() => void card.save()}
                />
                <PrimaryGradientButton
                  title={copy.print}
                  buttonStyle="secondary"
                  leadingIcon="print"
                  onClick={() => window.print()}
                />
              </div>
              <span className="ww-receive-full__note">
                {fmt(copy.printNote, { host: printedCodeHost(tag) })}
              </span>
            </div>
            <PrintedCard tag={tag} />
          </div>,
          document.body,
        )}
    </div>
  )
}
