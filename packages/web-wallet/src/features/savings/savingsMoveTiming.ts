/**
 * What a move's time note is built from: the slot grid the deposit screen reads, and
 * the release ETA the withdrawal flow's estimator gives for a burn landing at a given time.
 */
import {
  estimateWithdrawalSpeedup,
  resource,
  useResource,
  type Resource,
  type SavingsMoveEta,
  type SavingsMoveTiming,
} from "@obsidion/front-core"
import type { ObsidionWallet } from "@obsidion/sdk"
import { l1PublicClient } from "../../config/oxideTuple"
import { loadArrivalGrid } from "../deposit/depositArrival"
import { etaLabel } from "../withdraw/WithdrawalSpeedPicker"
import { speedupEstimator } from "../withdraw/useFasterWithdrawal"
import { useSession, type Session } from "../../session/session"

/** A burn that has landed: its release is estimated from where it sits in its epoch. */
const LANDED = { expected: 0, earliest: 0, latest: 0 }

type TimingPage = Pick<Session["page"], "config" | "speedupEstimators">

async function loadTiming(
  page: TimingPage,
  node: ObsidionWallet["node"],
): Promise<SavingsMoveTiming> {
  const estimator = speedupEstimator(page, node, l1PublicClient(page.config))
  const [grid, constants, calibration] = await Promise.all([
    loadArrivalGrid(node),
    node.getL1Constants(),
    estimator.calibrate(),
  ])
  return {
    grid,
    releaseSeconds: (landedAtSeconds: number) =>
      estimateWithdrawalSpeedup({ constants, now: landedAtSeconds, landing: LANDED, calibration })
        .standardEtaSeconds,
  }
}

/** The timing every move's note shares, read once the page's wallet is up. */
export const savingsMoveTimingResource = (
  page: TimingPage,
  wallet: Resource<ObsidionWallet>,
): Resource<SavingsMoveTiming> =>
  resource(
    "savingsMoveTiming",
    { from: [wallet], backoff: { baseMs: 30_000, maxMs: 300_000 } },
    ([{ node }]) => loadTiming(page, node),
  )

/** Undefined while the timing loads or where its read failed. */
export const useSavingsMoveTiming = (): SavingsMoveTiming | undefined =>
  useResource(useSession().page.savingsMoveTiming)

/** "About 12 min left" while a leg counts down, "Usually about 25 min" for a typical duration. */
export const savingsEtaCopy = (eta: SavingsMoveEta): string =>
  eta.remaining
    ? `${etaLabel(eta.seconds)} left`
    : `Usually ${etaLabel(eta.seconds).replace(/^About/, "about")}`
