// A token position's exit to L1 in native ETH: one withdrawal of the WETH bridge whose route unwraps
// it on the executor's WETH adapter and pays the ETH to an L1 address.
import type { MultiStepFeature } from "@obsidion/core/oxide"
import { adapters, withdrawalRoute } from "@oxide/l1-contracts/multi_step/index.js"
import type { AnyStep } from "@oxide/l1-contracts/multi_step/index.js"
import {
  UINT256_EXTRA_CALLDATA_GAS,
  estimateL1OperationFeeValues,
} from "@oxide/oxide-client/l1_operation_quote.js"
import { WethAdapterAbi } from "@oxide/l1-contracts/artifacts.js"
import { isAddressEqual, type Address, type PublicClient } from "viem"
import { readTipPrices, tipQuote, withTipMargin, type EthUsdSource } from "../tip/tipQuote.js"
import { requireAdapter } from "./vaultConversion.js"
import type { VaultRouteDeployment } from "./vaultDeployment.js"
import {
  RELEASE_GAS_WITHOUT_ROUTE,
  shareTipPrice,
  simulateExecutorRoute,
} from "./vaultMoveQuote.js"
import {
  buildRouteWithdrawal,
  type VaultMove,
  type VaultMoveArgs,
  type VaultMoveRoute,
} from "./vaultRoute.js"

/** Throws unless the feature's WETH adapter wraps `token`: the chain's wrapped native token. */
export async function assertWrapsNative(
  client: Pick<PublicClient, "readContract">,
  feature: MultiStepFeature,
  token: Address,
): Promise<void> {
  const wrapped = await client.readContract({
    address: requireAdapter(feature, "weth"),
    abi: WethAdapterAbi,
    functionName: "WETH",
  })
  if (!isAddressEqual(wrapped, token)) throw new Error(`${token} is not the wrapped native token`)
}

/** The route that unwraps everything the executor keeps and pays it to `recipient`. */
export function unwrapRoute(
  deployment: VaultRouteDeployment,
  feature: MultiStepFeature,
  recipient: Address,
): VaultMoveRoute {
  if (deployment.kind !== "token") throw new Error("only a token position unwraps")
  const weth = deployment.vault.address
  const { weth: adapter } = adapters({
    chainId: deployment.chainId,
    configs: { weth: { address: requireAdapter(feature, "weth"), weth } },
  })
  const step = adapter.unwrap()
  const route = withdrawalRoute({ token: weth }).remainder((lane) => lane.step(step).to(recipient))
  const calls = [step].map((s: AnyStep) => ({ target: s.adapter, call: s.fn }))
  return { route, calls }
}

export type UnwrapWithdrawalArgs = Omit<
  VaultMoveArgs,
  "direction" | "minOut" | "conversionMinOut" | "recipientCommitment"
>

export const buildUnwrapWithdrawal = (
  deployment: VaultRouteDeployment,
  feature: MultiStepFeature,
  recipient: Address,
  args: UnwrapWithdrawalArgs,
): VaultMove => buildRouteWithdrawal(deployment, unwrapRoute(deployment, feature, recipient), args)

/** The relayer tip of an unwrap of `amount`, in WETH, priced at the position's feed. */
export async function quoteUnwrapTip(
  client: Pick<
    PublicClient,
    "getBlock" | "estimateMaxPriorityFeePerGas" | "simulateBlocks" | "readContract"
  >,
  deployment: VaultRouteDeployment,
  feature: MultiStepFeature,
  args: { amount: bigint; recipient: Address; eth: EthUsdSource },
): Promise<bigint> {
  const { route } = unwrapRoute(deployment, feature, args.recipient)
  const source = { portal: deployment.position.portal, token: deployment.vault.address }
  const [block, feeValues, prices, routeGas] = await Promise.all([
    client.getBlock({ blockTag: "latest" }),
    estimateL1OperationFeeValues(client),
    readTipPrices(client, { eth: args.eth, token: await shareTipPrice(client, deployment) }),
    simulateExecutorRoute(client, deployment, source, route, args.amount),
  ])
  const gasToCover = RELEASE_GAS_WITHOUT_ROUTE + routeGas + 2n * UINT256_EXTRA_CALLDATA_GAS
  return withTipMargin(tipQuote(prices, { gasToCover, block, feeValues }))
}
