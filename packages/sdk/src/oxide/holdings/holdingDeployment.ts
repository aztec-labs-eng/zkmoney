// A holding's move runs on its deployment's `MultiStepExecutor`: one withdrawal whose user payload
// routes the funds through the shared adapters into the other bridge's portal.
import type { HoldingFeature, HoldingKind, MultiStepFeature } from "@obsidion/core/oxide"
import type { MultiStepPayload } from "@oxide/l1-contracts/multi_step/index.js"
import { getAddress, isAddressEqual } from "viem"
import type { Address, PublicClient } from "viem"
import { bindConversion } from "./conversion.js"
import type { BoundConversion, ConversionAdapters } from "./conversion.js"
import { spotTerms, termsAdapterOf } from "./terms.js"
import type { BoundTerms, TermsAdapters } from "./terms.js"

export interface HoldingDeployment {
  chainId: bigint
  kind: HoldingKind
  executor: Address
  portalDepositAdapter: Address
  /** The base's portal and its token: where moves come from and go back to. */
  base: { portal: Address; token: Address }
  /** The holding's portal, its token, and what the token is worth in. */
  held: { portal: Address; token: Address; asset: Address }
  /** A spot holding's USD feed for its asset. */
  feed?: Address
}

/** A holding's L1 deployment, with its conversion and terms bound to the executor's adapters. */
export interface HoldingRoute {
  deployment: HoldingDeployment
  conversion: BoundConversion
  terms: BoundTerms
}

export class UnsupportedHoldingError extends Error {
  constructor(readonly holding: string, readonly reason: string) {
    super(`holding ${holding}: ${reason}`)
    this.name = "UnsupportedHoldingError"
  }
}

/** `holding`'s terms, bound to `feature`'s adapters. */
export async function bindTerms(
  adapters: TermsAdapters,
  client: Pick<PublicClient, "readContract">,
  args: { chainId: bigint; feature: MultiStepFeature; holding: HoldingFeature },
): Promise<BoundTerms> {
  const { holding } = args
  const adapter = termsAdapterOf(adapters, holding)
  if (typeof adapter === "string") throw new UnsupportedHoldingError(holding.id, adapter)
  if (!adapter || holding.kind !== "yield") {
    return spotTerms(getAddress(holding.held.underlying))
  }
  return adapter.bind(client, args.feature, args.chainId, holding).catch((error: unknown) => {
    throw new UnsupportedHoldingError(
      holding.id,
      error instanceof Error ? error.message : String(error),
    )
  })
}

/** The addresses a move of `holding` routes through, from its bound terms. */
export function holdingDeployment(
  args: { chainId: bigint; executor: MultiStepFeature; holding: HoldingFeature },
  terms: Pick<BoundTerms, "asset">,
): HoldingDeployment {
  const { executor, holding } = args
  return {
    chainId: args.chainId,
    kind: holding.kind,
    executor: getAddress(executor.multiStepExecutor),
    portalDepositAdapter: getAddress(executor.adapters.portalDeposit),
    base: {
      portal: getAddress(holding.base.portal),
      token: getAddress(holding.base.underlying),
    },
    held: {
      portal: getAddress(holding.held.portal),
      token: getAddress(holding.held.underlying),
      asset: getAddress(terms.asset),
    },
    ...(holding.kind === "spot" && holding.feed ? { feed: getAddress(holding.feed) } : {}),
  }
}

/** `holding`'s route: its terms and conversion through `adapters`, on the executor's adapters. */
export async function readHoldingRoute(
  client: Pick<PublicClient, "readContract" | "getBlock">,
  adapters: { conversions: ConversionAdapters; terms: TermsAdapters },
  args: { chainId: bigint; executor: MultiStepFeature; holding: HoldingFeature },
): Promise<HoldingRoute> {
  const feature = args.executor
  const [terms, conversion] = await Promise.all([
    bindTerms(adapters.terms, client, { ...args, feature }),
    bindConversion(adapters.conversions, client, { ...args, feature }),
  ])
  return { deployment: holdingDeployment(args, terms), conversion, terms }
}

/**
 * Throws unless the withdrawal pays the manifest's executor and its route funds and calls only the
 * feature's adapters, or the `payee` a send names, so a stale or foreign deployment never receives
 * a move.
 */
export function assertRouteOnFeature(
  withdrawal: { executor: Address; payload: MultiStepPayload },
  feature: MultiStepFeature,
  payee?: Address,
): void {
  if (!isAddressEqual(withdrawal.executor, feature.multiStepExecutor as Address)) {
    throw new Error(
      `The route runs on ${withdrawal.executor}, not the manifest's ${feature.multiStepExecutor}`,
    )
  }
  const adapters = [...(Object.values(feature.adapters) as Address[]), ...(payee ? [payee] : [])]
  const { payload } = withdrawal
  const paid = [
    payload.remainderRecipient,
    ...payload.transfers.map((transfer) => transfer.recipient),
    ...payload.steps.map((step) => step.target),
  ]
  const stranger = paid.find((address) => !adapters.some((a) => isAddressEqual(a, address)))
  if (stranger) throw new Error(`The route pays ${stranger}, which the manifest does not name`)
}
