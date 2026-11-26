/** The pot: its amount, the odds, the play button, any flip already in the air, and the game's link to pass on. */
import { useState } from "react"
import { WalletError } from "@obsidion/core/errors"
import type { ErrorCode } from "@obsidion/front-core"
import { CopyableLinkRow, PrimaryGradientButton } from "@obsidion/web-ds"
import type { DoublerConfig } from "@obsidion/sdk"
import { errorMessage } from "../../../errors/catalog"
import { fmt } from "../../../lib/fmt"
import {
  countdown,
  doublerAmount,
  winPayout,
  type DoublerScene,
  type PotHold,
  type RevealedFlip,
} from "../doubler"
import sides from "../doubler.copy"
import { DoublerCoin } from "../DoublerCoin/DoublerCoin"
import { copyDoublerLink } from "../doublerShare"
import { GameExplainer } from "../GameExplainer/GameExplainer"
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
  hold,
  withdrawing = false,
  withdrawn,
  withdrawError,
  shareUrl,
  overCap,
  onPlay,
  onShowFlip,
  onShare,
  onWithdraw,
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
  /** Who holds a "pot" game's pot; undefined on a classic game. */
  hold?: PotHold
  withdrawing?: boolean
  /** The pot this wallet just withdrew. */
  withdrawn?: bigint
  withdrawError?: ErrorCode
  /** The game's link to pass on: its short link when there is one. */
  shareUrl: string
  /** The token's transfer limit, when a win on this pot would pay past it: play is off. */
  overCap?: bigint
  onPlay: () => void
  onShowFlip: () => void
  onShare: () => void
  onWithdraw?: () => void
}) {
  const [copied, setCopied] = useState(false)
  const stake = playPot ?? pot
  const amount = doublerAmount(stake)
  const odds = fmt(copy.odds, { stake: amount, payout: doublerAmount(winPayout(stake, config)) })
  return (
    <div className={shared.screen}>
      <div className={shared.hero}>
        <DoublerCoin heads size={96} />
        <div className={styles.kicker}>{sides.names[config.variant]}</div>
        <div className={shared.big} data-testid="doubler-pot">
          {amount}
        </div>
        <div className={styles.sub}>
          {scene.kind === "expired" ? copy.expired : scene.kind === "empty" ? copy.empty : odds}
        </div>
        {scene.kind === "empty" && <div className={shared.muted}>{copy.emptyNote}</div>}
        {scene.kind === "open" && scene.endsAt !== undefined && (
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
      {hold && (
        <div className={styles.hold} data-testid="doubler-hold">
          <span>
            {hold.by === "you"
              ? copy.heldByYou
              : hold.by === "player"
              ? copy.heldByPlayer
              : copy.heldByHouse}
          </span>
          {hold.by === "you" && (
            <span className={styles.holdAmount}>{doublerAmount(hold.amount)}</span>
          )}
        </div>
      )}
      {hold?.by === "you" && (
        <PrimaryGradientButton
          title={
            hold.withdraw
              ? fmt(copy.withdraw, { amount: doublerAmount(hold.amount) })
              : copy.withdrawWait
          }
          isLoading={withdrawing}
          isDisabled={!hold.withdraw}
          onClick={onWithdraw}
          testId="doubler-withdraw-pot"
        />
      )}
      {withdrawn !== undefined && (
        <div className={styles.withdrawn} data-testid="doubler-withdrawn">
          {fmt(copy.withdrawn, { amount: doublerAmount(withdrawn) })}
        </div>
      )}
      {withdrawError && (
        <div className={styles.error}>{errorMessage(new WalletError(withdrawError))}</div>
      )}
      {overCap !== undefined && (
        <div className={styles.error} data-testid="doubler-over-cap">
          {fmt(copy.overCap, { cap: doublerAmount(overCap) })}
        </div>
      )}
      {(scene.kind === "open" || scene.kind === "pending") &&
        hold?.by !== "you" &&
        overCap === undefined && (
          <PrimaryGradientButton
            title={
              playPot !== undefined ? fmt(copy.play, { amount: doublerAmount(playPot) }) : copy.busy
            }
            isDisabled={playPot === undefined}
            onClick={onPlay}
            testId="doubler-play"
          />
        )}
      <div className={styles.share}>
        <CopyableLinkRow
          className={styles.link}
          url={shareUrl.replace(/^https?:\/\//, "")}
          copied={copied}
          onCopy={() => void copyDoublerLink(shareUrl).then(setCopied)}
        />
        <PrimaryGradientButton
          title={copy.share}
          leadingIcon="share"
          buttonStyle="secondary"
          onClick={onShare}
          testId="doubler-pot-share"
        />
      </div>
      <GameExplainer variant={config.variant} />
    </div>
  )
}
