/**
 * Pick both your dollar stake (`minStake..pot`) and your multiplier (`2x..maxMultipleForStake(pot, stake)`).
 * Quick chips cover both stake and multiplier; tapping a high multiplier preset trims the stake to fit the pot
 * automatically, while the slider spans every multiplier your current stake can play.
 */
import { formatUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { LongShotConfig } from "@obsidion/sdk"
import { fmt } from "../../../lib/fmt"
import { decimalInput, multipleFigure, oddsFigure } from "../../../ui/format"
import {
  chancePercent,
  longestShot,
  longShotAmount,
  potUnlocking,
  PRESETS,
  shotTerms,
  SLIDER_STEPS,
  sliderMultiple,
  sliderStep,
  stakeMaxMultiple,
  stakePresets,
} from "../longShot"
import copy from "./OddsPicker.copy"
import styles from "./OddsPicker.module.css"

/** Formats a bigint stake cleanly for the numeric input (without `$` or trailing zeroes). */
function inputValueOf(atomic: bigint): string {
  const raw = formatUnits(atomic, DEFAULT_DECIMALS)
  return raw.includes(".") ? raw.replace(/\.?0+$/, "") : raw
}

export function OddsPicker({
  pot,
  config,
  stake,
  stakeText,
  stakeError,
  prize,
  multiple,
  disabled,
  onStakeText,
  onPickStake,
  onPickMultiple,
  onSlideMultiple,
}: {
  /** The pot a shot stakes against. */
  pot: bigint
  config: LongShotConfig
  /** The current valid stake in atomic units. */
  stake: bigint
  /** The raw text in the stake input while typing; undefined shows `stake` formatted cleanly. */
  stakeText?: string
  /** Validation message when the typed stake is outside `[minStake, pot]`. */
  stakeError?: string
  /** The current target prize in atomic units. */
  prize: bigint
  /** The selected multiplier. */
  multiple: number
  /** Nobody can bet now: the odds show, and nothing changes them. */
  disabled: boolean
  onStakeText: (raw: string) => void
  onPickStake: (amount: bigint) => void
  onPickMultiple: (multiple: number) => void
  onSlideMultiple: (multiple: number) => void
}) {
  const longest = longestShot(pot, config)
  const maxForStake = stakeMaxMultiple(pot, stake)
  const terms = shotTerms(pot, stake, prize, config)
  const blocked = PRESETS.find((m) => m > longest)
  const stakes = stakePresets(pot, config)
  const displayValue = stakeText ?? inputValueOf(stake)

  return (
    <section className={styles.picker} data-testid="longshot-odds">
      <div className={styles.group}>
        <div className={styles.rowHead}>
          <span className={styles.title}>{copy.stakeTitle}</span>
          <span className={styles.meta}>
            {fmt(copy.stakeRange, {
              min: longShotAmount(config.minStake),
              pot: longShotAmount(pot),
            })}
          </span>
        </div>
        <div className={`${styles.stakeInput} ${stakeError ? styles.stakeInputError : ""}`}>
          <span className={styles.dollar} aria-hidden="true">
            $
          </span>
          <input
            type="text"
            inputMode="decimal"
            className={styles.input}
            value={displayValue}
            placeholder={copy.stakePlaceholder}
            disabled={disabled}
            aria-label={copy.stakeTitle}
            onChange={(e) => onStakeText(decimalInput(e.target.value))}
            data-testid="longshot-stake-input"
          />
        </div>
        {stakeError && (
          <p className={styles.error} data-testid="longshot-stake-error">
            {stakeError}
          </p>
        )}
        {stakes.length > 0 && (
          <div className={styles.chips}>
            {stakes.map((amount) => {
              const selected = !stakeError && amount === stake
              return (
                <button
                  key={amount.toString()}
                  type="button"
                  className={[
                    "zkm-btn-reset zkm-amount-chip zkm-amount-chip--flat",
                    disabled ? "zkm-amount-chip--disabled" : "zkm-pressable",
                    selected ? "zkm-amount-chip--selected" : "",
                  ].join(" ")}
                  aria-pressed={selected}
                  disabled={disabled}
                  onClick={() => onPickStake(amount)}
                >
                  {longShotAmount(amount)}
                </button>
              )
            })}
          </div>
        )}
      </div>

      <div className={styles.group}>
        <div className={styles.rowHead}>
          <span className={styles.title}>{copy.oddsTitle}</span>
          {terms.wholePot ? (
            <span className={styles.wholePot}>{copy.wholePotBadge}</span>
          ) : (
            <span className={styles.meta}>
              {fmt(copy.maxBadge, { multiple: multipleFigure(Math.floor(maxForStake)) })}
            </span>
          )}
        </div>
        <div className={styles.chips}>
          {PRESETS.map((m) => {
            const off = disabled || m > longest
            const active = Math.round(terms.multiple) === m
            return (
              <button
                key={m}
                type="button"
                className={[
                  "zkm-btn-reset zkm-amount-chip zkm-amount-chip--flat",
                  off ? "zkm-amount-chip--disabled" : "zkm-pressable",
                  active ? "zkm-amount-chip--selected" : "",
                ].join(" ")}
                aria-pressed={active}
                disabled={off}
                onClick={() => onPickMultiple(m)}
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
          value={sliderStep(multiple, maxForStake)}
          disabled={disabled || maxForStake <= 2}
          aria-label={copy.slider}
          aria-valuetext={multipleFigure(multiple)}
          onChange={(e) => onSlideMultiple(sliderMultiple(Number(e.target.value), maxForStake))}
          data-testid="longshot-slider"
        />
        <div className={styles.ends} aria-hidden="true">
          <span>{multipleFigure(2)}</span>
          <span>{multipleFigure(Math.floor(maxForStake))}</span>
        </div>
        {blocked !== undefined && (
          <p className={styles.note} data-testid="longshot-too-small">
            {fmt(copy.tooSmall, {
              multiple: multipleFigure(blocked),
              pot: longShotAmount(potUnlocking(blocked, config)),
            })}
          </p>
        )}
      </div>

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
            percent: chancePercent(prize, stake),
          })}
        </span>
        <span className={styles.potImpact} data-testid="longshot-stake">
          {terms.wholePot
            ? fmt(copy.potCleared, { pot: longShotAmount(pot) })
            : fmt(copy.potRemains, { remaining: longShotAmount(terms.remainingPot) })}
        </span>
      </div>
    </section>
  )
}
