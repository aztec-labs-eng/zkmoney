/** The pot: its amount, the odds to pick, the play button, and any shot already in the air. */
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { multipleOf, type LongShotConfig, type PendingLongShot } from "@obsidion/sdk"
import { fmt } from "../../../lib/fmt"
import { BrandLockup } from "../../../ui/BrandLockup"
import { multipleFigure } from "../../../ui/format"
import { countdown } from "../../doubler/doubler"
import { longShotAmount, shotStake, type LongShotScene, type RevealedShot } from "../longShot"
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
  multiple,
  onPick,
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
  /** The odds picked. */
  multiple: number
  onPick: (multiple: number) => void
  onPlay: () => void
  onShowShot: () => void
}) {
  const stake = shotStake(pot, multiple, config)
  const shot = pending ? multipleFigure(multipleOf(pending.pot, pending.stake)) : ""
  return (
    <div className={shared.screen}>
      <BrandLockup />
      <div className={shared.hero}>
        <ShotDial chance={1 / multiple} size={96} />
        <div className={styles.kicker}>{copy.kicker}</div>
        <div className={shared.big} data-testid="longshot-pot">
          {longShotAmount(pot)}
        </div>
        <div className={styles.sub}>{scene.kind === "expired" ? copy.expired : copy.pitch}</div>
        {scene.kind === "open" && (
          <div className={shared.muted}>
            {fmt(copy.endsIn, { time: countdown(scene.endsAt - now) })}
          </div>
        )}
      </div>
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
                  { multiple: shot, pot: longShotAmount(pending.pot + pending.stake) },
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
      {scene.kind !== "expired" && (
        <>
          <OddsPicker
            pot={pot}
            config={config}
            multiple={multiple}
            disabled={!playable}
            onPick={onPick}
          />
          <PrimaryGradientButton
            title={playable ? fmt(copy.play, { amount: longShotAmount(stake) }) : copy.busy}
            isDisabled={!playable}
            onClick={onPlay}
            testId="longshot-play"
          />
        </>
      )}
    </div>
  )
}
