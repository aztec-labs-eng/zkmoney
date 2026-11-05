// How a yield holding's token takes and returns its base's asset. Each terms kind is one module
// under `terms/`, and the caller's map is the one registry, as conversions are.
import type {
  HoldingFeature,
  MultiStepFeature,
  TermsKind,
  YieldFeature,
} from "@obsidion/core/oxide"
import type { Step } from "@oxide/l1-contracts/multi_step/index.js"
import { maxUint256 } from "viem"
import type { Address, PublicClient } from "viem"
import type { TipTokenPrice } from "../tip/tipQuote.js"
import type { MoveDirection } from "./moveRoute.js"

export type TermsClient = Pick<PublicClient, "readContract">

/** The reads a move prices its terms step with. */
export interface TermsReader {
  maxDeposit(receiver: Address): Promise<bigint>
  maxRedeem(owner: Address): Promise<bigint>
  convertToShares(assets: bigint): Promise<bigint>
  convertToAssets(shares: bigint): Promise<bigint>
}

/** A holding's terms on one deployment's adapters. */
export interface BoundTerms {
  /** What the held token is worth in. */
  asset: Address
  reader: TermsReader
  /** The step into the held token moving in, out of it moving out; it returns `minOut` or more. */
  steps(direction: MoveDirection, minOut: bigint): Step[]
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
    steps: () => [],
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
