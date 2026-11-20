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
  variant = "classic",
  withdrawing = false,
  onWithdraw,
}: {
  outcome: FlipOutcome
  /** The pot open now: the reseeded one after a win, the doubled one after a loss. */
  pot: bigint
  shareUrl: string
  onShare: () => void
  onAgain: () => void
  onClose: () => void
  /** A "pot" game's winner holds the pot: they withdraw it, or leave it in for anyone to challenge. */
  variant?: "classic" | "pot"
  withdrawing?: boolean
  onWithdraw?: () => void
}) {
  const [copied, setCopied] = useState(false)
  const side = (outcome.landedHeads ? sides.heads : sides.tails).toLowerCase()
  const potAmount = doublerAmount(pot)
  const tone = outcome.won ? styles.won : styles.lost
  const potAfter = doublerAmount(outcome.potAfter)
  const holds = variant === "pot" && outcome.won
  if (holds)
    return (
      <div className={shared.screen}>
        <ScreenNavBar title={copy.title} leadingIcon="close" onLeading={onClose} />
        <div className={shared.hero}>
          <DoublerCoin heads={outcome.landedHeads} size={150} />
          <div className={`${styles.verdict} ${tone}`} data-testid="doubler-verdict">
            {copy.won}
          </div>
          <div className={`${shared.big} ${styles.won}`}>{potAfter}</div>
          <div className={shared.muted}>{fmt(copy.potYours, { side, pot: potAfter })}</div>
        </div>
        <div className={styles.actions}>
          <PrimaryGradientButton
            title={fmt(copy.withdraw, { amount: potAfter })}
            isLoading={withdrawing}
            onClick={onWithdraw}
            testId="doubler-result-withdraw"
          />
          <PrimaryGradientButton title={copy.leaveIn} buttonStyle="secondary" onClick={onClose} />
          <p className={`${shared.muted} ${styles.note}`}>{copy.leaveNote}</p>
        </div>
      </div>
    )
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
            : fmt(variant === "pot" ? copy.potDoubled : copy.lostNote, {
                side,
                pot: variant === "pot" ? potAfter : potAmount,
              })}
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
