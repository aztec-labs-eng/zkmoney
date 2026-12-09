/**
 * A game's frame before its pot is read: its name and how it works once its class is known, skeletons
 * for the pot and the history, and what the page waits on, from the wallet's boot.
 */
import type { DoublerConfig } from "@obsidion/sdk"
import { useSession } from "../../../session/session"
import { usePxeBoot } from "../../shell/PxeBoot/PxeBoot"
import { ActivityListSkeleton, BalanceSkeleton, TextSkeleton } from "../../parts/Skeletons"
import sides from "../doubler.copy"
import shared from "../doubler.module.css"
import { DoublerCoin } from "../DoublerCoin/DoublerCoin"
import { GameExplainer } from "../GameExplainer/GameExplainer"
import copy from "./GameLoading.copy"
import styles from "./GameLoading.module.css"

export function GameLoading({
  variant,
  waiting,
}: {
  variant: DoublerConfig["variant"] | undefined
  /** What the page waits on instead, when it is not the wallet's boot or the read. */
  waiting?: string
}) {
  const { bootStatus } = usePxeBoot(useSession().page)
  return (
    <div className={shared.screen} data-testid="doubler-loading">
      <div className={shared.hero}>
        <DoublerCoin heads size={96} />
        {variant ? (
          <div className={styles.kicker}>{sides.names[variant]}</div>
        ) : (
          <TextSkeleton width={140} />
        )}
        <BalanceSkeleton width={150} height={64} />
        <TextSkeleton width={170} />
      </div>
      <p className={styles.stage} role="status" data-testid="doubler-loading-stage">
        {waiting ?? (bootStatus === "ready" ? copy.reading : copy.starting)}
      </p>
      {variant && <GameExplainer variant={variant} />}
      <ActivityListSkeleton rows={2} />
    </div>
  )
}
