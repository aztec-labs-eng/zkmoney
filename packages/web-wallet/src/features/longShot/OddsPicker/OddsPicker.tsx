/**
 * The odds: one tap on 2x, 10x, 100x or 1,000x, or the slider from 2x to the pot's longest shot. Below them the payout,
 * the chance, and the stake at its real value. A preset the pot cannot offer says what pot unlocks it.
 */
import type { LongShotConfig } from "@obsidion/sdk"
import { fmt } from "../../../lib/fmt"
import { multipleFigure, oddsFigure } from "../../../ui/format"
import {
  chancePercent,
  longestShot,
  longShotAmount,
  potUnlocking,
  PRESETS,
  shotStake,
  shotTerms,
  SLIDER_STEPS,
  sliderMultiple,
  sliderStep,
} from "../longShot"
import copy from "./OddsPicker.copy"
import styles from "./OddsPicker.module.css"

export function OddsPicker({
  pot,
  config,
  multiple,
  disabled,
  onPick,
}: {
  /** The pot a shot stakes against. */
  pot: bigint
  config: LongShotConfig
  /** The odds picked, within the pot's reach. */
  multiple: number
  /** Nobody can bet now: the odds show, and nothing changes them. */
  disabled: boolean
  onPick: (multiple: number) => void
}) {
  const longest = longestShot(pot, config)
  const stake = shotStake(pot, multiple, config)
  const terms = shotTerms(pot, stake, config)
  const blocked = PRESETS.find((m) => m > longest)
  return (
    <section className={styles.picker} data-testid="longshot-odds">
      <span className={styles.title}>{copy.title}</span>
      <div className={styles.chips}>
        {PRESETS.map((m) => {
          const off = disabled || m > longest
          return (
            <button
              key={m}
              type="button"
              className={[
                "zkm-btn-reset zkm-amount-chip zkm-amount-chip--flat",
                off ? "zkm-amount-chip--disabled" : "zkm-pressable",
                m === multiple ? "zkm-amount-chip--selected" : "",
              ].join(" ")}
              aria-pressed={m === multiple}
              disabled={off}
              onClick={() => onPick(m)}
              data-testid={`longshot-preset-${m}`}
            >
              {multipleFigure(m)}
            </button>
          )
        })}
      </div>
      <input
        type="range"
        className={styles.slider}
        min={0}
        max={SLIDER_STEPS}
        step={1}
        value={sliderStep(multiple, longest)}
        disabled={disabled || longest <= 2}
        aria-label={copy.slider}
        aria-valuetext={multipleFigure(multiple)}
        onChange={(e) => onPick(sliderMultiple(Number(e.target.value), longest))}
        data-testid="longshot-slider"
      />
      <div className={styles.ends} aria-hidden="true">
        <span>{multipleFigure(2)}</span>
        <span>{multipleFigure(Math.floor(longest))}</span>
      </div>
      {blocked !== undefined && (
        <p className={styles.note} data-testid="longshot-too-small">
          {fmt(copy.tooSmall, {
            multiple: multipleFigure(blocked),
            pot: longShotAmount(potUnlocking(blocked, config)),
          })}
        </p>
      )}
      <div className={styles.terms}>
        <span className={styles.win}>
          {fmt(copy.win, { multiple: multipleFigure(terms.multiple) })}
        </span>
        <span className={styles.payout} data-testid="longshot-payout">
          {longShotAmount(terms.payout)}
        </span>
        <span className={styles.chance}>
          {fmt(copy.chance, {
            odds: oddsFigure(terms.multiple),
            percent: chancePercent(pot, stake),
          })}
        </span>
        <span className={styles.stake} data-testid="longshot-stake">
          {fmt(copy.stake, { amount: longShotAmount(stake) })}
        </span>
      </div>
    </section>
  )
}
