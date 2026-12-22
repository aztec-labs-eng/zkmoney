import { BlockNumber } from "@aztec-labs/aztec.js/fields"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  backupAddTakesMs,
  DEFAULT_PROOF_LATENCY,
  type BackupAddRelease,
  type BurnDurations,
  type QueryFactory,
  type Ready,
  type WithdrawalPhase,
  type WithdrawalRecord,
  type WithdrawalSpeedupEstimator,
  type Service,
  burnLanding,
  SWAP_QUOTE_REFRESH_MS,
  within,
} from "@obsidion/front-core/headless"
import type { ObsidionWallet } from "@obsidion/sdk"

export type SpeedupPage = { speedupEstimator: Service<WithdrawalSpeedupEstimator> }

const CALIBRATE_WITHIN_MS = 10_000

export async function readBackupAddTakesMs(
  durations: BurnDurations,
  page: SpeedupPage,
  node: ObsidionWallet["node"],
): Promise<number> {
  const calibrate = page.speedupEstimator.ready().then((estimator) => estimator.calibrate())
  const [landing, constants, calibration] = await Promise.all([
    burnLanding(durations),
    node.getL1Constants(),
    bestEffort("timeout", within(calibrate, "proof calibration", { ms: CALIBRATE_WITHIN_MS })),
  ])
  const fullProof = calibration?.fullProofSeconds ?? DEFAULT_PROOF_LATENCY.fullProofSeconds
  return backupAddTakesMs(landing.latest, constants, fullProof)
}

type ReleasePage = SpeedupPage & { wallet: Service<ObsidionWallet> }

async function estimateFunding(
  estimator: WithdrawalSpeedupEstimator,
  node: ObsidionWallet["node"],
  durations: BurnDurations,
  landedBlock: number | undefined,
) {
  if (landedBlock === undefined) {
    const landing = await burnLanding(durations)
    return { landingSeconds: landing.expected, estimate: await estimator.estimate(landing) }
  }
  const header = (await node.getBlockData(BlockNumber(landedBlock)))?.header
  if (!header) throw new WalletError("unknown", `no L2 block ${landedBlock}`)
  const landedAt = Number(header.globalVariables.timestamp)
  return { landingSeconds: 0, landedAt, estimate: await estimator.estimateLanded(landedAt) }
}

async function loadRelease(
  durations: BurnDurations,
  { wallet: { node }, speedupEstimator: estimator }: Ready<ReleasePage>,
  landedBlock: number | undefined,
): Promise<BackupAddRelease> {
  const [constants, { estimate, ...landing }] = await Promise.all([
    node.getL1Constants(),
    estimateFunding(estimator, node, durations, landedBlock),
  ])
  return {
    ...landing,
    standardEtaSeconds: estimate.standardEtaSeconds,
    tippedEtaSeconds: estimate.tippedEtaSeconds,
    l1SlotSeconds: constants.ethereumSlotDuration,
  }
}

export const backupAddReleases = (
  query: QueryFactory,
  durations: BurnDurations,
  needs: ReleasePage,
) =>
  query<[landedBlock: number | undefined], BackupAddRelease, ReleasePage>("backupAddRelease", {
    needs,
    load: (landedBlock, _signal, ready) => loadRelease(durations, ready, landedBlock),
    poll: SWAP_QUOTE_REFRESH_MS,
  })

export type BackupAddReleases = ReturnType<typeof backupAddReleases>

const LANDED_PHASES: ReadonlySet<WithdrawalPhase> = new Set<WithdrawalPhase>([
  "l2_mined",
  "awaiting_proven",
  "finalizing_l1",
  "done",
])

export const fundingBlock = (
  row?: Pick<WithdrawalRecord, "phase" | "blockNumber">,
): number | undefined => (row && LANDED_PHASES.has(row.phase) ? row.blockNumber : undefined)
