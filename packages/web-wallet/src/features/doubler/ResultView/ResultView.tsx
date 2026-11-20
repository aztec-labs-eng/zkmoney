/** How the flip landed: the win paid to the account, or the loss and the doubled pot to pass on. */
import { useState } from "react"
import { CopyableLinkRow, PrimaryGradientButton, ScreenNavBar } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { doublerAmount, type FlipOutcome } from "../doubler"
import { DoublerCoin } from "../DoublerCoin/DoublerCoin"
import { copyDoublerLink } from "../doublerShare"
import sides from "../doubler.copy"
import shared from "../doubler.module.css"
import copy from "./ResultView.copy"
import styles from "./ResultView.module.css"

export function ResultView({
  outcome,
  pot,
  shareUrl,
  onShare,
  onAgain,
  onClose,
}: {
  outcome: FlipOutcome
  /** The pot open now: the reseeded one after a win, the doubled one after a loss. */
  pot: bigint
  shareUrl: string
  onShare: () => void
  onAgain: () => void
  onClose: () => void
}) {
  const [copied, setCopied] = useState(false)
  const side = (outcome.landedHeads ? sides.heads : sides.tails).toLowerCase()
  const potAmount = doublerAmount(pot)
  const tone = outcome.won ? styles.won : styles.lost
  return (
    <div className={shared.screen}>
      <ScreenNavBar title={copy.title} leadingIcon="close" onLeading={onClose} />
      <div className={shared.hero}>
        <DoublerCoin heads={outcome.landedHeads} size={150} />
        <div className={`${styles.verdict} ${tone}`} data-testid="doubler-verdict">
          {outcome.won ? copy.won : copy.lost}
        </div>
        <div className={`${shared.big} ${outcome.won ? styles.won : ""}`}>
          {outcome.won
            ? fmt(copy.gain, { amount: doublerAmount(outcome.payout - outcome.stake) })
            : fmt(copy.loss, { amount: doublerAmount(outcome.stake) })}
        </div>
        <div className={shared.muted}>
          {outcome.won
            ? fmt(copy.wonNote, { side, payout: doublerAmount(outcome.payout) })
            : fmt(copy.lostNote, { side, pot: potAmount })}
        </div>
      </div>
      {!outcome.won && (
        <CopyableLinkRow
          className={styles.link}
          url={shareUrl.replace(/^https?:\/\//, "")}
          copied={copied}
          onCopy={() => void copyDoublerLink(shareUrl).then(setCopied)}
        />
      )}
      <div className={styles.actions}>
        <PrimaryGradientButton
          title={outcome.won ? copy.share : fmt(copy.sharePot, { amount: potAmount })}
          leadingIcon="share"
          onClick={onShare}
        />
        <PrimaryGradientButton
          title={outcome.won ? fmt(copy.playNew, { amount: potAmount }) : copy.flipAgain}
          buttonStyle="secondary"
          onClick={onAgain}
          isDisabled={pot === 0n}
        />
      </div>
    </div>
  )
}
