import {
  backupAddTakesMs,
  bestEffort,
  DEFAULT_PROOF_LATENCY,
  type BurnDurations,
} from "@obsidion/front-core"
import type { Network } from "@obsidion/core/constants"
import type { ObsidionWallet } from "@obsidion/sdk"
import type { PublicClient } from "viem"
import { withTimeout } from "../../lib/withTimeout"
import { burnLanding } from "../withdraw/burnTiming"
import { speedupEstimator } from "../withdraw/useFasterWithdrawal"

/** A cold proof calibration scans L1 logs; past this the bound takes the usual proof time. */
const CALIBRATE_WITHIN_MS = 10_000

/** The most an add takes from paying, by this device's burns and the rollup's epochs and proofs. */
export async function readBackupAddTakesMs(
  durations: BurnDurations,
  network: Network,
  node: ObsidionWallet["node"],
  client: PublicClient,
): Promise<number> {
  const estimator = speedupEstimator(network, node, client)
  const [landing, constants, calibration] = await Promise.all([
    burnLanding(durations),
    node.getL1Constants(),
    bestEffort("timeout", withTimeout(estimator.calibrate(), CALIBRATE_WITHIN_MS)),
  ])
  const fullProof = calibration?.fullProofSeconds ?? DEFAULT_PROOF_LATENCY.fullProofSeconds
  return backupAddTakesMs(landing.latest, constants, fullProof)
}
