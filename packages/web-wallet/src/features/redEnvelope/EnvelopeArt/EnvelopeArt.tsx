/**
 * The red envelope: closed with its gold seal, wobbling while its share is decided, and bursting open with the share
 * rising on a card. The count, the flap, the card and the burst run on CSS alone, and only on the reveal itself.
 */
import type { CSSProperties } from "react"
import { SHARE_UNIT } from "@obsidion/sdk"
import { envelopeAmount } from "../redEnvelope"
import copy from "./EnvelopeArt.copy"
import styles from "./EnvelopeArt.module.css"

/** The burst's pieces, each flying out at its own angle. */
const PIECES = Array.from({ length: 18 }, (_, i) => i)

export function EnvelopeArt({
  stage,
  share,
  animate = false,
  onRevealed,
}: {
  /** `empty`: open with nothing inside, every share gone. */
  stage: "closed" | "wobble" | "open" | "empty"
  /** The share an open envelope holds, and whether it is the biggest so far. */
  share?: { amount: bigint; best: boolean }
  /** Plays the reveal: the flap, the card rising, the count and the burst. */
  animate?: boolean
  /** The reveal ended. */
  onRevealed?: () => void
}) {
  const cents = share ? share.amount / SHARE_UNIT : 0n
  const count = {
    "--envelope-dollars": String(cents / 100n),
    "--envelope-cents": String(cents % 100n),
  } as CSSProperties
  return (
    <div
      className={[styles.art, styles[stage], animate ? styles.animate : ""].join(" ")}
      data-testid="envelope-art"
      data-stage={stage}
    >
      <div className={styles.glow} />
      <div className={styles.body}>
        <div className={styles.back} />
        {stage === "open" && share && (
          <div className={styles.card} data-testid="envelope-card">
            {share.best && (
              <span className={styles.crown} data-testid="envelope-best">
                <svg viewBox="0 0 24 16" width="18" height="12" aria-hidden="true">
                  <path d="M1 15h22L21 4l-5 5-4-8-4 8-5-5z" fill="currentColor" />
                </svg>
                {copy.bestLuck}
              </span>
            )}
            <span className={styles.kicker}>{copy.yourShare}</span>
            <span className={styles.amount} role="status">
              {animate ? (
                <>
                  <span
                    className={styles.count}
                    style={count}
                    aria-hidden="true"
                    onAnimationEnd={(e) => e.target === e.currentTarget && onRevealed?.()}
                  />
                  <span className={styles.hidden}>{envelopeAmount(share.amount)}</span>
                </>
              ) : (
                envelopeAmount(share.amount)
              )}
            </span>
          </div>
        )}
        <div className={styles.pocket} />
        <div className={styles.flap}>
          <span className={styles.seal} />
        </div>
      </div>
      {stage === "open" && animate && (
        <div className={styles.burst} aria-hidden="true">
          {PIECES.map((i) => (
            <i key={i} style={{ "--i": i } as CSSProperties} />
          ))}
        </div>
      )}
    </div>
  )
}
