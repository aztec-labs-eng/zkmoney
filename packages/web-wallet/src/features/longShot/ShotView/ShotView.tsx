/**
 * The shot: the needle at rest while the bet proves, then spinning once it is sent, with the bet landing, a countdown to
 * its drand round, and the needle turning to where the draw fell.
 */
import { PrimaryGradientButton, ScreenNavBar } from "@obsidion/web-ds"
import type { LongShotConfig } from "@obsidion/sdk"
import { fmt } from "../../../lib/fmt"
import { multipleFigure, oddsFigure } from "../../../ui/format"
import { countdown } from "../../doubler/doubler"
import { longShotAmount, shotTerms, type PlacedShot, type ShotOutcome } from "../longShot"
import shared from "../longShot.module.css"
import { ShotDial } from "../ShotDial/ShotDial"
import copy from "./ShotView.copy"
import styles from "./ShotView.module.css"

export function ShotView({
  shot,
  config,
  landsAt,
  now,
  landing,
  onLanded,
  onClose,
}: {
  /** The bet this wallet placed; while `proving`, the needle rests so the spin never competes with the proof. */
  shot: PlacedShot
  config: LongShotConfig
  /** When its round is out, ms; undefined while the bet is landing. */
  landsAt: number | undefined
  now: number
  /** How it landed, once known. */
  landing?: ShotOutcome
  onLanded: () => void
  onClose: () => void
}) {
  const proving = shot.proving === true
  const terms = shotTerms(shot.pot, shot.stake, config)
  const chance = 1 / terms.multiple
  // An outcome read off the game after its settle has no draw: the needle stops mid-arc, or mid-miss.
  const landed = landing && (landing.landed ?? (landing.won ? chance / 2 : (1 + chance) / 2))
  const left = landsAt !== undefined && !landing ? landsAt - now : 0
  return (
    <div className={shared.screen}>
      <ScreenNavBar title={copy.title} leadingIcon="close" onLeading={onClose} />
      <div className={styles.stage}>
        <div className={styles.dial}>
          <ShotDial
            chance={chance}
            size={220}
            phase={landing ? "landing" : proving ? "resting" : "spinning"}
            landed={landed}
            onLanded={onLanded}
          />
        </div>
        <div className={styles.title}>
          {proving
            ? copy.placing
            : fmt(copy.spinning, { multiple: multipleFigure(terms.multiple) })}
        </div>
        {proving ? (
          <div className={shared.muted} data-testid="longshot-placing">
            {copy.placingNote}
          </div>
        ) : landsAt === undefined && !landing ? (
          <div className={shared.muted} data-testid="longshot-bet-landing">
            {copy.betLanding}
          </div>
        ) : (
          <div className={styles.count} data-testid="longshot-countdown">
            {countdown(left)}
          </div>
        )}
        <div className={shared.muted}>
          {fmt(copy.terms, {
            payout: longShotAmount(terms.payout),
            odds: oddsFigure(terms.multiple),
          })}
        </div>
      </div>
      <PrimaryGradientButton title={copy.close} buttonStyle="secondary" onClick={onClose} />
    </div>
  )
}
