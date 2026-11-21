/** A red envelope link's screen: the envelope, opening one share, its reveal, and the group's shares under it. */
import { useNavigate } from "react-router-dom"
import { WalletError } from "@obsidion/core/errors"
import { useStore } from "@obsidion/front-core/react"
import type { RedEnvelopeLink } from "@obsidion/sdk"
import { CopyableLinkRow, PrimaryGradientButton, Spinner } from "@obsidion/web-ds"
import { errorCopy, errorMessage } from "../../../errors/catalog"
import { showReportableError } from "../../../errors/errorModal"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { useLinkSharing } from "../../../ui/hooks"
import { useScreenFlow } from "../../../ui/useScreenFlow"
import { redEnvelopeShareUrl } from "../../shortLinks"
import { EnvelopeArt } from "../EnvelopeArt/EnvelopeArt"
import { GroupList } from "../GroupList/GroupList"
import { clock, envelopeAmount, envelopeScene, expiresAt, openedCount } from "../redEnvelope"
import copy from "./EnvelopeScreen.copy"
import styles from "./EnvelopeScreen.module.css"
import { openEnvelopeFlow } from "./envelopeFlow"

export function EnvelopeScreen({
  link,
  fragment,
  account,
}: {
  link: RedEnvelopeLink
  /** The full link's fragment. */
  fragment: string
  /** A signed-in account is here: a visitor signs up to open a share. */
  account: boolean
}) {
  const navigate = useNavigate()
  const session = useSession()
  const flow = useScreenFlow({}, () => openEnvelopeFlow(session, fragment, account))
  const s = useStore(flow.state)
  const read = useStore(session.redEnvelope.snapshot(fragment))
  const now = useStore(session.page.seconds)
  const url = redEnvelopeShareUrl(link.seed, fragment)
  const sharing = useLinkSharing(url, copy.shareTitle, copy.shareText)

  if (read.status === "pending")
    return (
      <div className={styles.status}>
        <Spinner size={20} />
      </div>
    )
  if (read.status === "failed") {
    // The read is polled, so an envelope still on its way shows once its open lands.
    const notOpenYet =
      read.error instanceof WalletError && read.error.code === "redEnvelope.notOpenYet"
    const known = errorCopy(read.error)
    return (
      <div className={`${styles.status} ${styles.failed}`} data-testid="envelope-failed">
        {notOpenYet && <Spinner size={20} />}
        <p className={styles.muted}>{errorMessage(read.error)}</p>
        {known === undefined && (
          <button
            type="button"
            className={styles.details}
            onClick={() => showReportableError(read.error, "redEnvelope:read")}
          >
            {copy.details}
          </button>
        )}
      </div>
    )
  }

  const view = read.value
  const { config, state } = view
  const scene = envelopeScene(view, account, now)
  const opening = s.phase === "claiming" || s.phase === "waiting" || scene.kind === "opening"
  const share = s.share ?? (scene.kind === "opened" ? scene : undefined)
  const shown =
    share && (s.phase === "revealing" || s.phase === "revealed" || scene.kind === "opened")
  const rest = envelopeAmount(state.remaining)
  const done = () => navigate("/")
  const linkRow = (
    <CopyableLinkRow
      className={styles.link}
      url={url.replace(/^https?:\/\//, "")}
      copied={sharing.copied}
      onCopy={() => void sharing.copy()}
    />
  )
  const shareButton = (
    <PrimaryGradientButton
      title={copy.share}
      leadingIcon="share"
      onClick={() => void sharing.share()}
      testId="envelope-share"
    />
  )

  let art = <EnvelopeArt stage="closed" />
  let title: string = view.fromMe ? copy.yours : copy.forYou
  let lines: string[] = []
  let countdown: string | undefined
  let actions = null
  if (shown && share) {
    art = (
      <EnvelopeArt
        stage="open"
        share={share}
        animate={s.phase === "revealing"}
        onRevealed={flow.revealed}
      />
    )
    title = fmt(copy.got, { amount: envelopeAmount(share.amount) })
    lines = [copy.inBalance, ...(share.best ? [copy.bestSoFar] : [])]
    actions = (
      <>
        {view.fromMe && shareButton}
        <PrimaryGradientButton
          title={copy.done}
          buttonStyle={view.fromMe ? "secondary" : undefined}
          onClick={done}
          testId="envelope-done"
        />
      </>
    )
  } else if (opening) {
    art = <EnvelopeArt stage="wobble" />
    title = copy.opening
    if (s.phase === "claiming") lines = [s.sent ? copy.claimSent : copy.sending]
    else if (scene.kind !== "opening" || scene.at === undefined) lines = [copy.landed]
    else if (now < scene.at) {
      lines = [fmt(copy.waiting, { round: String(scene.round) })]
      countdown = clock(scene.at - now)
    } else lines = [copy.sealing, copy.sealingNote]
  } else if (scene.kind === "tooLate") {
    art = <EnvelopeArt stage="empty" />
    title = copy.tooLate
    lines = [view.mine ? copy.cameLate : fmt(copy.allTaken, { shares: String(config.shares) })]
    actions = <PrimaryGradientButton title={copy.done} onClick={done} testId="envelope-done" />
  } else if (scene.kind === "refunded") {
    title = copy.closed
    lines = [
      fmt(view.fromMe ? copy.refundedYours : copy.refunded, {
        amount: envelopeAmount(scene.amount),
      }),
    ]
    actions = <PrimaryGradientButton title={copy.done} onClick={done} testId="envelope-done" />
  } else if (scene.kind === "expired") {
    title = copy.closed
    const due = now >= scene.refundAt
    lines = due
      ? [fmt(view.fromMe ? copy.restYours : copy.rest, { amount: rest })]
      : [
          fmt(view.fromMe ? copy.restWaitsYours : copy.restWaits, {
            amount: rest,
            time: clock(scene.refundAt - now),
          }),
        ]
    actions =
      due && account ? (
        <PrimaryGradientButton
          title={fmt(view.fromMe ? copy.getBack : copy.sendBack, { amount: rest })}
          isLoading={s.refunding}
          onClick={() => void flow.refund()}
          testId="envelope-refund"
        />
      ) : null
  } else {
    lines = [fmt(copy.closesIn, { time: clock(expiresAt(config) - now) })]
    if (scene.kind === "sender") actions = shareButton
    else if (scene.kind === "visitor") {
      lines = [...lines, copy.visitorNote]
      actions = (
        <PrimaryGradientButton
          title={copy.signUp}
          onClick={() => navigate("/")}
          testId="envelope-signup"
        />
      )
    } else
      actions = (
        <PrimaryGradientButton
          title={copy.open}
          onClick={() => void flow.open()}
          testId="envelope-open"
        />
      )
  }

  const error = s.error ?? s.refundError
  return (
    <div className={styles.screen} data-testid="envelope-screen" data-scene={scene.kind}>
      <div className={styles.hero}>
        {art}
        <div className={styles.title} data-testid="envelope-title">
          {title}
        </div>
        {config.message && (
          <p className={styles.message}>{fmt(copy.message, { message: config.message })}</p>
        )}
        <div className={styles.progress}>
          {fmt(copy.progress, {
            opened: String(openedCount(view)),
            shares: String(config.shares),
            total: envelopeAmount(config.total),
          })}
        </div>
        {lines.map((line) => (
          <div key={line} className={styles.muted} data-testid="envelope-line">
            {line}
          </div>
        ))}
        {countdown && (
          <div className={styles.count} data-testid="envelope-countdown">
            {countdown}
          </div>
        )}
      </div>
      {error && <div className={styles.error}>{errorMessage(new WalletError(error))}</div>}
      {(scene.kind === "sender" || (view.fromMe && shown)) && linkRow}
      {actions && <div className={styles.actions}>{actions}</div>}
      <GroupList view={view} />
    </div>
  )
}
