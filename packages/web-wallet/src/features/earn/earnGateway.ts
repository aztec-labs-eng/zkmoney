/**
 * The Earn rail for the browser: one `EarnService` per page load, chosen by the build flags, and
 * the port calls the sheets run as user operations. Only the mock rail exists today
 * (`VITE_EARN_MOCK_RAIL`): it walks the stake and exit ladders on a timer, moves no funds and says
 * so through `capabilities.movesFunds`. Without it there is no service, and the page renders the
 * unavailable card. The Sky adapter lands in {@link getEarnService} with no UI edit; what else
 * flips with it is {@link EARN_SWITCHOVER_CHECKLIST}.
 */
import {
  createMockEarnService,
  sharesToDai,
  type EarnMove,
  type EarnService,
  type EarnStage,
} from "@obsidion/front-core"
import { earnMockRailEnabled } from "../../config/features"
import { showReportableError } from "../../errors/errorModal"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { isFlowCancelled, runOperation } from "../operations/operations"
import { usdCompactAtomic } from "./earnFormat"
import { readEarnMockProfile } from "./earnMockOptions"

/** What the composition root hands the rail. Read through thunks, so the latest render's win. */
export interface EarnGatewayDeps {
  /** Home in DAI base units, null while unknown: a stake's `maxAtomic` reads it. */
  homeBalanceAtomic: () => bigint | null
  /** The connected Ethereum wallet: the `raw-susds` exit shows only for the recipient. */
  connectedL1Address?: () => string | undefined
}

let deps: EarnGatewayDeps | undefined
let service: EarnService | null | undefined

/**
 * The page's `EarnService`, built once and memoized (`null` too: the flag is a build constant).
 * Every call refreshes the deps the service reads through, so the mount's fresh `useBalance`
 * closure is what a quote sees, not the first render's.
 */
export function getEarnService(input: EarnGatewayDeps): EarnService | null {
  deps = input
  if (service === undefined) service = buildEarnService()
  return service
}

function buildEarnService(): EarnService | null {
  if (!earnMockRailEnabled) {
    // Leila: return createSkyEarnService(...) here (runBurn via withdrawGateway, broadcastResolvedSipa via getSipaDepositGateway())
    return null
  }
  return createMockEarnService(webStorage, {
    profile: readEarnMockProfile(),
    homeBalanceAtomic: () => deps?.homeBalanceAtomic() ?? null,
    connectedL1Address: () => deps?.connectedL1Address?.(),
  })
}

/** Test seam: drops the memoized service so a suite can exercise more than one flag or profile. */
export function resetEarnServiceForTests(): void {
  service = undefined
  deps = undefined
}

/**
 * A stake as one user operation: `runOperation` holds the single-flight gate and the record the
 * bell shows, and the port call resolves once the move is recorded and the burn is on its way. A
 * failure reaches the error modal here, so every sheet reports the same way; a cancel (a closed
 * passkey prompt, or a stage callback throwing "Cancelled") is rethrown quietly for the sheet to
 * return to confirm. The sheet closes through `OperationHandOff`, never on this promise.
 */
export function runStake(
  service: EarnService,
  inputAtomic: bigint,
  onStage?: (stage: EarnStage) => void,
): Promise<EarnMove> {
  // Minted as the deposit flow mints its ids: `nextOperationId` takes a `TxKind`, which has no
  // Earn kinds.
  const operationId = `earn-stake_${crypto.randomUUID()}`
  return reported(
    runOperation(
      { operationId, flow: "earn-stake", summary: `${usdCompactAtomic(inputAtomic)} to Savings` },
      () => service.stake(inputAtomic, { onStage, operationId }),
      (move) => move.hashes.l2Tx,
    ),
    "earn:stake",
  )
}

/** The exit back to Account, run as {@link runStake} is; `sharesAtomic` is what the port burns. */
export function runExitToL2(
  service: EarnService,
  sharesAtomic: bigint,
  onStage?: (stage: EarnStage) => void,
): Promise<EarnMove> {
  const operationId = `earn-exit_${crypto.randomUUID()}`
  return reported(
    runOperation(
      { operationId, flow: "earn-exit", summary: exitSummary(service, sharesAtomic) },
      () => service.exitToL2(sharesAtomic, { onStage, operationId }),
      (move) => move.hashes.l2Tx,
    ),
    "earn:exit",
  )
}

/** "$500 to Account": the shares at the last read's price; the quote's own figure is on the sheet. */
function exitSummary(service: EarnService, sharesAtomic: bigint): string {
  const price = service.getSnapshot().position?.sharePriceAtomic
  if (price === undefined) return "Withdrawal to Account"
  return `${usdCompactAtomic(sharesToDai(sharesAtomic, price))} to Account`
}

async function reported<T>(run: Promise<T>, context: string): Promise<T> {
  try {
    return await run
  } catch (e) {
    if (!isFlowCancelled(e)) showReportableError(e, context)
    throw e
  }
}

/**
 * What flips when the Sky adapter replaces the mock. The mock moves nothing, so the two gates that
 * protect real funds stay off `/earn` on purpose (a name still awaiting its deposit must not meet
 * the activation sheet over a simulation), and the flag that ships the mock is set per preview
 * target. Each line names the file it changes.
 */
export const EARN_SWITCHOVER_CHECKLIST: readonly string[] = [
  'Add "/earn" to ACTIVATION_GATED in ui/AppShell.tsx: a real stake moves funds.',
  "Move the earn route under <SponsoredRailGate /> in App.tsx: the burn is ClaimFPC-sponsored, " +
    "so an account the L1 registry has not registered cannot pay for it.",
  "Set earnEnabled in config/features.ts from the wired adapter, and drop VITE_EARN_MOCK_RAIL " +
    "from .github/workflows/ci-web-wallet-preview.yml.",
]
