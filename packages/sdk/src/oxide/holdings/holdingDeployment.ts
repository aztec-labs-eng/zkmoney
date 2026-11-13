// A vault's move runs on its deployment's `MultiStepExecutor`: one withdrawal whose user payload
// routes the funds through the executor's adapters into the other bridge's portal.
import { isSpot } from "@obsidion/core/oxide"
import type {
  ExecutorHolding,
  MultiStepExecutor,
  PriceSource,
  SpotTerms,
  SwapHop,
} from "@obsidion/core/oxide"
import { WalletError } from "@obsidion/core/errors"
import { WethAdapterAbi } from "@oxide/l1-contracts/artifacts.js"
import type { MultiStepPayload } from "@oxide/l1-contracts/multi_step/index.js"
import { erc4626Abi, getAddress, isAddressEqual } from "viem"
import type { Address, PublicClient } from "viem"
import type { HoldingAdapters } from "./adapters.js"
import { bindConversion } from "./conversion.js"
import type { BoundConversion } from "./conversion.js"
import { bindTerms } from "./terms.js"
import type { BoundTerms } from "./terms.js"

/** The L1 addresses a move of one vault routes through. */
export interface HoldingDeployment {
  chainId: bigint
  executor: Address
  portalDepositAdapter: Address
  /** The base's portal and its token: where moves come from and go back to. */
  base: { portal: Address; token: Address }
  /**
   * The holding's portal, its token, and what its terms step takes: the vault's asset, or the
   * token itself when there is no vault step.
   */
  held: { portal: Address; token: Address; asset: Address }
  spot?: SpotDeployment
  /** Pays the relayer what a release gains it; a tip lane pays it. */
  operationExecutor?: Address
  /** The executor's adapter that unwraps and wraps `token`, read for a spot holding. */
  wethAdapter?: { address: Address; token: Address }
}

/** A swap hop whose token is checksummed. */
export type CheckedSwapHop = SwapHop & { token: Address }

/** A spot holding's swap path, price and direct pairs, its addresses checksummed. */
export interface SpotDeployment {
  path: CheckedSwapHop[]
  price: PriceSource
  maxSlippageBps: bigint
  pairs?: CheckedSwapHop[]
}

/** The executor's adapter of `kind`, which the holding's catalog entry guarantees. */
export function executorAdapter(executor: MultiStepExecutor, kind: string): Address {
  const address = executor.adapters[kind]
  if (address === undefined) {
    throw new WalletError("invariant", `${executor.id} has no ${kind} adapter`)
  }
  return getAddress(address)
}

/** `holding`'s deployment on chain `chainId`, whose terms step takes and pays `asset`. */
export function holdingDeployment(
  holding: ExecutorHolding,
  chainId: bigint,
  asset: Address,
  wethAdapter?: HoldingDeployment["wethAdapter"],
): HoldingDeployment {
  const { executor, base, held } = holding
  const { operationExecutor } = executor
  return {
    chainId,
    executor: getAddress(executor.address),
    portalDepositAdapter: executorAdapter(executor, "portalDeposit"),
    base: { portal: getAddress(base.portal), token: getAddress(base.underlying) },
    held: {
      portal: getAddress(held.portal),
      token: getAddress(held.underlying),
      asset: getAddress(asset),
    },
    ...(isSpot(holding) && { spot: spotDeployment(holding.spot) }),
    ...(operationExecutor && { operationExecutor: getAddress(operationExecutor) }),
    ...(wethAdapter && { wethAdapter }),
  }
}

const checksummed = (hops: readonly SwapHop[]): CheckedSwapHop[] =>
  hops.map((hop) => ({ fee: hop.fee, token: getAddress(hop.token) }))

function spotDeployment({ path, price, maxSlippageBps, pairs }: SpotTerms): SpotDeployment {
  return {
    path: checksummed(path),
    price: { ...price, feed: getAddress(price.feed) },
    maxSlippageBps: BigInt(maxSlippageBps),
    ...(pairs && { pairs: checksummed(pairs) }),
  }
}

/**
 * Reads the chain, the vault's asset and, for a spot holding, what the executor's WETH adapter
 * wraps: the facts of a deployment the manifest leaves out. A holding with no vault step reads no
 * asset: WETH9 answers `asset()` with empty data.
 */
export async function readHoldingDeployment(
  client: Pick<PublicClient, "getChainId" | "readContract">,
  holding: ExecutorHolding,
): Promise<HoldingDeployment> {
  const token = getAddress(holding.held.underlying)
  const weth = holding.executor.adapters.weth
  const [chainId, asset, wrapped] = await Promise.all([
    client.getChainId(),
    holding.terms === "none"
      ? token
      : client.readContract({ address: token, abi: erc4626Abi, functionName: "asset" }),
    isSpot(holding) && weth
      ? client.readContract({
          address: getAddress(weth),
          abi: WethAdapterAbi,
          functionName: "WETH",
        })
      : undefined,
  ])
  const wethAdapter = wrapped && weth ? { address: getAddress(weth), token: wrapped } : undefined
  return holdingDeployment(holding, BigInt(chainId), asset, wethAdapter)
}

/**
 * Throws `move.routeMismatch` unless the withdrawal pays the manifest's executor and its route pays
 * and calls only the executor's adapters, so a stale or foreign deployment never receives a move.
 */
export function assertRouteOnExecutor(
  withdrawal: { executor: Address; payload: MultiStepPayload },
  executor: MultiStepExecutor,
): void {
  if (!isAddressEqual(withdrawal.executor, getAddress(executor.address))) {
    throw new WalletError(
      "move.routeMismatch",
      `the route runs on ${withdrawal.executor}, not ${executor.address}`,
    )
  }
  const adapters = Object.values(executor.adapters).map((a) => getAddress(a))
  const { payload } = withdrawal
  const paid = [
    payload.remainderRecipient,
    ...payload.transfers.map((transfer) => transfer.recipient),
    ...payload.steps.map((step) => step.target),
  ]
  const stranger = paid.find((address) => !adapters.some((a) => isAddressEqual(a, address)))
  if (stranger) {
    throw new WalletError("move.routeMismatch", `the route pays ${stranger}, not an adapter`)
  }
}

/** A vault's deployment, with its terms and conversion bound to the executor's adapters. */
export interface HoldingRoute {
  deployment: HoldingDeployment
  terms: BoundTerms
  conversion: BoundConversion
}

/**
 * Reads `holding`'s deployment and binds its terms and conversion through `adapters`. Throws
 * `holding.unsupported` when neither routes it, and `move.routeUnread` when a read fails.
 */
export async function readHoldingRoute(
  client: Pick<PublicClient, "getChainId" | "readContract" | "getBlock" | "simulateBlocks">,
  adapters: HoldingAdapters,
  holding: ExecutorHolding,
): Promise<HoldingRoute> {
  try {
    const deployment = await readHoldingDeployment(client, holding)
    const terms = bindTerms(adapters.terms, client, holding, deployment)
    const conversion = await bindConversion(adapters.conversions, client, holding, deployment)
    return { deployment, terms, conversion }
  } catch (error) {
    if (error instanceof WalletError) throw error
    throw new WalletError("move.routeUnread", `${holding.id}: ${String(error)}`, { cause: error })
  }
}
