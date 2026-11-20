/**
 * The shot in flight: rests while proving, spins while waiting for its drand beacon with an optional zero-stakes
 * warm-up spin, shifts into high-tension final countdown for the last 10 seconds, then runs a five-turn roulette
 * deceleration to the exact draw angle.
 */
import { useState } from "react"
import { PrimaryGradientButton, ScreenNavBar } from "@obsidion/web-ds"
import type { LongShotConfig } from "@obsidion/sdk"
import { fmt } from "../../../lib/fmt"
import { multipleFigure, oddsFigure } from "../../../ui/format"
import { countdown } from "../../doubler/doubler"
import {
  chancePercent,
  longShotAmount,
  shotTerms,
  type PlacedShot,
  type ShotOutcome,
} from "../longShot"
import shared from "../longShot.module.css"
import { ShotDial, type DialPhase } from "../ShotDial/ShotDial"
import copy from "./ShotView.copy"
import styles from "./ShotView.module.css"

/** Final countdown threshold: switches the wheel into rapid tension mode, ms. */
const TENSION_MS = 10_000

interface WarmupState {
  count: number
  hits: number
  lastHit: boolean
  lastGap?: number
}

/** One uniform draw in `[0, 1)` from `crypto.getRandomValues`, for the optional warm-up spin. */
function randomUnit(): number {
  const buf = new Uint32Array(1)
  crypto.getRandomValues(buf)
  return buf[0]! / 2 ** 32
}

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
  const [warmup, setWarmup] = useState<WarmupState>({ count: 0, hits: 0, lastHit: false })
  const proving = shot.proving === true
  const terms = shotTerms(shot.pot, shot.stake, shot.prize, config)
  const chance = 1 / terms.multiple
  // An outcome read off the game after its settle has no draw: the needle stops mid-arc, or mid-miss.
  const landed = landing && (landing.landed ?? (landing.won ? chance / 2 : (1 + chance) / 2))
  const left = landsAt !== undefined && !landing ? Math.max(0, landsAt - now) : 0
  const tension = !proving && !landing && landsAt !== undefined && left > 0 && left <= TENSION_MS
  const dialPhase: DialPhase = landing
    ? "landing"
    : proving
    ? "resting"
    : tension
    ? "tension"
    : "spinning"

  const percent = chancePercent(shot.prize, shot.stake)
  const stakeText = longShotAmount(shot.stake)
  const payoutText = longShotAmount(terms.payout)
  const tipIndex = Math.floor(Math.max(0, now) / 6_000) % copy.tips.length
  const tip = fmt(copy.tips[tipIndex]!, { percent, stake: stakeText, payout: payoutText })

  const spinWarmup = () => {
    const roll = randomUnit()
    const hit = roll < chance
    const dist = Math.min(Math.max(0, roll - chance), Math.max(0, 1 - roll))
    const closeGap = !hit && dist <= 0.05 ? Math.max(0.1, Math.round(dist * 1000) / 10) : undefined
    setWarmup((w) => ({
      count: w.count + 1,
      hits: w.hits + (hit ? 1 : 0),
      lastHit: hit,
      lastGap: closeGap,
    }))
  }

  const stageClass = [
    styles.stage,
    tension ? styles.tensionStage : "",
    landing ? styles.landingStage : "",
  ]
    .filter(Boolean)
    .join(" ")

  const lockedDone = !proving
  const beaconDone = Boolean(landing)

  return (
    <div className={styles.screen}>
      <ScreenNavBar title={copy.title} leadingIcon="close" onLeading={onClose} />
      <div className={stageClass}>
        <div className={styles.steps}>
          <span className={`${styles.step} ${lockedDone ? styles.stepDone : styles.stepActive}`}>
            {copy.stepLocked}
          </span>
          <span
            className={`${styles.step} ${
              beaconDone ? styles.stepDone : lockedDone ? styles.stepActive : ""
            }`}
          >
            {copy.stepBeacon}
          </span>
          <span className={`${styles.step} ${landing ? styles.stepActive : ""}`}>
            {copy.stepReveal}
          </span>
        </div>

        <div className={styles.dial}>
          <ShotDial
            chance={chance}
            size={240}
            phase={dialPhase}
            landed={landed}
            onLanded={onLanded}
          />
        </div>

        {landing ? (
          <>
            <span className={styles.badge}>{copy.revealingBadge}</span>
            <div className={styles.title}>{copy.revealingTitle}</div>
          </>
        ) : tension ? (
          <>
            <span className={styles.badge}>{copy.finalBadge}</span>
            <div
              className={`${styles.count} ${styles.countTension}`}
              data-testid="longshot-countdown"
            >
              {Math.max(1, Math.ceil(left / 1000))}
            </div>
            <div className={styles.tip}>{copy.finalHint}</div>
          </>
        ) : (
          <>
            <div className={styles.title}>
              {fmt(proving ? copy.placing : copy.spinning, {
                multiple: multipleFigure(terms.multiple),
              })}
            </div>
            {proving ? (
              <div className={shared.muted} data-testid="longshot-placing">
                {copy.placingNote}
              </div>
            ) : landsAt === undefined ? (
              <div className={shared.muted} data-testid="longshot-bet-landing">
                {copy.betLanding}
              </div>
            ) : (
              <>
                <div className={styles.count} data-testid="longshot-countdown">
                  {countdown(left)}
                </div>
                <div className={styles.tip}>{tip}</div>
                <div className={styles.warmup}>
                  <button
                    type="button"
                    className={`zkm-pressable ${styles.warmupBtn}`}
                    onClick={spinWarmup}
                    data-testid="longshot-warmup"
                  >
                    {copy.warmupButton}
                  </button>
                  {warmup.count > 0 && (
                    <span
                      className={`${styles.warmupNote} ${warmup.lastHit ? styles.warmupHit : ""}`}
                    >
                      {warmup.lastHit
                        ? fmt(copy.warmupHit, { count: String(warmup.count) })
                        : warmup.lastGap !== undefined
                        ? fmt(copy.warmupClose, {
                            count: String(warmup.count),
                            gap: String(warmup.lastGap),
                          })
                        : fmt(copy.warmupMiss, {
                            count: String(warmup.count),
                            hits: String(warmup.hits),
                          })}
                    </span>
                  )}
                </div>
              </>
            )}
          </>
        )}

        <div className={styles.ticket}>
          {fmt(copy.terms, {
            stake: stakeText,
            payout: payoutText,
            odds: oddsFigure(terms.multiple),
            percent,
          })}
        </div>
      </div>
      <PrimaryGradientButton title={copy.close} buttonStyle="secondary" onClick={onClose} />
    </div>
  )
}
