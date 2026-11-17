import { useState } from "react"
import {
  quoteFasterWithdrawal,
  serviceStatus,
  shownOffer,
  speedupEstimatorService,
  UNREAD,
  useStore,
  type BurnDurations,
  type FasterWithdrawalQuote,
  type FasterWithdrawalState,
  type Service,
  type WithdrawalSpeedupEstimator,
} from "@obsidion/front-core"
import type { ObsidionWallet } from "@obsidion/sdk"
import type { WebWalletConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { useSession, type Session } from "../../session/session"

/** The page's estimator over its wallet's node and its L1. */
export const pageSpeedupEstimator = (
  wallet: Service<ObsidionWallet>,
  config: WebWalletConfig,
): Service<WithdrawalSpeedupEstimator> =>
  speedupEstimatorService(wallet, () => l1PublicClient(config))

/** {@link quoteFasterWithdrawal} over the page's L1 and deployment. */
export const loadFasterWithdrawal = (
  durations: BurnDurations,
  page: Pick<Session["page"], "config" | "chain" | "speedupEstimator">,
  signal: AbortSignal,
): Promise<FasterWithdrawalQuote> =>
  quoteFasterWithdrawal(
    {
      durations,
      oxideTuple: page.chain.oxideTuple,
      speedupEstimator: page.speedupEstimator,
      publicClient: l1PublicClient(page.config),
      l1ChainId: page.config.l1ChainId,
    },
    signal,
  )

/**
 * The faster option while `active` and the wallet's node is up; none while loading or at a zero tip.
 * It loads until a quote answers or gives up, or until `answerWithinMs` after the view opened.
 */
export function useFasterWithdrawal({
  active,
  answerWithinMs,
}: {
  active: boolean
  /** A shorter wait of the view's own for its first quote. */
  answerWithinMs?: number
}): FasterWithdrawalState {
  const { fasterOffer, page, wallet } = useSession()
  const built = useStore(wallet, serviceStatus) === "ready"
  // A demo page's stand-in reads no node, so it needs no wallet.
  const on = active && (!!page.loaders.fasterOffer || built)
  const [openedAt, setOpenedAt] = useState<number>()
  if (on !== (openedAt !== undefined)) setOpenedAt(on ? page.now() : undefined)
  const state = useStore(on ? fasterOffer : UNREAD)
  const now = useStore(page.seconds)
  if (!on || openedAt === undefined) return { current: false, loading: false }
  return shownOffer(
    state,
    now,
    answerWithinMs === undefined ? undefined : openedAt + answerWithinMs,
  )
}
