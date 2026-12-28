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
  QrShareCard,
  SettingsRow,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { WalletError } from "@obsidion/core/errors"
import { useStore } from "@obsidion/front-core/react"
import { localDay } from "@obsidion/wallet-features/dateLabels"
import { errorCopy } from "@obsidion/wallet-features/errorCatalog"
import { usdCents } from "@obsidion/wallet-features/money"
import { payWayInline, payWayName } from "@obsidion/wallet-features/flows/payDetails/payWays"
import {
  paidPercent,
  shareWhoTitle,
  type ShareWho,
  type SplitShareRow,
} from "@obsidion/wallet-features/flows/splits/splitPage"
import {
  openSplitPageFlow,
  type SplitPageFailure,
} from "@obsidion/wallet-features/flows/splits/splitPageFlow"
import { useSplitPage } from "@obsidion/wallet-features/flows/splits/useSplitPage"
import { REQUESTS_PATH } from "@obsidion/wallet-features/requests/nonContactView"
import { codeWords, shareLine } from "@obsidion/wallet-features/splits/shareWords"
import { isSavedPayerTag } from "@obsidion/wallet-features/splits/splitPayer"
import copy from "@obsidion/wallet-features/splits/SplitScreen/SplitScreen.copy"
import { fmt, fmtNodes } from "../../../lib/fmt"
import { useContactDirectory } from "../../../session/contacts"
import type { SplitLocationState } from "../../../session/routeStates"
import { useSession } from "../../../session/session"
import { BrandLockup } from "../../parts/BrandLockup"
import { rowTimestamp } from "../../parts/format"
import { useBack, useLinkSharing } from "../../parts/hooks"
import { StyledQr } from "../../parts/StyledQr"
import { usePhoneLayout } from "../../parts/usePhoneLayout"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { CODE_LOGO } from "../../receive/ReceiveCodeFace"
import { CancelRequestSheet } from "../../parts/CancelRequestSheet/CancelRequestSheet"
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
  const { copied, copy: copyLink, share } = useLinkSharing(session.page, s.url, copy.shareTitle)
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
  const lineOf = (row: SplitShareRow) =>
    shareLine({
      status: row.status,
      ...(row.via && { via: row.via }),
      ...("tag" in row.who && { tag: row.who.tag }),
      ...(row.at !== undefined && { at: rowTimestamp(row.at, today) }),
      amount: usd(row.amount),
      ...(row.method && {
        method: { name: payWayName(row.method), inline: payWayInline(row.method) },
      }),
      unsent: s.unsent.includes(row.share),
      even: view.even,
    })
  const avatar = (who: ShareWho) =>
    "address" in who || "open" in who ? (
      <IconCircle name="wallet" size={32} glyphSize={16} />
    ) : (
      <GradientInitialAvatar
        name={shareWhoTitle(who, contacts)}
        tone={"tag" in who && isSavedPayerTag(who.tag, contacts) ? "friend" : "other"}
        size={32}
      />
    )

  const paidRow = (row: SplitShareRow) => (
    <SettingsRow
      key={row.share}
      leading={avatar(row.who)}
      label={shareWhoTitle(row.who, contacts)}
      labelSize={14}
      description={lineOf(row)}
      trailing={<span className={styles.paid}>{fmt(copy.plus, { amount: usd(row.amount) })}</span>}
    />
  )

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
        label={shareWhoTitle(row.who, contacts)}
        labelSize={14}
        description={lineOf(row)}
        trailing={trailing}
      />
    )
  }

  const hasWays = (record.payDetails?.methods.length ?? 0) > 0
  const each = record.shares[0]?.amountAtomic ?? 0n
  const code = codeWords(view.even ? usd(each) : undefined, hasWays)
  const percent = paidPercent(view.paid, view.owed)
  const { sheet } = s
  const confirming =
    sheet?.kind === "confirm" ? view.owing.find((row) => row.share === sheet.share) : undefined

  return (
    <>
      {panel(
        record.note || copy.untitled,
        <>
          <section className={styles.card}>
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
            <div className={styles.rows}>
              {view.paidRows.map(paidRow)}
              {view.paidRows.length > 0 &&
                (view.owing.length > 0 || view.openAmounts.length > 0) && (
                  <hr className={styles.rule} />
                )}
              {view.owing.map(owingRow)}
              {view.even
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
                {copy.fullyPaid}
              </span>
              <PrimaryGradientButton title={copy.done} onClick={back} />
            </>
          ) : (
            <>
              <QrShareCard
                code={
                  s.url && <StyledQr value={s.url} icon={CODE_LOGO} label={code.title} size={144} />
                }
                title={code.title}
                body={code.body}
                expandLabel={copy.fullScreen}
                codeLabel={copy.fullScreen}
                onExpand={() => setFull(true)}
                shareLabel={phone ? undefined : copy.share}
                onShare={phone ? undefined : () => void share()}
                pending={!s.url}
              />
              <div className={styles.actions}>
                <PrimaryGradientButton
                  title={copy.cancel}
                  buttonStyle="secondary"
                  onClick={flow.openCancel}
                />
                {phone ? (
                  <PrimaryGradientButton
                    title={copy.share}
                    leadingIcon="arrow-square-out"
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
          name={shareWhoTitle(confirming.who, contacts)}
          amount={usd(confirming.amount)}
          method={confirming.method}
          busy={s.busy}
          failure={failedLine("confirm", copy.confirmFailed)}
          onConfirm={() => void flow.confirm()}
          onClose={flow.close}
        />
      )}
      {s.sheet?.kind === "cancel" && (
        <CancelRequestSheet
          busy={s.busy}
          failure={failedLine("cancel", copy.cancelFailed)}
          onCancel={() => void flow.cancel()}
          onClose={flow.close}
        />
      )}
      {full &&
        s.url &&
        createPortal(
          <div className="ww-receive-full" role="dialog" aria-label={code.title}>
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
              <span className="ww-receive__eyebrow">{code.title}</span>
              <span className="ww-receive__qr">
                <StyledQr value={s.url} icon={CODE_LOGO} label={code.title} size={236} />
              </span>
            </div>
          </div>,
          document.body,
        )}
    </>
  )
}
