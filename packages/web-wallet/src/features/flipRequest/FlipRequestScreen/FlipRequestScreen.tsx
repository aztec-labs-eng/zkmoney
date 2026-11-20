/**
 * A request link that offers a flip: the payer pays it, or flips for twice it or nothing; the requester waits and
 * shares it. Then the coin in the air until its drand round is out, and how it landed, for both sides.
 */
import { useMemo, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { WalletError } from "@obsidion/core/errors"
import {
  decodeRequestInline,
  exceedsBalance,
  normalizeTag,
  type RequestInlinePacket,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import {
  ConfirmationSheetDetailRow,
  ConfirmationSheetShell,
  CopyableLinkRow,
  GradientText,
  PrimaryGradientButton,
  Spinner,
} from "@obsidion/web-ds"
import { errorMessage } from "../../../errors/catalog"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { Modal } from "../../../ui/Modal"
import { useScreenFlow } from "../../../ui/useScreenFlow"
import { CoinToss } from "../../doubler/CoinToss/CoinToss"
import { countdown, doublerAmount } from "../../doubler/doubler"
import { DoublerCoin } from "../../doubler/DoublerCoin/DoublerCoin"
import shared from "../../doubler/doubler.module.css"
import { copyDoublerLink, shareDoublerLink } from "../../doubler/doublerShare"
import { requestAmountDisplay } from "../../requests/requestLink"
import { requestLinkOrigin } from "../../requests/requestLinkCreation"
import { flipWon, type FlipRole } from "../flipRequest"
import copy from "./FlipRequestScreen.copy"
import styles from "./FlipRequestScreen.module.css"
import { openFlipRequestFlow } from "./flipRequestFlow"

/** A link's request, when it offers a flip. */
function flipPacket(fragment: string): RequestInlinePacket | null {
  try {
    const packet = decodeRequestInline(fragment)
    const requesterTag = normalizeTag(packet.requesterTag)
    return packet.flipClassId && requesterTag ? { ...packet, requesterTag } : null
  } catch {
    return null
  }
}

/** The request link's fragment comes from the URL's hash, or a dev mock's `fragment`. */
export function FlipRequestScreen({ fragment: given }: { fragment?: string }) {
  const { hash } = useLocation()
  const fragment = given ?? hash.replace(/^#/, "")
  const packet = useMemo(() => flipPacket(fragment), [fragment])
  return (
    <div className={`ww-panel ${styles.panel}`}>
      <div className="ww-panel__head">
        <GradientText size={24} weight={700}>
          {copy.title}
        </GradientText>
      </div>
      <div className="ww-panel__scroll">
        {packet ? (
          <FlipRequestView key={fragment} fragment={fragment} packet={packet} />
        ) : (
          <p className={styles.status} data-testid="flip-request-unreadable">
            {copy.unreadable}
          </p>
        )}
      </div>
    </div>
  )
}

/** Amounts every line of the screen names. */
interface Terms extends Record<string, string> {
  tag: string
  amount: string
  double: string
  zero: string
}

function FlipRequestView({ fragment, packet }: { fragment: string; packet: RequestInlinePacket }) {
  const navigate = useNavigate()
  const session = useSession()
  const amount = packet.amountAtomic
  const flow = useScreenFlow({}, () => openFlipRequestFlow(session, fragment, amount))
  const s = useStore(flow.state)
  const read = useStore(session.flipRequest.snapshot(fragment))
  const now = useStore(session.page.seconds)
  const balance = useStore(session.balances.view)
  const [copied, setCopied] = useState(false)
  const tag = packet.requesterTag
  const terms: Terms = {
    tag,
    amount: doublerAmount(amount),
    double: doublerAmount(amount * 2n),
    zero: doublerAmount(0n),
  }

  if (read.status === "pending")
    return (
      <div className={styles.status}>
        <Spinner size={20} />
      </div>
    )
  if (read.status === "failed") return <p className={styles.status}>{errorMessage(read.error)}</p>

  const snapshot = read.value
  const { role } = snapshot
  const requester = role === "requester"
  const settled = snapshot.status === "heads" || snapshot.status === "tails"
  /** Someone else's flip on a request this account neither asked for nor flipped. */
  const watching = !requester && !snapshot.mine && (snapshot.status === "pending" || settled)

  if (s.heads !== undefined && (!s.airborne || s.landed))
    return (
      <FlipResult
        viewer={watching ? "watcher" : role}
        heads={s.heads}
        settled={settled}
        terms={terms}
        onDone={() => navigate(requester ? "/games" : "/")}
      />
    )

  if (s.airborne || snapshot.status === "pending") {
    const landsAt = snapshot.landsAt
    return (
      <div className={shared.screen}>
        <div className={styles.stage}>
          <CoinToss
            resting={s.proving}
            landing={s.heads === undefined ? undefined : { heads: s.heads }}
            onLanded={flow.landed}
          />
          <div className={styles.title}>
            {s.proving
              ? copy.placing
              : requester
              ? copy.theirFlip
              : watching
              ? copy.someoneFlipped
              : copy.inTheAir}
          </div>
          {s.proving ? (
            <div className={shared.muted} data-testid="flip-request-placing">
              {copy.placingNote}
            </div>
          ) : landsAt === undefined ? (
            <div className={shared.muted} data-testid="flip-request-landing">
              {copy.landing}
            </div>
          ) : (
            <div className={styles.count} data-testid="flip-request-countdown">
              {countdown(s.heads === undefined ? landsAt - now : 0)}
            </div>
          )}
          <div className={shared.muted}>
            {fmt(
              requester ? copy.stakesRequester : watching ? copy.stakesWatcher : copy.stakesPayer,
              terms,
            )}
          </div>
        </div>
      </div>
    )
  }

  const url = `${requestLinkOrigin(session.network)}/pay/${encodeURIComponent(tag)}#${fragment}`
  const summary = (
    <div className={shared.hero}>
      <span className={shared.muted}>{fmt(copy.pay, terms)}</span>
      <div className={shared.big}>{terms.amount}</div>
      {packet.note && <div className={shared.muted}>{packet.note}</div>}
    </div>
  )

  if (requester)
    return (
      <div className={shared.screen}>
        {summary}
        {snapshot.status === "unopened" ? (
          <div className={styles.status} data-testid="flip-request-opening">
            <Spinner size={20} />
            {copy.opening}
          </div>
        ) : (
          <>
            <p className={styles.rules} data-testid="flip-request-waiting">
              <b>{copy.waiting}</b>
              <br />
              {fmt(copy.waitingNote, terms)}
            </p>
            <CopyableLinkRow
              className={styles.link}
              url={url.replace(/^https?:\/\//, "")}
              copied={copied}
              onCopy={() => void copyDoublerLink(url).then(setCopied)}
            />
            <div className={styles.actions}>
              <PrimaryGradientButton
                title={copy.share}
                leadingIcon="share"
                onClick={() =>
                  void shareDoublerLink({
                    title: copy.title,
                    text: fmt(copy.shareText, terms),
                    url,
                  })
                }
              />
              <PrimaryGradientButton
                title={copied ? copy.copied : copy.copy}
                buttonStyle="secondary"
                onClick={() => void copyDoublerLink(url).then(setCopied)}
              />
            </div>
          </>
        )}
      </div>
    )

  const payNormally = () =>
    navigate(`/contacts/${encodeURIComponent(tag)}/send`, {
      state: {
        request: {
          id: packet.requestId,
          tag,
          amount: Number(requestAmountDisplay(packet) ?? 0),
          source: "link",
          requesterPin: packet.requesterAddress ?? packet.requesterPin,
          note: packet.note,
          link: `/pay/${encodeURIComponent(tag)}#${fragment}`,
          standing: false,
        },
      },
    })
  const payButton = (
    <PrimaryGradientButton
      title={fmt(copy.payAmount, terms)}
      buttonStyle={snapshot.status === "open" ? "secondary" : undefined}
      onClick={payNormally}
      testId="flip-request-pay"
    />
  )

  if (snapshot.status !== "open")
    return (
      <div className={shared.screen}>
        {summary}
        <p className={styles.rules} data-testid="flip-request-not-opted-in">
          {fmt(copy.notOptedIn, terms)}
        </p>
        <div className={styles.actions}>{payButton}</div>
      </div>
    )

  const stake = amount * 2n
  const overspent = exceedsBalance(balance, stake)
  return (
    <div className={shared.screen}>
      {summary}
      <p className={styles.rules}>{fmt(copy.rules, terms)}</p>
      <div className={styles.actions}>
        <PrimaryGradientButton
          title={fmt(copy.flipFor, terms)}
          onClick={flow.openSheet}
          testId="flip-request-flip"
        />
        {payButton}
      </div>
      {s.sheet && (
        <Modal
          variant="bare"
          label={copy.confirmTitle}
          onClose={s.paying ? undefined : flow.closeSheet}
        >
          <ConfirmationSheetShell
            title={copy.confirmTitle}
            onClose={s.paying ? undefined : flow.closeSheet}
            primaryAction={
              <PrimaryGradientButton
                title={overspent ? copy.overspent : fmt(copy.flipNow, terms)}
                isLoading={s.paying}
                isDisabled={!balance.readThisSession || overspent}
                onClick={() => void flow.flip()}
                testId="flip-request-confirm"
              />
            }
          >
            <div className={styles.rows}>
              <ConfirmationSheetDetailRow label={copy.rows.stake} value={terms.double} />
              <ConfirmationSheetDetailRow
                label={copy.rows.heads}
                value={fmt(copy.headsValue, terms)}
              />
              <ConfirmationSheetDetailRow label={copy.rows.tails} value={copy.tailsValue} />
            </div>
            {s.error && (
              <div className={styles.error}>{errorMessage(new WalletError(s.error))}</div>
            )}
          </ConfirmationSheetShell>
        </Modal>
      )}
    </div>
  )
}

/**
 * How the flip landed, for this side: heads pays the requester twice the request, tails costs the payer nothing. A
 * watcher only sees how it went for the others.
 */
function FlipResult({
  viewer,
  heads,
  settled,
  terms,
  onDone,
}: {
  viewer: FlipRole | "watcher"
  heads: boolean
  /** The settle landed: until then the winner's funds are on their way. */
  settled: boolean
  terms: Terms
  onDone: () => void
}) {
  const won = viewer !== "watcher" && flipWon(viewer, heads)
  const [figure, note] =
    viewer === "watcher"
      ? heads
        ? [copy.watcherHeads, copy.watcherHeadsNote]
        : [copy.watcherTails, copy.watcherTailsNote]
      : viewer === "requester"
      ? heads
        ? [copy.requesterWon, copy.requesterWonNote]
        : [copy.requesterLost, copy.requesterLostNote]
      : heads
      ? [copy.payerLost, copy.payerLostNote]
      : [copy.payerWon, copy.payerWonNote]
  const moving = viewer === "requester" ? copy.collecting : copy.refunding
  return (
    <div className={shared.screen}>
      <div className={shared.hero}>
        <DoublerCoin heads={heads} size={150} />
        <div
          className={`${styles.verdict} ${won ? styles.won : styles.lost}`}
          data-testid="flip-request-verdict"
        >
          {heads ? copy.heads : copy.tails}
        </div>
        <div className={`${shared.big} ${won ? styles.won : ""}`}>{fmt(figure, terms)}</div>
        <div className={shared.muted}>{fmt(note, terms)}</div>
        {won && !settled && <div className={shared.muted}>{fmt(moving, terms)}</div>}
      </div>
      <div className={styles.actions}>
        <PrimaryGradientButton title={copy.done} onClick={onDone} testId="flip-request-done" />
      </div>
    </div>
  )
}
