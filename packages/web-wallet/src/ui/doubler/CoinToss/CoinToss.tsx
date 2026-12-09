/**
 * The coin: at rest while its bet proves, then tossed up fast, spinning and hovering while its round is pending, then, once
 * `landing` names the side, falling and bouncing onto it before `onLanded`. CSS runs the motion.
 */
import type { AnimationEvent } from "react"
import { CoinFace } from "../DoublerCoin/DoublerCoin"
import styles from "./CoinToss.module.css"

export function CoinToss({
  resting,
  landing,
  onLanded,
}: {
  /** The bet still proves: the coin stays down, only pulsing its opacity. */
  resting?: boolean
  landing?: { heads: boolean }
  onLanded: () => void
}) {
  const phase = landing
    ? landing.heads
      ? styles.landHeads
      : styles.landTails
    : resting
    ? styles.resting
    : styles.tossed
  const fell = (e: AnimationEvent) => {
    if (landing && e.target === e.currentTarget) onLanded()
  }
  return (
    <div className={`${styles.scene} ${phase}`}>
      <div className={styles.shadow} />
      <div className={styles.toss} onAnimationEnd={fell}>
        <div className={styles.coin}>
          {[-4, -2, 0, 2].map((z) => (
            <div key={z} className={styles.edge} style={{ transform: `translateZ(${z}px)` }} />
          ))}
          <div className={styles.face} style={{ transform: "translateZ(4px)" }}>
            <CoinFace heads />
          </div>
          <div className={styles.face} style={{ transform: "rotateY(180deg) translateZ(4px)" }}>
            <CoinFace heads={false} />
          </div>
        </div>
      </div>
    </div>
  )
}
