import { useCallback, useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { useLocation, useNavigate } from "react-router-dom"
import { useOpenDeposit } from "../../registration/useOpenDeposit"
import {
  Icon,
  PrimaryGradientButton,
  SecondaryPage,
  QrShareCard,
  SegmentedControl,
  SettingsRow,
  TextLink,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { WalletError } from "@obsidion/core/errors"
import {
  bestEffort,
  requestAmountBucket,
  parseRequestAmount,
  requestMoney,
  type ReceiveCodes,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { PAYMENT_REQUEST_NOTE_MAX_LEN } from "@obsidion/sdk"
import { useAnalytics } from "../../../lib/analytics"
import { amountError } from "../../parts/format"
import { BrandLockup } from "../../parts/BrandLockup"
import { BrandTile } from "../../parts/brand/BrandTile/BrandTile"
import { StyledQr } from "../../parts/StyledQr"
import { useShellActions } from "../../shell/AppShell/AppShell"
import { useBack, useLinkSharing, useWakeLock } from "../../parts/hooks"
import { requestShareText } from "@obsidion/wallet-features/requests/shareView"
import { openRequestSplitLink } from "@obsidion/wallet-features/flows/splits/requestSplitLink"
import { useRegistrationDepositOwed } from "@obsidion/wallet-features/flows/registration/useOpenRegistration"
import { REQUESTS_PATH } from "@obsidion/wallet-features/requests/nonContactView"
import { requestFromContact } from "@obsidion/wallet-features/flows/contacts/contactPay"
import { errorCopy } from "@obsidion/wallet-features/errorCatalog"
import {
  defaultPayAppName,
  payWaysSummary,
} from "@obsidion/wallet-features/flows/payDetails/payWays"
import { usePayWays } from "@obsidion/wallet-features/flows/payDetails/usePayWays"
import { recipientNotUpgradedCopy } from "@obsidion/wallet-features/migration/upgradeCopy"
import { PrintedCard, printedCodeHost, useSaveCard } from "../PrintedCard/PrintedCard"
import { ReceiveCodeCard, ReceivePaid } from "../ReceiveCodeFace"
import { RequestContactPicker } from "../RequestContactPicker/RequestContactPicker"
import { openReceiveFlow } from "@obsidion/wallet-features/flows/receive/receiveFlow"
import { shownPayment } from "@obsidion/wallet-features/flows/receive/watchRequestPayment"
import receiveCodeCopy from "@obsidion/wallet-features/receive/receiveCode.copy"
import copy from "@obsidion/wallet-features/receive/ReceiveScreen/ReceiveScreen.copy"
import { fmt } from "../../../lib/fmt"
import type { ReceiveLocationState, SplitFormLocationState } from "../../../session/routeStates"
import { useSession } from "../../../session/session"
import { useContactDirectory } from "../../../session/contacts"
import { useDomEffect } from "../../parts/useDomEffect"
import { reloadPage } from "../../../platform/storage/pageExit"
import { useScreenFlow } from "../../parts/useScreenFlow"
import styles from "./ReceiveScreen.module.css"

/** Dev demo: Receive's code with no wallet. A production build drops it and its import. */
const demoCode = (tag: string, codes: ReceiveCodes, now: () => number) =>
  import("../../../dev/demoReceiveCode").then(({ demoCodeDeps, demoPayment }) => ({
    deps: demoCodeDeps(tag, codes, now),
    payment: demoPayment(location.search),
  }))

/**
 * New request, routed at /receive: the amount and note, then who from. A contact gets it in their
 * Received list; anyone else scans the code or opens the link. Full screen shows the live code and
 * saves or prints the permanent one.
 */
/** What a navigation to the receive page can ask for. */
export type ReceiveRouteState = { fullScreen?: boolean }

export function ReceiveScreen() {
  const analytics = useAnalytics()
  const navigate = useNavigate()
  const location = useLocation()
  const left = (location.state as ReceiveLocationState | null)?.form
  const openDeposit = useOpenDeposit()
  const back = useBack(REQUESTS_PATH)
  const session = useSession()
  // The scanner runs only where the shell allows it: a phone with an entered, named account.
  const { openScanner, scannerAvailable } = useShellActions()
  // A request names the tag as payee, so until the name is activated the way on is the deposit.
  const awaitingActivation = useRegistrationDepositOwed(session)
  const registrationsUnread = useStore(session.registrations.view, (view) => view.failed)
  const contacts = useContactDirectory()
  const tag = useStore(session.identity, (identity) => identity.value?.handle)
  const payWays = usePayWays(session)
  const ways = payWays.details?.methods ?? []
  const shownWays = ways.filter((way) => !payWays.hidden.includes(way.id))
  const codes = session.receiveCodes
  const demo =
    import.meta.env.DEV && session.page.demo.active() && codes
      ? (demoTag: string) => demoCode(demoTag, codes, session.page.now)
      : undefined
  const openRequests = () => navigate(REQUESTS_PATH)
  const flow = useScreenFlow({ contacts: contacts.contacts, openRequests }, (latest) =>
    openReceiveFlow(
      {
        session,
        demo,
        request: (args, signal) => requestFromContact(session, args, signal),
        from: left,
      },
      latest,
    ),
  )
  const form = useStore(flow.state)
  const { code } = form
  // Approval can land after the receipt shows, so `added` follows the contacts.
  const payment = useMemo(
    () => shownPayment(form.payment, contacts.contacts),
    [form.payment, contacts.contacts],
  )
  // Copy and Share hand out a published request link; the QR is the code's own link, payable at once.
  const requestLink = useScreenFlow({}, () => openRequestSplitLink(session))
  const linkState = useStore(requestLink.state)
  const linkForm = { amountInput: form.amount, note: form.note }
  const linkUrl =
    form.amount.trim() && !parseRequestAmount(form.amount) ? undefined : requestLink.url(linkForm)
  const {
    copied,
    copy: copyLink,
    share,
  } = useLinkSharing(
    session.page,
    linkUrl,
    copy.shareTitle,
    requestShareText(code ? requestMoney(code) : { atomic: 0n, decimals: 0 }),
  )
  const [full, setFull] = useState(false)
  useWakeLock(!!code && !payment)

  // A link request counts once handed out: copied, shared or shown full screen. Codes re-mint
  // unseen, so minting is no measure.
  const counted = useRef<string | undefined>(undefined)
  const handOut = useCallback(() => {
    if (!code || counted.current === code.requestId) return
    counted.current = code.requestId
    analytics.fireEvent("request_created", {
      source: "link",
      amount_bucket: requestAmountBucket(BigInt(code.amountAtomic), code.tokenDecimals),
    })
  }, [code, analytics])

  const enterFull = useCallback(() => {
    handOut()
    setFull(true)
    const entering = document.documentElement.requestFullscreen?.()
    if (entering) void bestEffort("unknown", entering)
  }, [handOut])
  const exitFull = () => {
    setFull(false)
    if (document.fullscreenElement) void bestEffort("unknown", document.exitFullscreen())
  }
  // A payment closes full screen onto the paid state; the next code shows only after Show code.
  useDomEffect(() => {
    if (payment) exitFull()
  }, [payment])
  // The scanner's "Show my QR code" lands here asking for full screen, shown once the code is ready.
  const askedFull = (location.state as ReceiveRouteState | null)?.fullScreen === true
  useDomEffect(() => {
    if (!askedFull || !code) return
    navigate(location.pathname, { replace: true, state: null })
    enterFull()
  }, [askedFull, code, enterFull, location.pathname, navigate])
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
  const card = useSaveCard(session.page.platform.errors.report, tag ?? "")
  const [who, setWho] = useState<"contact" | "anyone">(left?.who ?? "anyone")
  const [shake, setShake] = useState(false)
  const amountInput = useRef<HTMLInputElement>(null)
  const amount = parseRequestAmount(form.amount)
  const { requestFailure, notUpgraded } = form

  const requestContact = (contact: string) => {
    if (!amount) {
      setShake(true)
      amountInput.current?.focus()
      return
    }
    void flow.requestContact(contact)
  }

  const content = payment ? (
    <ReceivePaid payment={payment} next={code} onShowCode={flow.showCode} />
  ) : awaitingActivation || !tag ? (
    <div className="ww-receive__card">
      <span className="ww-receive__eyebrow">{receiveCodeCopy.scanToPay}</span>
      <button
        type="button"
        className="zkm-btn-reset ww-receive__qr ww-receive__qr--empty"
        onClick={() => openDeposit()}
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
        <div className={`zkm-field${amountProblem ? " zkm-field--error" : ""}`}>
          <span className="zkm-field__label">
            {who === "anyone" ? copy.amountOptional : copy.amount}
          </span>
          <label
            className="zkm-field__box ww-request-form__amount"
            data-shake={shake || undefined}
            onAnimationEnd={() => setShake(false)}
          >
            <span className="ww-request-form__currency">$</span>
            <input
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              ref={amountInput}
              className="zkm-field__input"
              aria-label={copy.amount}
              placeholder="0.00"
              inputMode="decimal"
              value={form.amount}
              onChange={(e) => flow.setAmount(e.target.value.replace(/^\$/, ""))}
            />
            <span className="ww-request-form__unit">{copy.unit}</span>
          </label>
          {amountProblem && <span className="zkm-field__error">{amountProblem}</span>}
        </div>
        {session.splits && (
          <button
            type="button"
            className={`zkm-btn-reset zkm-gradient-link ${styles.split}`}
            onClick={() =>
              navigate("/splits/new", {
                state: {
                  split: { total: form.amount, note: form.note },
                } satisfies SplitFormLocationState,
              })
            }
          >
            <Icon name="receipt" size={16} />
            {copy.split}
          </button>
        )}
        <div className="zkm-field">
          <span className="zkm-field__label">{copy.noteOptional}</span>
          <label className="zkm-field__box">
            <input
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="sentences"
              spellCheck={true}
              className="zkm-field__input"
              aria-label={copy.note}
              maxLength={PAYMENT_REQUEST_NOTE_MAX_LEN}
              placeholder={copy.notePlaceholder}
              value={form.note}
              onChange={(e) => flow.setNote(e.target.value)}
            />
          </label>
        </div>
        {form.failed && <span className="ww-receive__error">{receiveCodeCopy.notUpdated}</span>}
      </section>
      {session.payDetails && (
        <div className={`ww-contacts__group ${styles.ways}`}>
          <SettingsRow
            label={copy.otherWays}
            labelSize={14}
            description={
              shownWays.length > 0
                ? payWaysSummary(shownWays)
                : fmt(copy.noWays, { app: defaultPayAppName() })
            }
            trailing={
              <span className={`zkm-gradient-link ${styles.edit}`}>
                {ways.length > 0 ? copy.edit : copy.add}
              </span>
            }
            onClick={() => {
              navigate(location, {
                replace: true,
                state: {
                  form: { amount: form.amount, note: form.note, who },
                } satisfies ReceiveLocationState,
              })
              navigate("/pay-ways")
            }}
          />
        </div>
      )}
      <span className="ww-receive__who">{copy.whoFrom}</span>
      <SegmentedControl
        options={[
          { value: "contact", label: copy.aContact, icon: "address-book" },
          { value: "anyone", label: copy.anyone, icon: "link" },
        ]}
        value={who}
        onChange={setWho}
        ariaLabel={copy.whoFromLabel}
        variant="brand"
        fill
      />
      {who === "anyone" ? (
        <div role="tabpanel">
          <QrShareCard
            code={
              code && (
                <StyledQr
                  value={code.url}
                  mark={<BrandTile />}
                  label={receiveCodeCopy.payCodeLabel}
                />
              )
            }
            title={copy.scanOrShare}
            body={ways.length > 0 ? copy.payFromWays : copy.payFrom}
            expandLabel={copy.fullScreen}
            codeLabel={copy.fillScreen}
            onExpand={enterFull}
            pending={!code}
          />
        </div>
      ) : (
        <div role="tabpanel">
          <RequestContactPicker
            sending={form.sending}
            dimmed={!amount}
            onRequest={requestContact}
          />
          {requestFailure && (
            <span className="ww-receive__error">
              {(requestFailure.code &&
                errorCopy(
                  new WalletError(requestFailure.code, undefined, { data: requestFailure.data }),
                )) ??
                copy.sendFailed}
            </span>
          )}
          {notUpgraded && (
            <span className="ww-receive__hint">
              {recipientNotUpgradedCopy.requestHint(notUpgraded)}
            </span>
          )}
        </div>
      )}
      {who === "anyone" && (
        <section className="ww-receive__rows">
          <div className={styles.handOut}>
            <PrimaryGradientButton
              title={copy.share}
              buttonStyle="secondary"
              leadingIcon="arrow-square-out"
              leadingIconSize={20}
              isDisabled={!linkUrl}
              onClick={() => {
                handOut()
                requestLink.handOut(linkForm)
                void share()
              }}
            />
            <PrimaryGradientButton
              title={copied ? copy.copied : copy.copyLink}
              leadingIcon={copied ? "check" : "copy"}
              leadingIconSize={20}
              isDisabled={!linkUrl}
              onClick={() => {
                handOut()
                requestLink.handOut(linkForm)
                void copyLink()
              }}
            />
          </div>
          {scannerAvailable && (
            <TextLink trailingIcon="qr-scan" onClick={() => openScanner()}>
              {copy.scan}
            </TextLink>
          )}
          {linkState.failed && <span className="ww-receive__error">{copy.notPublished}</span>}
        </section>
      )}
    </>
  )

  return (
    <SecondaryPage
      title={copy.title}
      back={{ label: copy.back, onClick: back }}
      width="form"
      className="ww-receive"
    >
      <div className="ww-receive__body">{content}</div>

      {full &&
        !payment &&
        tag &&
        code &&
        createPortal(
          <div className="ww-receive-full" role="dialog" aria-label={copy.yourCode}>
            <div className="ww-receive-full__bar">
              <BrandLockup />
              <TopNavIconButton
                variant="sheet"
                icon="x"
                ariaLabel={copy.closeFullScreen}
                onClick={exitFull}
              />
            </div>
            <ReceiveCodeCard tag={tag} code={code} url={code.url} />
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
    </SecondaryPage>
  )
}
