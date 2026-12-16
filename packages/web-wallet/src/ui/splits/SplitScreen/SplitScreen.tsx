import { useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { Navigate, useLocation, useNavigate, useParams } from "react-router-dom"
import {
  GradientInitialAvatar,
  SecondaryPage,
  Icon,
  IconCircle,
  InfoBox,
  PrimaryGradientButton,
  SettingsRow,
  TopNavIconButton,
  avatarColors,
} from "@obsidion/web-ds"
import { WalletError } from "@obsidion/core/errors"
import { isAnyAmountRequest, isSplitRequest } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { localDay } from "@obsidion/wallet-features/dateLabels"
import { errorCopy } from "@obsidion/wallet-features/errorCatalog"
import { usdCents } from "@obsidion/wallet-features/money"
import { payWayInline, payWayName } from "@obsidion/wallet-features/flows/payDetails/payWays"
import type { ShareWho, SplitShareRow } from "@obsidion/wallet-features/flows/splits/splitPage"
import {
  openSplitPageFlow,
  type SplitPageFailure,
} from "@obsidion/wallet-features/flows/splits/splitPageFlow"
import { useSplitPage } from "@obsidion/wallet-features/flows/splits/useSplitPage"
import { REQUESTS_PATH } from "@obsidion/wallet-features/requests/nonContactView"
import { taggedPayerName } from "@obsidion/wallet-features/splits/splitPayer"
import linkCopy from "@obsidion/wallet-features/splits/RequestLinkScreen/RequestLinkScreen.copy"
import copy from "@obsidion/wallet-features/splits/SplitScreen/SplitScreen.copy"
import { fmt, fmtNodes } from "../../../lib/fmt"
import { useContactDirectory } from "../../../session/contacts"
import type { SplitLocationState } from "../../../session/routeStates"
import { useSession } from "../../../session/session"
import { BrandLockup } from "../../parts/BrandLockup"
import { rowTimestamp, shortL1Addr } from "../../parts/format"
import { useBack, useLinkSharing } from "../../parts/hooks"
import { StyledQr } from "../../parts/StyledQr"
import { usePhoneLayout } from "../../parts/usePhoneLayout"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { CODE_LOGO } from "../../receive/ReceiveCodeFace"
import { CancelSplitModal } from "../CancelSplitModal/CancelSplitModal"
import { ConfirmShareModal } from "../ConfirmShareModal/ConfirmShareModal"
import styles from "./SplitScreen.module.css"

/**
 * A split's page, routed at /splits/:index: who has paid and who still owes, the one link every
 * payer opens, and the payments made another way to confirm.
 */
export function SplitScreen() {
  const index = Number(useParams().index)
  const navigate = useNavigate()
  const historyBack = useBack(REQUESTS_PATH)
  const session = useSession()
  const { contacts } = useContactDirectory()
  const routed = useLocation().state as SplitLocationState | null
  const unsent = routed?.unsent ?? []
  const back = routed?.created ? () => navigate(REQUESTS_PATH, { replace: true }) : historyBack
  const { record, view, loaded } = useSplitPage(session, index)
  const flow = useScreenFlow(
    { cancelled: () => navigate(REQUESTS_PATH, { replace: true }) },
    (latest) => openSplitPageFlow({ session, index, unsent }, latest),
  )
  const s = useStore(flow.state)
  const today = useStore(session.page.wallClock, localDay)
  const failedLine = (kind: SplitPageFailure["kind"], line: string) =>
    s.failed?.kind === kind
      ? (s.failed.code &&
          errorCopy(new WalletError(s.failed.code, undefined, { data: s.failed.data }))) ||
        line
      : undefined
  const resendFailed = failedLine("resend", copy.notSent)
  const request = !!record && isSplitRequest(record)
  const anyAmount = !!record && isAnyAmountRequest(record)
  const {
    copied,
    copy: copyLink,
    share,
  } = useLinkSharing(session.page, s.url, request ? linkCopy.shareTitle : copy.shareTitle)
  const phone = usePhoneLayout()
  const [full, setFull] = useState(false)

  const panel = (title: string, body: ReactNode) => (
    <SecondaryPage
      title={title}
      back={{ label: copy.back, onClick: back }}
      width="form"
      className="ww-receive"
    >
      <div className={`ww-receive__body ${styles.body}`}>{body}</div>
    </SecondaryPage>
  )

  if (!record || !view)
    return loaded ? <Navigate to={REQUESTS_PATH} replace /> : panel(copy.untitled, null)

  const usd = (atomic: bigint) => usdCents({ atomic, decimals: record.token.decimals })
  const named = (who: ShareWho) =>
    "tag" in who
      ? taggedPayerName(who.tag, contacts)
      : "name" in who
      ? who.name
      : "address" in who
      ? shortL1Addr(who.address)
      : copy.someone
  const line = (first: string | undefined, second: string | undefined) =>
    first && second ? fmt(copy.line, { first, second }) : first ?? second
  const tagLine = (who: ShareWho) => ("tag" in who ? fmt(copy.tag, { tag: who.tag }) : undefined)
  const avatar = (who: ShareWho) =>
    "address" in who || "open" in who ? (
      <IconCircle name="wallet" size={32} glyphSize={16} />
    ) : (
      <GradientInitialAvatar
        name={named(who)}
        colors={"tag" in who ? avatarColors(who.tag) : undefined}
        size={32}
      />
    )

  const paidRow = (row: SplitShareRow) => {
    const at = row.at === undefined ? undefined : rowTimestamp(row.at, today)
    const how =
      row.status === "paidOutside"
        ? line(row.method && payWayName(row.method), copy.confirmedByYou)
        : row.via === "wallet"
        ? line(copy.cryptoWallet, at)
        : line(tagLine(row.who), at)
    return (
      <SettingsRow
        key={row.share}
        leading={avatar(row.who)}
        label={named(row.who)}
        labelSize={14}
        description={how}
        trailing={
          !anyAmount && (
            <span className={styles.paid}>{fmt(copy.plus, { amount: usd(row.amount) })}</span>
          )
        }
      />
    )
  }

  const chip = (title: string, onClick: () => void) => (
    <button
      type="button"
      className={`zkm-btn-reset zkm-pressable zkm-activity-action zkm-activity-action--neutral ${styles.rowAction}`}
      disabled={s.busy}
      onClick={onClick}
    >
      {title}
    </button>
  )

  const owingRow = (row: SplitShareRow) => {
    const { method } = row
    const description =
      row.status === "claimed"
        ? method
          ? view.even
            ? fmt(copy.saysPaid, { method: payWayInline(method) })
            : fmt(copy.saysPaidAmount, { amount: usd(row.amount), method: payWayInline(method) })
          : copy.saysPaidAnotherWay
        : s.unsent.includes(row.share)
        ? copy.notSent
        : line(tagLine(row.who), copy.hasntPaid)
    const trailing =
      row.status === "claimed" ? (
        chip(copy.confirm, () => flow.openConfirm(row.share))
      ) : s.unsent.includes(row.share) ? (
        chip(copy.sendAgain, () => void flow.resend(row.share))
      ) : view.even ? undefined : (
        <span className={styles.owed}>{usd(row.amount)}</span>
      )
    return (
      <SettingsRow
        key={row.share}
        leading={avatar(row.who)}
        label={named(row.who)}
        labelSize={14}
        description={description}
        trailing={trailing}
      />
    )
  }

  const hasWays = (record.payDetails?.methods.length ?? 0) > 0
  const each = record.shares[0]?.amountAtomic ?? 0n
  // A request link's split reads as the request link it is: one open place, and no bill.
  const eyebrow = request
    ? linkCopy.scanToPay
    : view.even
    ? copy.scanToPayShare
    : copy.scanToPayYours
  const howToPay = request
    ? hasWays
      ? linkCopy.howToPay
      : linkCopy.howToPayNoWays
    : view.even
    ? fmt(hasWays ? copy.eachPays : copy.eachPaysNoWays, { each: usd(each) })
    : hasWays
    ? copy.ownAmount
    : copy.ownAmountNoWays
  const percent = view.owed > 0n ? Number((view.paid * 1000n) / view.owed) / 10 : 0
  const { sheet } = s
  const confirming =
    sheet?.kind === "confirm" ? view.owing.find((row) => row.share === sheet.share) : undefined

  return (
    <>
      {panel(
        record.note || (request ? linkCopy.untitled : copy.untitled),
        <>
          <section className={styles.card}>
            {!request && (
              <div className={styles.summary}>
                <div className={styles.progressHead}>
                  <b>
                    {view.everyonePaid
                      ? copy.everyonePaid
                      : fmt(copy.paidCount, { paid: view.paidCount, count: view.count })}
                  </b>
                  <span>
                    {fmtNodes(copy.paidOfOwed, {
                      paid: <b className={styles.paid}>{usd(view.paid)}</b>,
                      owed: usd(view.owed),
                    })}
                  </span>
                </div>
                <div className={styles.bar}>
                  <span style={{ width: `${percent}%` }} />
                </div>
              </div>
            )}
            <div className={styles.rows}>
              {view.paidRows.map(paidRow)}
              {view.paidRows.length > 0 &&
                (view.owing.length > 0 || view.openAmounts.length > 0) && (
                  <hr className={styles.rule} />
                )}
              {view.owing.map(owingRow)}
              {request
                ? view.openAmounts.map((amount, i) => (
                    <SettingsRow
                      key={i}
                      leading={<IconCircle name="link" size={32} glyphSize={16} />}
                      label={linkCopy.anyoneCanPay}
                      labelSize={14}
                      trailing={!anyAmount && <span className={styles.owed}>{usd(amount)}</span>}
                    />
                  ))
                : view.even
                ? view.openAmounts.length > 0 && (
                    <SettingsRow
                      leading={<IconCircle name="link" size={32} glyphSize={16} />}
                      label={
                        view.openAmounts.length === 1
                          ? copy.openPlace
                          : fmt(copy.openPlaces, { count: view.openAmounts.length })
                      }
                      labelSize={14}
                    />
                  )
                : view.openAmounts.map((amount, i) => (
                    <SettingsRow
                      key={i}
                      leading={<IconCircle name="link" size={32} glyphSize={16} />}
                      label={copy.anyoneCanPay}
                      labelSize={14}
                      trailing={<span className={styles.owed}>{usd(amount)}</span>}
                    />
                  ))}
            </div>
          </section>
          {resendFailed && <span className="ww-receive__error">{resendFailed}</span>}
          {view.cancelled ? (
            <InfoBox>{copy.cancelled}</InfoBox>
          ) : view.everyonePaid ? (
            <>
              <span className={`ww-receive__hint ${styles.fullyPaid}`}>
                <Icon name="check-circle" size={16} />
                {request ? linkCopy.paid : copy.fullyPaid}
              </span>
              <PrimaryGradientButton title={copy.done} onClick={back} />
            </>
          ) : (
            <>
              <div className="ww-request-anyone__code">
                <button
                  type="button"
                  className={`zkm-btn-reset ww-request-anyone__qr${
                    s.url ? "" : " ww-deposit-sheet__qr--pulse"
                  }`}
                  aria-label={copy.fullScreen}
                  disabled={!s.url}
                  onClick={() => setFull(true)}
                >
                  {s.url && <StyledQr value={s.url} icon={CODE_LOGO} label={eyebrow} size={128} />}
                </button>
                <span className="ww-request-anyone__text">
                  <b>{eyebrow}</b>
                  <span>{howToPay}</span>
                  <span className={styles.links}>
                    <button
                      type="button"
                      className="zkm-btn-reset zkm-gradient-link ww-receive__full"
                      disabled={!s.url}
                      onClick={() => setFull(true)}
                    >
                      <Icon name="qr-code" size={14} />
                      {copy.fullScreen}
                    </button>
                    {!phone && (
                      <button
                        type="button"
                        className="zkm-btn-reset zkm-gradient-link ww-receive__full"
                        disabled={!s.url}
                        onClick={() => void share()}
                      >
                        <Icon name="share" size={14} />
                        {copy.share}
                      </button>
                    )}
                  </span>
                </span>
              </div>
              <div className={styles.actions}>
                <PrimaryGradientButton
                  title={copy.cancel}
                  buttonStyle="danger"
                  onClick={flow.openCancel}
                />
                {phone ? (
                  <PrimaryGradientButton
                    title={copy.share}
                    leadingIcon="share"
                    isDisabled={!s.url}
                    onClick={() => void share()}
                  />
                ) : (
                  <PrimaryGradientButton
                    title={copied ? copy.copied : copy.copyLink}
                    leadingIcon={copied ? "check" : "copy"}
                    isDisabled={!s.url}
                    onClick={() => void copyLink()}
                  />
                )}
              </div>
            </>
          )}
        </>,
      )}
      {confirming && (
        <ConfirmShareModal
          name={named(confirming.who)}
          amount={usd(confirming.amount)}
          method={confirming.method}
          busy={s.busy}
          failure={failedLine("confirm", copy.confirmFailed)}
          onConfirm={() => void flow.confirm()}
          onClose={flow.close}
        />
      )}
      {s.sheet?.kind === "cancel" && (
        <CancelSplitModal
          busy={s.busy}
          failure={failedLine("cancel", copy.cancelFailed)}
          onCancel={() => void flow.cancel()}
          onClose={flow.close}
        />
      )}
      {full &&
        s.url &&
        createPortal(
          <div className="ww-receive-full" role="dialog" aria-label={eyebrow}>
            <div className="ww-receive-full__bar">
              <BrandLockup />
              <TopNavIconButton
                variant="sheet"
                icon="x"
                ariaLabel={copy.close}
                onClick={() => setFull(false)}
              />
            </div>
            <div className="ww-receive__card">
              <span className="ww-receive__eyebrow">{eyebrow}</span>
              <span className="ww-receive__qr">
                <StyledQr value={s.url} icon={CODE_LOGO} label={eyebrow} size={236} />
              </span>
            </div>
          </div>,
          document.body,
        )}
    </>
  )
}
