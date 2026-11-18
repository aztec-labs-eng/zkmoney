import { useMemo, useState } from "react"
import { Navigate, useLocation, useParams } from "react-router-dom"
import {
  buildRequestShareUrl,
  splitView,
  useStore,
  type Splits,
  type SplitShareView,
} from "@obsidion/front-core"
import {
  ActivityListRow,
  GradientText,
  InfoBox,
  PrimaryGradientButton,
  SheetShell,
  TopNavIconButton,
  type StatusLabel,
  type TransactionRowAction,
} from "@obsidion/web-ds"
import { errorCopy } from "../../../../errors/catalog"
import { fmt } from "../../../../lib/fmt"
import { useSession } from "../../../../session/session"
import { usdAtomic } from "../../../../ui/format"
import { useBack, useLinkSharing } from "../../../../ui/hooks"
import { usePhoneLayout } from "../../../../ui/usePhoneLayout"
import { REQUESTS_PATH } from "../../nonContactView"
import { requestLinkOrigin } from "../../requestLinkCreation"
import { requestShareText } from "../../shareView"
import { useShortRequestLink } from "../../shortRequestLink"
import type { SplitScreenState } from "../splitPath"
import { sendShare, splitActions } from "../splitSave"
import copy from "./SplitScreen.copy"
import styles from "./SplitScreen.module.css"

/** A split bill's page, at /requests/split/:index: what is paid back, and each share's status. */
export function SplitScreen() {
  const { splits } = useSession()
  if (!splits) return <Navigate to={REQUESTS_PATH} replace />
  return <SplitPage splits={splits} />
}

const STATUS_LABEL: Record<SplitShareView["status"], StatusLabel> = {
  paid: "Paid",
  paidOutside: "Paid",
  waiting: "Owes you",
  toConfirm: "To confirm",
  declined: "Cancelled",
  cancelled: "Cancelled",
}

type Busy = { share: number; action: "mark" | "send" }

function SplitPage({ splits }: { splits: Splits }) {
  const session = useSession()
  const back = useBack(REQUESTS_PATH)
  const index = Number(useParams().index)
  const routed = useLocation().state as SplitScreenState | null
  const [ready, setReady] = useState(!!routed?.ready)
  const [unsent, setUnsent] = useState<readonly number[]>(routed?.unsent ?? [])
  const [confirming, setConfirming] = useState<number>()
  const [busy, setBusy] = useState<Busy>()
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<unknown>()
  const record = useStore(splits.view, (set) => set.records.find((r) => r.index === index))
  const loaded = useStore(splits.view, (set) => set.loaded)
  const requests = useStore(session.requests.view)
  const operationId = record?.operationId
  const saveFailed = useStore(
    session.operations.view,
    (ops) =>
      !!operationId && ops.records.find((r) => r.operationId === operationId)?.state === "failed",
  )
  const actions = useMemo(() => splitActions(session, splits), [session, splits])
  const view = useMemo(() => record && splitView(record, requests), [record, requests])

  const run = async (next: Busy | "save", action: () => Promise<void>) => {
    setFailure(undefined)
    if (next === "save") setSaving(true)
    else setBusy(next)
    try {
      await action()
      return true
    } catch (e) {
      setFailure(e)
      return false
    } finally {
      setBusy(undefined)
      setSaving(false)
    }
  }

  const title = record?.note || copy.title
  const head = (
    <div className="ww-panel__head ww-modal__head">
      <span className="ww-modal__head-slot">
        <TopNavIconButton icon="arrow-left" ariaLabel={copy.back} onClick={back} />
      </span>
      <span className="ww-modal__head-title">
        <GradientText size={24} weight={700}>
          {title}
        </GradientText>
      </span>
      <span className="ww-modal__head-slot" />
    </div>
  )
  if (!view) {
    return (
      <div className="ww-panel ww-receive">
        {head}
        <div className="ww-panel__scroll ww-receive__body">
          {loaded && <p className={styles.label}>{copy.missing}</p>}
        </div>
      </div>
    )
  }

  const { decimals } = view.split.token
  const owed = usdAtomic(view.owedAtomic, decimals)
  const waiting = view.shares.filter((s) => s.status === "waiting").length
  const confirm = view.toConfirmCount
  const sub = confirm
    ? fmt(waiting ? copy.toConfirmToGo : copy.toConfirm, { owed, confirm, count: waiting })
    : waiting
    ? fmt(copy.toGo, { owed, count: waiting })
    : fmt(copy.settled, { owed })

  const rows = (
    <div className={styles.people}>
      {view.shares.map((share) => (
        <ShareRow
          key={share.share}
          share={share}
          decimals={decimals}
          ready={ready}
          unsent={unsent.includes(share.share)}
          confirming={confirming === share.share}
          busy={busy?.share === share.share ? busy.action : undefined}
          onMark={() => setConfirming(share.share)}
          onCancelMark={() => setConfirming(undefined)}
          onConfirmMark={() =>
            void run({ share: share.share, action: "mark" }, async () => {
              await actions.markPaid(index, share.share)
              setConfirming(undefined)
            })
          }
          onSendAgain={() =>
            void run({ share: share.share, action: "send" }, async () => {
              if (!share.request) return
              await sendShare(session, share.request)
              setUnsent((list) => list.filter((s) => s !== share.share))
            })
          }
        />
      ))}
      {failure !== undefined && (
        <p className={styles.error}>{errorCopy(failure) ?? copy.actionFailed}</p>
      )}
    </div>
  )

  return (
    <div className="ww-panel ww-receive">
      {head}
      <div className="ww-panel__scroll ww-receive__body">
        {ready ? (
          <SheetShell
            hero="success"
            title={copy.ready}
            lead={fmt(view.shares.length === 1 ? copy.readyLeadOne : copy.readyLead, {
              note: title,
              owed,
              count: view.shares.length,
            })}
            primary={{ label: copy.view, onClick: () => setReady(false) }}
          >
            {rows}
          </SheetShell>
        ) : (
          <>
            <div className={styles.head}>
              <span className={styles.label}>{copy.paidBack}</span>
              <GradientText size={40} weight={700}>
                {usdAtomic(view.paidAtomic, decimals)}
              </GradientText>
              <span className={styles.label}>{sub}</span>
            </div>
            <progress
              className={styles.progress}
              value={Number(view.paidAtomic)}
              max={Number(view.owedAtomic)}
              aria-label={copy.paidBack}
            />
            {saveFailed && (
              <>
                <InfoBox title={copy.notSavedTitle}>{copy.notSaved}</InfoBox>
                <PrimaryGradientButton
                  title={copy.saveAgain}
                  buttonStyle="secondary"
                  isLoading={saving}
                  onClick={() => void run("save", () => actions.saveAgain(index))}
                />
              </>
            )}
            {rows}
          </>
        )}
      </div>
    </div>
  )
}

/** One share: who owes it, how it stands, and what the requester can do about it. */
function ShareRow({
  share,
  decimals,
  ready,
  unsent,
  confirming,
  busy,
  onMark,
  onCancelMark,
  onConfirmMark,
  onSendAgain,
}: {
  share: SplitShareView
  decimals: number
  /** Request ready: only handing out links and sending again. */
  ready: boolean
  unsent: boolean
  confirming: boolean
  busy?: Busy["action"]
  onMark: () => void
  onCancelMark: () => void
  onConfirmMark: () => void
  onSendAgain: () => void
}) {
  const session = useSession()
  const phone = usePhoneLayout()
  const ownTag = useStore(session.identity, (s) => s.value?.handle) ?? ""
  const { request, payer, status } = share
  const isTag = "tag" in payer
  const code = useMemo(() => {
    if (isTag || !request || status !== "waiting") return undefined
    const url = buildRequestShareUrl(request, ownTag, requestLinkOrigin(session.network))
    return url ? { requestId: request.id, url, amount: request.amount } : undefined
  }, [isTag, request, status, ownTag, session.network])
  const shortLink = useShortRequestLink(code)
  const sharing = useLinkSharing(
    shortLink.url,
    copy.shareTitle,
    requestShareText(request?.amount ?? 0),
  )

  const line =
    status === "waiting"
      ? isTag
        ? unsent
          ? copy.shares.notSent
          : copy.shares.inZkMoney
        : copy.shares.ownLink
      : status === "toConfirm"
      ? fmt(copy.shares.toConfirm, { tag: request?.claimedPaid?.by ?? "" })
      : copy.shares[status]
  const rowActions: TransactionRowAction[] = []
  if (status === "waiting" && confirming) {
    rowActions.push(
      { title: copy.notNow, onClick: onCancelMark, isDisabled: busy === "mark" },
      {
        title: copy.confirmPaid,
        actionStyle: "gradient",
        isLoading: busy === "mark",
        onClick: onConfirmMark,
      },
    )
  } else if (status === "waiting") {
    if (code)
      rowActions.push({
        title: phone ? copy.shareLink : sharing.copied ? copy.copied : copy.copyLink,
        icon: phone ? "share" : sharing.copied ? "check" : "copy",
        actionStyle: ready ? "gradient" : "neutral",
        onClick: () => {
          shortLink.publish()
          void (phone ? sharing.share() : sharing.copy())
        },
      })
    if (isTag && unsent)
      rowActions.push({ title: copy.sendAgain, isLoading: busy === "send", onClick: onSendAgain })
    if (!ready) rowActions.push({ title: copy.markPaid, onClick: onMark })
  } else if (status === "toConfirm") {
    // The payer's claim is the prompt, so Confirm marks it paid with no second step.
    rowActions.push({
      title: copy.confirm,
      actionStyle: "gradient",
      isLoading: busy === "mark",
      onClick: onConfirmMark,
    })
  }

  return (
    <>
      <ActivityListRow
        counterparty={isTag ? `@${payer.tag}` : payer.name}
        timestamp={line}
        amount={usdAtomic(share.amountAtomic, decimals)}
        statusLabel={STATUS_LABEL[status]}
        actions={rowActions}
      />
      {shortLink.status === "failed" && <p className={styles.error}>{copy.linkFailed}</p>}
    </>
  )
}
