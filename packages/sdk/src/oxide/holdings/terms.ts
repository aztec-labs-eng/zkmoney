// How a yield holding's token takes and returns its base's asset. Each terms kind is one module
// under `terms/`, and the caller's map is the one registry, as conversions are.
import type {
  HoldingFeature,
  MultiStepFeature,
  TermsKind,
  YieldFeature,
} from "@obsidion/core/oxide"
import type { Step } from "@oxide/l1-contracts/multi_step/index.js"
import { maxUint256, type Address, type PublicClient } from "viem"
import type { TipTokenPrice } from "../tip/tipQuote.js"

export type TermsClient = Pick<PublicClient, "readContract">

/** The reads a move prices its terms step with. */
export interface TermsReader {
  maxDeposit(receiver: Address): Promise<bigint>
  maxRedeem(owner: Address): Promise<bigint>
  convertToShares(assets: bigint): Promise<bigint>
  convertToAssets(shares: bigint): Promise<bigint>
}

/**
 * How the held token turns back into its asset. `instant`: a step inside the move's own route,
 * returning `minOut` or more. A vault that queues its exit is another kind, whose route only
 * requests the exit and whose move waits for the queue to pay.
 */
export type TermsExit = { kind: "instant"; steps(minOut: bigint): Step[] }

/** A holding's terms on one deployment's adapters. */
export interface BoundTerms {
  /** What the held token is worth in. */
  asset: Address
  reader: TermsReader
  /** The step into the held token; it returns `minOut` or more. */
  enter(minOut: bigint): Step[]
  exit: TermsExit
  /** How the relayer prices a tip in the held token; a spot holding's is its feed. */
  tipPrice?: TipTokenPrice
}

export interface TermsAdapter {
  readonly kind: TermsKind
  /** Reads the adapter it needs from the executor feature. Throws when the feature lacks it. */
  bind(
    client: TermsClient,
    feature: MultiStepFeature,
    chainId: bigint,
    holding: YieldFeature,
  ): Promise<BoundTerms>
}

export type TermsAdapters = Partial<Record<TermsKind, TermsAdapter>>

/** The map a caller resolves yield holdings' terms through. */
export const termsAdapters = (...adapters: TermsAdapter[]): TermsAdapters =>
  Object.fromEntries(adapters.map((adapter) => [adapter.kind, adapter]))

/** A spot holding's terms: its token is its asset, with no step and no limit. */
export function spotTerms(token: Address): BoundTerms {
  const same = async (amount: bigint) => amount
  const unlimited = async () => maxUint256
  return {
    asset: token,
    reader: {
      maxDeposit: unlimited,
      maxRedeem: unlimited,
      convertToShares: same,
      convertToAssets: same,
    },
    enter: () => [],
    exit: { kind: "instant", steps: () => [] },
  }
}

/** The adapter `holding`'s terms kind names, or why there is none. */
export function termsAdapterOf(
  adapters: TermsAdapters,
  holding: HoldingFeature,
): TermsAdapter | string | undefined {
  if (holding.kind === "spot") return undefined
  return adapters[holding.terms] ?? `terms ${holding.terms} have no implementation`
}
