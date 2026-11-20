/** The pot: its amount, the odds, the play button, and any flip already in the air. */
import { PrimaryGradientButton } from "@obsidion/web-ds"
import type { DoublerConfig } from "@obsidion/sdk"
import { fmt } from "../../../lib/fmt"
import { BrandLockup } from "../../../ui/BrandLockup"
import {
  countdown,
  doublerAmount,
  winPayout,
  type DoublerScene,
  type RevealedFlip,
} from "../doubler"
import sides from "../doubler.copy"
import { DoublerCoin } from "../DoublerCoin/DoublerCoin"
import shared from "../doubler.module.css"
import copy from "./PotView.copy"
import styles from "./PotView.module.css"

export function PotView({
  scene,
  pot,
  config,
  now,
  revealed,
  playPot,
  onPlay,
  onShowFlip,
}: {
  scene: DoublerScene
  /** The pending flip, once its round is out: how it landed, before it settles. */
  revealed?: RevealedFlip
  /** What a bet stakes now; undefined while no one can bet. */
  playPot: bigint | undefined
  /** The game's pot; under a pending flip, the one it stakes. */
  pot: bigint
  config: DoublerConfig
  now: number
  onPlay: () => void
  onShowFlip: () => void
}) {
  const stake = playPot ?? pot
  const amount = doublerAmount(stake)
  const odds = fmt(copy.odds, { stake: amount, payout: doublerAmount(winPayout(stake, config)) })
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
            {revealed
              ? fmt(
                  !revealed.playerWon
                    ? copy.revealedLost
                    : scene.mine
                    ? copy.revealedYouWon
                    : copy.revealedWon,
                  {
                    side: (revealed.landedHeads ? sides.heads : sides.tails).toLowerCase(),
                    pot: doublerAmount(pot * 2n),
                  },
                )
              : scene.landsAt === undefined || scene.landsAt <= now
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
          title={
            playPot !== undefined ? fmt(copy.play, { amount: doublerAmount(playPot) }) : copy.busy
          }
          isDisabled={playPot === undefined}
          onClick={onPlay}
          testId="doubler-play"
        />
      )}
    </div>
  )
}
