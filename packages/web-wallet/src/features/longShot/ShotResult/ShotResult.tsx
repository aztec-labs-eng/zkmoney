/** How the shot landed: an explosive celebration on a win, or a cold, stark defeat receipt on a loss. */
import { useState, type CSSProperties } from "react"
import { longShotPayout, multipleOf, type LongShotConfig } from "@obsidion/sdk"
import { CopyableLinkRow, PrimaryGradientButton, ScreenNavBar } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { multipleFigure } from "../../../ui/format"
import { copyDoublerLink } from "../../doubler/doublerShare"
import { longShotAmount, nearMissGapPercent, type ShotOutcome } from "../longShot"
import { ShotDial } from "../ShotDial/ShotDial"
import copy from "./ShotResult.copy"
import styles from "./ShotResult.module.css"

/** Deterministic confetti trajectories for the win celebration: pure CSS, zero timers. */
const CONFETTI = [
  { x: "-210px", y: "-140px", r: "-240deg", d: "0ms", c: "var(--accent-green)" },
  { x: "-175px", y: "-90px", r: "190deg", d: "40ms", c: "var(--accent-gold)" },
  { x: "-140px", y: "-165px", r: "-310deg", d: "90ms", c: "var(--purple-400)" },
  { x: "-105px", y: "-120px", r: "260deg", d: "20ms", c: "var(--accent-green)" },
  { x: "-70px", y: "-180px", r: "-180deg", d: "110ms", c: "var(--accent-gold)" },
  { x: "-30px", y: "-155px", r: "220deg", d: "60ms", c: "var(--accent-violet)" },
  { x: "25px", y: "-170px", r: "-210deg", d: "30ms", c: "var(--accent-green)" },
  { x: "68px", y: "-145px", r: "280deg", d: "80ms", c: "var(--accent-gold)" },
  { x: "112px", y: "-175px", r: "-260deg", d: "10ms", c: "var(--purple-400)" },
  { x: "152px", y: "-118px", r: "195deg", d: "100ms", c: "var(--accent-green)" },
  { x: "188px", y: "-150px", r: "-290deg", d: "50ms", c: "var(--accent-gold)" },
  { x: "220px", y: "-85px", r: "240deg", d: "120ms", c: "var(--accent-violet)" },
  { x: "-195px", y: "30px", r: "170deg", d: "70ms", c: "var(--accent-gold)" },
  { x: "-135px", y: "65px", r: "-220deg", d: "130ms", c: "var(--accent-green)" },
  { x: "145px", y: "55px", r: "230deg", d: "65ms", c: "var(--accent-green)" },
  { x: "200px", y: "25px", r: "-190deg", d: "115ms", c: "var(--accent-gold)" },
] as const

export function ShotResult({
  outcome,
  config,
  pot,
  shareUrl,
  onShare,
  onAgain,
  onClose,
}: {
  outcome: ShotOutcome
  config: Pick<LongShotConfig, "feeBps">
  /** The pot open now: remaining/reseeded after a win, grown after a loss. */
  pot: bigint
  shareUrl: string
  onShare: () => void
  onAgain: () => void
  onClose: () => void
}) {
  const [copied, setCopied] = useState(false)
  const multiple = multipleOf(outcome.prize, outcome.stake)
  const shot = multipleFigure(multiple)
  const potAmount = longShotAmount(pot)
  const stakeAmount = longShotAmount(outcome.stake)
  const nearMiss = nearMissGapPercent(outcome)
  const almostWon = longShotPayout(outcome.prize, outcome.stake, config.feeBps)
  const wholePot = outcome.prize === outcome.pot

  const verdict = outcome.won
    ? multiple >= 100
      ? copy.winJackpot
      : multiple >= 10
      ? copy.winBig
      : copy.winNice
    : nearMiss !== undefined
    ? copy.lossBrutal
    : multiple < 5
    ? copy.lossWiped
    : multiple >= 100
    ? copy.lossCold
    : copy.lossCrushed

  const note = outcome.won
    ? fmt(multiple >= 100 ? copy.wonJackpotNote : copy.wonNote, {
        multiple: shot,
        payout: longShotAmount(outcome.payout),
      })
    : nearMiss !== undefined
    ? fmt(copy.lostNearMiss, { gap: String(nearMiss) })
    : multiple < 5
    ? fmt(copy.lostLowOdds, { multiple: shot, stake: stakeAmount })
    : multiple >= 100
    ? fmt(copy.lostLongShot, { stake: stakeAmount })
    : fmt(copy.lostDefault, { stake: stakeAmount, pot: potAmount })

  return (
    <div className={styles.screen}>
      <div className={outcome.won ? styles.winGlow : styles.lossVignette} aria-hidden="true" />
      <ScreenNavBar title={copy.title} leadingIcon="close" onLeading={onClose} />
      <div className={`${styles.card} ${outcome.won ? styles.winCard : styles.lossCard}`}>
        {outcome.won && (
          <>
            <div className={styles.rays} aria-hidden="true" />
            <div className={styles.confettiLayer} aria-hidden="true">
              {CONFETTI.map((p, i) => (
                <span
                  key={i}
                  className={styles.piece}
                  style={
                    {
                      "--x": p.x,
                      "--y": p.y,
                      "--r": p.r,
                      "--d": p.d,
                      "--c": p.c,
                    } as CSSProperties
                  }
                />
              ))}
            </div>
          </>
        )}

        <div className={styles.dialWrap}>
          <ShotDial
            chance={1 / multiple}
            size={152}
            phase={outcome.landed === undefined ? "still" : "landed"}
            landed={outcome.landed}
            outcome={outcome.won ? "won" : "lost"}
          />
        </div>

        <div
          className={`${styles.verdict} ${outcome.won ? styles.won : styles.lost}`}
          data-testid="longshot-verdict"
        >
          {verdict}
        </div>

        <div className={outcome.won ? styles.winAmount : styles.lossAmount}>
          {outcome.won
            ? fmt(copy.gain, { amount: longShotAmount(outcome.payout - outcome.stake) })
            : fmt(copy.loss, { amount: stakeAmount })}
        </div>

        <div className={styles.note}>{note}</div>

        {outcome.won && (
          <div className={styles.subNote}>
            {wholePot
              ? copy.wonWholePot
              : fmt(copy.wonPartialPot, {
                  prize: longShotAmount(outcome.prize),
                  pot: potAmount,
                })}
          </div>
        )}

        <div className={styles.receipt}>
          {outcome.won ? (
            <>
              <div className={styles.cell}>
                <span className={styles.cellLabel}>{copy.rowStaked}</span>
                <span className={styles.cellVal}>{stakeAmount}</span>
              </div>
              <div className={styles.cell}>
                <span className={styles.cellLabel}>{copy.rowOdds}</span>
                <span className={styles.cellVal}>{shot}</span>
              </div>
              <div className={styles.cell}>
                <span className={styles.cellLabel}>{copy.rowPayout}</span>
                <span className={`${styles.cellVal} ${styles.cellWin}`}>
                  {longShotAmount(outcome.payout)}
                </span>
              </div>
            </>
          ) : (
            <>
              <div className={styles.cell}>
                <span className={styles.cellLabel}>{copy.rowLost}</span>
                <span className={`${styles.cellVal} ${styles.cellLoss}`}>
                  {fmt(copy.loss, { amount: stakeAmount })}
                </span>
              </div>
              <div className={styles.cell}>
                <span className={styles.cellLabel}>{copy.rowAlmostWon}</span>
                <span className={`${styles.cellVal} ${styles.struck}`}>
                  {longShotAmount(almostWon)}
                </span>
              </div>
              <div className={styles.cell}>
                <span className={styles.cellLabel}>{copy.rowPotNow}</span>
                <span className={styles.cellVal}>{potAmount}</span>
              </div>
            </>
          )}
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
          title={
            outcome.won
              ? fmt(copy.shareWin, { multiple: shot })
              : fmt(copy.sharePot, { amount: potAmount })
          }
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
