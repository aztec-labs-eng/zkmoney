/**
 * The flip: the coin at rest while the bet proves, then in the air once it is sent, with the bet landing, a countdown
 * to its drand round, and the coin landing.
 */
import { PrimaryGradientButton, ScreenNavBar } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { CoinToss } from "../CoinToss/CoinToss"
import { countdown } from "../doubler"
import sides from "../doubler.copy"
import shared from "../doubler.module.css"
import copy from "./FlipView.copy"
import styles from "./FlipView.module.css"

export function FlipView({
  heads,
  proving,
  landsAt,
  now,
  landing,
  onLanded,
  onClose,
}: {
  /** The side this wallet picked. */
  heads: boolean
  /** The bet still proves: the coin rests, so the spin never competes with the proof. */
  proving: boolean
  /** When its round is out, ms; undefined while the bet is landing. */
  landsAt: number | undefined
  now: number
  /** The side it landed on, once known. */
  landing?: { heads: boolean }
  onLanded: () => void
  onClose: () => void
}) {
  const left = landsAt !== undefined && !landing ? landsAt - now : 0
  return (
    <div className={shared.screen}>
      <ScreenNavBar title={copy.title} leadingIcon="close" onLeading={onClose} />
      <div className={styles.stage}>
        <CoinToss resting={proving} landing={landing} onLanded={onLanded} />
        <div className={styles.title}>{proving ? copy.placing : copy.headsOrTails}</div>
        {proving ? (
          <div className={shared.muted} data-testid="doubler-placing">
            {copy.placingNote}
          </div>
        ) : landsAt === undefined && !landing ? (
          <div className={shared.muted} data-testid="doubler-bet-landing">
            {copy.betLanding}
          </div>
        ) : (
          <div className={styles.count} data-testid="doubler-countdown">
            {countdown(left)}
          </div>
        )}
        <div className={shared.muted}>
          {fmt(copy.picked, { side: (heads ? sides.heads : sides.tails).toLowerCase() })}
        </div>
      </div>
      <PrimaryGradientButton title={copy.close} buttonStyle="secondary" onClick={onClose} />
    </div>
  )
}
