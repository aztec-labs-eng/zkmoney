import { useState } from "react"
import { createPortal } from "react-dom"
import { Navigate, useParams } from "react-router-dom"
import {
  GradientInitialAvatar,
  Icon,
  IconCircle,
  InfoBox,
  PrimaryGradientButton,
  SecondaryPage,
  SettingsRow,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { WalletError } from "@obsidion/core/errors"
import type { PaymentRequest } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { localDay } from "@obsidion/wallet-features/dateLabels"
import { errorCopy } from "@obsidion/wallet-features/errorCatalog"
import { usdCents } from "@obsidion/wallet-features/money"
import { payWayInline, payWayName } from "@obsidion/wallet-features/flows/payDetails/payWays"
import { usePayWays } from "@obsidion/wallet-features/flows/payDetails/usePayWays"
import { requestLinkRow, type ShareWho } from "@obsidion/wallet-features/flows/splits/splitPage"
import { openRequestLinkPageFlow } from "@obsidion/wallet-features/flows/splits/requestLinkPageFlow"
import { REQUESTS_PATH } from "@obsidion/wallet-features/requests/nonContactView"
import { isSavedPayerTag, taggedPayerName } from "@obsidion/wallet-features/splits/splitPayer"
import splitCopy from "@obsidion/wallet-features/splits/SplitScreen/SplitScreen.copy"
import copy from "@obsidion/wallet-features/splits/RequestLinkScreen/RequestLinkScreen.copy"
import { fmt } from "../../../lib/fmt"
import { useContactDirectory } from "../../../session/contacts"
import { useSession } from "../../../session/session"
import { BrandLockup } from "../../parts/BrandLockup"
import { rowTimestamp, shortL1Addr } from "../../parts/format"
import { useBack, useLinkSharing } from "../../parts/hooks"
import { StyledQr } from "../../parts/StyledQr"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { CODE_LOGO } from "../../receive/ReceiveCodeFace"
import { CancelRequestLinkModal } from "../../requests/CancelRequestLinkModal"
import { useRequestLinkUrl } from "../../requests/useRequestLinkUrl"
import { ConfirmShareModal } from "../ConfirmShareModal/ConfirmShareModal"
import styles from "./RequestLinkScreen.module.css"

/**
 * A request link's page, routed at /request-links/:id, laid out as a split's: who paid it, or the
 * payment its payer says they made another way to confirm, and the link to share.
 */
export function RequestLinkScreen() {
  const id = useParams().id ?? ""
  const back = useBack(REQUESTS_PATH)
  const session = useSession()
  const feed = useStore(session.feed)
  const request = feed.requests.find((r) => r.id === id)
  if (request) return <RequestLinkPage request={request} back={back} />
  if (feed.requestsLoaded) return <Navigate to={REQUESTS_PATH} replace />
  return (
    <SecondaryPage
      title={copy.untitled}
      back={{ label: copy.back, onClick: back }}
      width="form"
      className="ww-receive"
    >
      <div className={`ww-receive__body ${styles.body}`} />
    </SecondaryPage>
  )
}

function RequestLinkPage({ request, back }: { request: PaymentRequest; back: () => void }) {
  const session = useSession()
  const feed = useStore(session.feed)
  const { contacts } = useContactDirectory()
  const { details } = usePayWays(session)
  const methods = details?.methods ?? []
  const handle = useStore(session.identity, (identity) => identity.value?.handle)
  const today = useStore(session.page.wallClock, localDay)
  const flow = useScreenFlow({}, () => openRequestLinkPageFlow({ session, requestId: request.id }))
  const s = useStore(flow.state)
  const link = useRequestLinkUrl(request, handle ?? "")
  const sharing = useLinkSharing(session.page, link.url, copy.shareTitle)
  const copyLink = () => {
    link.publish()
    return sharing.copy()
  }
  const share = () => {
    link.publish()
    return sharing.share()
  }
  const [full, setFull] = useState(false)
  const [cancelling, setCancelling] = useState(false)

  const row = requestLinkRow(request, {
    deposits: feed.deposits.records,
    rows: feed.rows.records,
    methods,
  })
  const decimals = request.tokenDecimals ?? 6
  const usd = (atomic: bigint) => usdCents({ atomic, decimals })
  const named = (who: ShareWho) =>
    "tag" in who
      ? taggedPayerName(who.tag, contacts)
      : "name" in who
      ? who.name
      : "address" in who
      ? shortL1Addr(who.address)
      : splitCopy.someone
  const line = (first: string | undefined, second: string | undefined) =>
    first && second ? fmt(splitCopy.line, { first, second }) : first ?? second
  const avatar = (who: ShareWho) =>
    "address" in who || "open" in who ? (
      <IconCircle name={"open" in who ? "link" : "wallet"} />
    ) : (
      <GradientInitialAvatar
        name={named(who)}
        tone={"tag" in who && isSavedPayerTag(who.tag, contacts) ? "friend" : "other"}
        size={40}
      />
    )
  const anyAmount = row.amount === 0n
  const paid = row.status === "paid" || row.status === "paidOutside"
  const cancelled = request.status === "cancelled"
  const failure =
    s.failed &&
    ((s.failed.code &&
      errorCopy(new WalletError(s.failed.code, undefined, { data: s.failed.data }))) ||
      copy.confirmFailed)

  const payerRow = paid ? (
    <SettingsRow
      leading={avatar(row.who)}
      label={named(row.who)}
      labelSize={15}
      description={
        row.status === "paidOutside"
          ? line(row.method && payWayName(row.method), splitCopy.confirmedByYou)
          : line(
              row.via === "wallet"
                ? splitCopy.cryptoWallet
                : "tag" in row.who
                ? fmt(splitCopy.tag, { tag: row.who.tag })
                : undefined,
              row.at === undefined ? undefined : rowTimestamp(row.at, today),
            )
      }
      trailing={
        !anyAmount && (
          <span className={styles.paid}>{fmt(splitCopy.plus, { amount: usd(row.amount) })}</span>
        )
      }
    />
  ) : row.status === "claimed" ? (
    <SettingsRow
      leading={avatar(row.who)}
      label={named(row.who)}
      labelSize={15}
      description={
        row.method
          ? anyAmount
            ? fmt(splitCopy.saysPaid, { method: payWayInline(row.method) })
            : fmt(splitCopy.saysPaidAmount, {
                amount: usd(row.amount),
                method: payWayInline(row.method),
              })
          : splitCopy.saysPaidAnotherWay
      }
      trailing={
        !cancelled && (
          <button
            type="button"
            className={`zkm-btn-reset zkm-pressable zkm-activity-action zkm-activity-action--neutral ${styles.rowAction}`}
            disabled={s.busy}
            onClick={flow.openConfirm}
          >
            {splitCopy.confirm}
          </button>
        )
      }
    />
  ) : (
    <SettingsRow
      icon="link"
      label={copy.anyoneCanPay}
      labelSize={14}
      trailing={!anyAmount && <span className={styles.owed}>{usd(row.amount)}</span>}
    />
  )

  const open = !paid && !cancelled
  // The requester cancelled it here: on to Requests, as a split's page goes.
  if (cancelling && cancelled) return <Navigate to={REQUESTS_PATH} replace />
  return (
    <>
      <SecondaryPage
        title={request.note || copy.untitled}
        back={{ label: copy.back, onClick: back }}
        width="form"
        className="ww-receive"
      >
        <div className={`ww-receive__body ${styles.body}`}>
          <section className={styles.card}>{payerRow}</section>
          {cancelled ? (
            <InfoBox>{copy.cancelled}</InfoBox>
          ) : paid ? (
            <>
              <span className={`ww-receive__hint ${styles.fullyPaid}`}>
                <Icon name="check-circle" size={16} />
                {copy.paid}
              </span>
              <PrimaryGradientButton title={copy.done} onClick={back} />
            </>
          ) : (
            <>
              <div className="ww-request-anyone__code">
                <button
                  type="button"
                  className={`zkm-btn-reset ww-request-anyone__qr${
                    link.url ? "" : " ww-deposit-sheet__qr--pulse"
                  }`}
                  aria-label={copy.fullScreen}
                  disabled={!link.url}
                  onClick={() => setFull(true)}
                >
                  {link.url && (
                    <StyledQr value={link.url} icon={CODE_LOGO} label={copy.scanToPay} size={128} />
                  )}
                </button>
                <span className="ww-request-anyone__text">
                  <b>{copy.scanToPay}</b>
                  <span>{methods.length > 0 ? copy.howToPay : copy.howToPayNoWays}</span>
                  <span className={styles.links}>
                    <button
                      type="button"
                      className="zkm-btn-reset zkm-gradient-link ww-receive__full"
                      disabled={!link.url}
                      onClick={() => setFull(true)}
                    >
                      <Icon name="qr-code" size={14} />
                      {copy.fullScreen}
                    </button>
                    <button
                      type="button"
                      className="zkm-btn-reset zkm-gradient-link ww-receive__full"
                      disabled={!link.url}
                      onClick={() => void share()}
                    >
                      <Icon name="share" size={14} />
                      {copy.share}
                    </button>
                  </span>
                </span>
              </div>
              <div className={styles.actions}>
                <PrimaryGradientButton
                  title={copy.cancel}
                  buttonStyle="secondary"
                  onClick={() => setCancelling(true)}
                />
                <PrimaryGradientButton
                  title={sharing.copied ? copy.copied : copy.copyLink}
                  leadingIcon={sharing.copied ? "check" : "copy"}
                  isDisabled={!link.url}
                  onClick={() => void copyLink()}
                />
              </div>
            </>
          )}
        </div>
      </SecondaryPage>
      {s.confirming && row.status === "claimed" && (
        <ConfirmShareModal
          name={named(row.who)}
          amount={usd(row.amount)}
          method={row.method}
          busy={s.busy}
          failure={failure || undefined}
          onConfirm={() => void flow.confirm()}
          onClose={flow.close}
        />
      )}
      {cancelling && open && (
        <CancelRequestLinkModal requestId={request.id} onClose={() => setCancelling(false)} />
      )}
      {full &&
        link.url &&
        createPortal(
          <div className="ww-receive-full" role="dialog" aria-label={copy.scanToPay}>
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
              <span className="ww-receive__eyebrow">{copy.scanToPay}</span>
              <span className="ww-receive__qr">
                <StyledQr value={link.url} icon={CODE_LOGO} label={copy.scanToPay} size={236} />
              </span>
            </div>
          </div>,
          document.body,
        )}
    </>
  )
}
