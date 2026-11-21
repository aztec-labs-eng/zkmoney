/** The pot arena: live jackpot and interactive target wheel beside the stake + multiplier ticket. */
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { multipleOf, type LongShotConfig, type PendingLongShot } from "@obsidion/sdk"
import { fmt } from "../../../lib/fmt"
import { multipleFigure } from "../../../ui/format"
import { countdown } from "../../doubler/doubler"
import {
  chancePercent,
  longestShot,
  longShotAmount,
  shotTerms,
  type LongShotScene,
  type RevealedShot,
} from "../longShot"
import shared from "../longShot.module.css"
import { OddsPicker } from "../OddsPicker/OddsPicker"
import { ShotDial } from "../ShotDial/ShotDial"
import copy from "./LongShotPot.copy"
import styles from "./LongShotPot.module.css"

export function LongShotPot({
  scene,
  pot,
  pending,
  config,
  now,
  revealed,
  playable,
  stake,
  stakeText,
  stakeError,
  prize,
  multiple,
  onStakeText,
  onPickStake,
  onPickMultiple,
  onSlideMultiple,
  onPlay,
  onShowShot,
}: {
  scene: LongShotScene
  /** The pot a bet stakes against: the open one, or the one a revealed bet's settle leaves. */
  pot: bigint
  /** The bet in the air, whoever placed it. */
  pending: PendingLongShot | undefined
  config: LongShotConfig
  now: number
  /** The pending bet, once its round is out: how it landed, before it settles. */
  revealed?: RevealedShot
  /** Someone can bet now. */
  playable: boolean
  stake: bigint
  stakeText?: string
  stakeError?: string
  prize: bigint
  multiple: number
  onStakeText: (raw: string) => void
  onPickStake: (amount: bigint) => void
  onPickMultiple: (multiple: number) => void
  onSlideMultiple: (multiple: number) => void
  onPlay: () => void
  onShowShot: () => void
}) {
  const terms = shotTerms(pot, stake, prize, config)
  const chance = 1 / terms.multiple
  const shot = pending ? multipleFigure(multipleOf(pending.prize, pending.stake)) : ""
  const expired = scene.kind === "expired"
  const canBet = playable && !stakeError

  return (
    <div className={expired ? styles.single : styles.grid}>
      <section className={styles.arenaCard}>
        <span className={`${styles.kicker} ${expired ? styles.kickerExpired : ""}`}>
          {expired ? copy.expired : copy.kicker}
        </span>

        <div className={styles.dialWrap}>
          <ShotDial
            chance={chance}
            size={210}
            centerLabel={multipleFigure(terms.multiple)}
            centerSub={chancePercent(prize, stake)}
          />
        </div>

        <div className={styles.pot} data-testid="longshot-pot">
          {longShotAmount(pot)}
        </div>

        <div className={styles.sub}>{expired ? copy.expired : copy.pitch}</div>

        {scene.kind === "open" && (
          <div className={shared.muted}>
            {fmt(copy.endsIn, { time: countdown(scene.endsAt - now) })}
          </div>
        )}

        {scene.kind === "pending" && pending && (
          <button
            type="button"
            className={`zkm-btn-reset ${styles.pending}`}
            onClick={scene.mine ? onShowShot : undefined}
            disabled={!scene.mine}
            data-testid="longshot-pending"
          >
            <span>
              {revealed
                ? fmt(
                    !revealed.playerWon
                      ? copy.revealedLost
                      : scene.mine
                      ? copy.revealedYouWon
                      : copy.revealedWon,
                    {
                      multiple: shot,
                      prize: longShotAmount(pending.prize),
                      pot: longShotAmount(pending.pot + pending.stake),
                    },
                  )
                : scene.landsAt === undefined || scene.landsAt <= now
                ? copy.landing
                : fmt(scene.mine ? copy.yourShot : copy.otherShot, {
                    multiple: shot,
                    time: countdown(scene.landsAt - now),
                  })}
            </span>
            {scene.mine && <span aria-hidden="true">{copy.open}</span>}
          </button>
        )}

        <div className={styles.stats}>
          <div className={styles.stat}>
            <span className={styles.statLabel}>{copy.statMax}</span>
            <span className={styles.statVal}>
              {multipleFigure(Math.floor(longestShot(pot, config)))}
            </span>
          </div>
          <div className={styles.stat}>
            <span className={styles.statLabel}>{copy.statMin}</span>
            <span className={styles.statVal}>{longShotAmount(config.minStake)}</span>
          </div>
          <div className={styles.stat}>
            <span className={styles.statLabel}>{copy.statFee}</span>
            <span className={styles.statVal}>{`${Number(config.feeBps) / 100}%`}</span>
          </div>
        </div>
      </section>

      {!expired && (
        <section className={styles.ticketCard}>
          <OddsPicker
            pot={pot}
            config={config}
            stake={stake}
            stakeText={stakeText}
            stakeError={stakeError}
            prize={prize}
            multiple={multiple}
            disabled={!playable}
            onStakeText={onStakeText}
            onPickStake={onPickStake}
            onPickMultiple={onPickMultiple}
            onSlideMultiple={onSlideMultiple}
          />
          <PrimaryGradientButton
            title={
              playable
                ? fmt(copy.play, {
                    amount: longShotAmount(stake),
                    payout: longShotAmount(terms.payout),
                  })
                : copy.busy
            }
            isDisabled={!canBet}
            onClick={onPlay}
            testId="longshot-play"
          />
        </section>
      )}
    </div>
  )
}
