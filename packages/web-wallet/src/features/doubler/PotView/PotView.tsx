/** The pot: its amount, the odds, the play button, and any flip already in the air. */
import { PrimaryGradientButton } from "@obsidion/web-ds"
import type { DoublerConfig } from "@obsidion/sdk"
import { fmt } from "../../../lib/fmt"
import { BrandLockup } from "../../../ui/BrandLockup"
import { countdown, doublerAmount, winPayout, type DoublerScene } from "../doubler"
import { DoublerCoin } from "../DoublerCoin/DoublerCoin"
import shared from "../doubler.module.css"
import copy from "./PotView.copy"
import styles from "./PotView.module.css"

export function PotView({
  scene,
  pot,
  config,
  now,
  onPlay,
  onShowFlip,
}: {
  scene: DoublerScene
  /** The game's pot; under a pending flip, the one it stakes. */
  pot: bigint
  config: DoublerConfig
  now: number
  onPlay: () => void
  onShowFlip: () => void
}) {
  const amount = doublerAmount(pot)
  const odds = fmt(copy.odds, { stake: amount, payout: doublerAmount(winPayout(pot, config)) })
  return (
    <div className={shared.screen}>
      <BrandLockup />
      <div className={shared.hero}>
        <DoublerCoin heads size={96} />
        <div className={styles.kicker}>{copy.kicker}</div>
        <div className={shared.big} data-testid="doubler-pot">
          {amount}
        </div>
        <div className={styles.sub}>{scene.kind === "expired" ? copy.expired : odds}</div>
        {scene.kind === "open" && (
          <div className={shared.muted}>
            {fmt(copy.endsIn, { time: countdown(scene.endsAt - now) })}
          </div>
        )}
      </div>
      {scene.kind === "pending" && (
        <button
          type="button"
          className={`zkm-btn-reset ${styles.pending}`}
          onClick={scene.mine ? onShowFlip : undefined}
          disabled={!scene.mine}
          data-testid="doubler-pending"
        >
          <span>
            {scene.landsAt === undefined || scene.landsAt <= now
              ? copy.landing
              : fmt(scene.mine ? copy.yourFlip : copy.otherFlip, {
                  time: countdown(scene.landsAt - now),
                })}
          </span>
          {scene.mine && <span aria-hidden="true">{copy.open}</span>}
        </button>
      )}
      {scene.kind !== "expired" && (
        <PrimaryGradientButton
          title={scene.kind === "pending" ? copy.busy : fmt(copy.play, { amount })}
          isDisabled={scene.kind !== "open"}
          onClick={onPlay}
          testId="doubler-play"
        />
      )}
    </div>
  )
}
