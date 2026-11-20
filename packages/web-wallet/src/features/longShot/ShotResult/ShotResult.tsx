/** How the shot landed: the win paid to the account, or the loss and the grown pot to pass on. */
import { useState } from "react"
import { multipleOf } from "@obsidion/sdk"
import { CopyableLinkRow, PrimaryGradientButton, ScreenNavBar } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { multipleFigure } from "../../../ui/format"
import { copyDoublerLink } from "../../doubler/doublerShare"
import { longShotAmount, type ShotOutcome } from "../longShot"
import shared from "../longShot.module.css"
import { ShotDial } from "../ShotDial/ShotDial"
import copy from "./ShotResult.copy"
import styles from "./ShotResult.module.css"

export function ShotResult({
  outcome,
  pot,
  shareUrl,
  onShare,
  onAgain,
  onClose,
}: {
  outcome: ShotOutcome
  /** The pot open now: the reseeded one after a win, the grown one after a loss. */
  pot: bigint
  shareUrl: string
  onShare: () => void
  onAgain: () => void
  onClose: () => void
}) {
  const [copied, setCopied] = useState(false)
  const multiple = multipleOf(outcome.pot, outcome.stake)
  const shot = multipleFigure(multiple)
  const potAmount = longShotAmount(pot)
  const tone = outcome.won ? styles.won : styles.lost
  return (
    <div className={shared.screen}>
      <ScreenNavBar title={copy.title} leadingIcon="close" onLeading={onClose} />
      <div className={shared.hero}>
        <ShotDial
          chance={1 / multiple}
          size={150}
          phase={outcome.landed === undefined ? "still" : "landed"}
          landed={outcome.landed}
        />
        <div className={`${styles.verdict} ${tone}`} data-testid="longshot-verdict">
          {outcome.won ? copy.won : copy.lost}
        </div>
        <div className={`${shared.big} ${outcome.won ? styles.won : ""}`}>
          {outcome.won
            ? fmt(copy.gain, { amount: longShotAmount(outcome.payout - outcome.stake) })
            : fmt(copy.loss, { amount: longShotAmount(outcome.stake) })}
        </div>
        <div className={shared.muted}>
          {outcome.won
            ? fmt(copy.wonNote, { multiple: shot, payout: longShotAmount(outcome.payout) })
            : fmt(copy.lostNote, { multiple: shot, pot: potAmount })}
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
          title={outcome.won ? fmt(copy.playNew, { amount: potAmount }) : copy.again}
          buttonStyle="secondary"
          onClick={onAgain}
          isDisabled={pot === 0n}
        />
      </div>
    </div>
  )
}
