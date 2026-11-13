// An exit from a spot holding pays its relayer in the base's token. Oxide's relayer values a
// payout token it has no USD price for at one USD a whole token, so a tip in the asset itself is
// never worth the gas. A fixed lane swaps a slice of the source to the base's token and pays the
// deployment's `OperationExecutor`, which hands the relayer what the release gains it.
import { WalletError } from "@obsidion/core/errors"
import { adapters, withdrawalRoute } from "@oxide/l1-contracts/multi_step/index.js"
import type { LaneBuilder, NO_TOKEN, Step } from "@oxide/l1-contracts/multi_step/index.js"
import { erc20Abi, isAddressEqual } from "viem"
import type { Address, PublicClient } from "viem"
import { quoteStep } from "./conversion.js"
import type { MoveDirection } from "./conversion.js"
import type { HoldingRoute } from "./holdingDeployment.js"
import type { CompiledMove } from "./moveRoute.js"
import { readAssetUsd } from "./price.js"

/** What a quote fixes for an exit's tip lane; the sdk derives its steps, recipient and payout token. */
export interface TipLane {
  /** The slice of the source, in its token. */
  amount: bigint
  /** The least of the base's token the OperationExecutor gets. */
  minOut: bigint
}

/** The least a lane pays: at 0.01 DAI a USDC unit lost to a pool's rounding is 0.01%. */
export const TIP_LANE_MIN_OUT = 10n ** 16n

/** Every field of a lane is fixed-width, so this one sizes any lane's recovery data. */
export const SIZING_TIP_LANE: TipLane = { amount: 1n, minOut: 1n }

const BPS = 10_000n

/**
 * What a lane's second slice adds to a straight rescale of the first. A pool rounds its output down
 * to a stablecoin's last unit and rounds its fee up, so a straight rescale lands just short.
 */
const RESCALE_HEADROOM_BPS = 2n

/** Whether a route that burns `route`'s holding, moving `direction`, pays its relayer through a lane. */
export function needsTipLane(route: HoldingRoute, direction: MoveDirection): boolean {
  return direction === "out" && route.deployment.spot !== undefined
}

/** `move.noTipRoute`, for `why`. */
const noTipRoute = (why: string) => new WalletError("move.noTipRoute", why)

/** A lane's steps from `source`'s token to the base's, the OperationExecutor they pay, and the token. */
function laneSteps({ deployment, conversion }: HoldingRoute, minOut: bigint) {
  const { operationExecutor: to, base } = deployment
  if (!to) throw noTipRoute("the executor names no OperationExecutor")
  const steps = conversion.steps("out", minOut)
  const paid = steps.at(-1)?.out
  if (!paid || !isAddressEqual(paid, base.token)) {
    throw noTipRoute(`the lane pays ${paid ?? "nothing"}, not the base's ${base.token}`)
  }
  return { steps, to, payoutToken: base.token }
}

/**
 * The steps the remainder lane takes ahead of `steps` so it is paid at another adapter than the
 * lane, whose first step is `first`.
 *
 * Oxide's route builder runs every step on the whole balance of its adapter, so it refuses two lanes
 * paid at one adapter (`withdrawal_route.ts`, `assertDistinctPaidAt`): a WETH sell's lane and the
 * sell both start at the Uniswap adapter. An unwrap and a wrap at the WETH adapter put the sell
 * there first. The prefix goes once the builder lets a fixed lane share its first adapter with the
 * remainder (Oxide ask O-8; I-12b removes it). `docs/bridge/savings-moves.md` records why.
 */
function remainderPrefix({ deployment }: HoldingRoute, first: Step, remainderFirst: Step): Step[] {
  if (!isAddressEqual(first.adapter, remainderFirst.adapter)) return []
  const { wethAdapter, held, chainId } = deployment
  if (!wethAdapter || !isAddressEqual(wethAdapter.token, held.token)) {
    throw noTipRoute(`the lane and the route both start at ${first.adapter}`)
  }
  const { weth } = adapters({
    chainId,
    configs: { weth: { address: wethAdapter.address, weth: wethAdapter.token } },
  })
  return [weth.unwrap(), weth.wrap()]
}

const stepAll = (lane: LaneBuilder, steps: readonly Step[]) =>
  steps.reduce((built: LaneBuilder, step: Step) => built.step(step), lane)

/**
 * The route that runs `steps` into `end` on what is left of `token`, once a tip lane, when
 * `source` needs one, has paid the OperationExecutor. Throws `invariant` when the lane is missing
 * or not needed, `move.noTipRoute` when no lane can pay the base's token, and as oxide's builders
 * do.
 */
export function laneRoute(
  source: HoldingRoute,
  needed: boolean,
  token: Address,
  tipLane: TipLane | undefined,
  steps: readonly Step[],
  end: Step<Address, NO_TOKEN>,
): CompiledMove & { payoutToken?: Address } {
  if (needed !== (tipLane !== undefined)) {
    const why = needed ? "an exit from a spot holding needs its quote's tip lane" : "no tip lane"
    throw new WalletError("invariant", why)
  }
  const lanes = withdrawalRoute({ token })
  let remainder = [...steps]
  let tipped: { steps: Step[]; payoutToken: Address } | undefined
  if (tipLane) {
    const lane = laneSteps(source, tipLane.minOut)
    remainder = [...remainderPrefix(source, lane.steps[0]!, steps[0] ?? end), ...steps]
    lanes.fixed(tipLane.amount, (built) => stepAll(built, lane.steps).to(lane.to))
    tipped = lane
  }
  const route = lanes.remainder((built) => stepAll(built, remainder).end(end))
  const calls = [...(tipped?.steps ?? []), ...remainder, end].map((step) => ({
    target: step.adapter,
    call: step.fn,
  }))
  return { route, calls, ...(tipped && { payoutToken: tipped.payoutToken }) }
}

/** What `steps` pay now for `amount` of the first one's input, each output fed to the next. */
async function quoteSteps(
  client: Pick<PublicClient, "readContract" | "simulateBlocks">,
  steps: readonly Step[],
  amount: bigint,
): Promise<bigint> {
  let paid = amount
  for (const step of steps) paid = await quoteStep(client, step, paid)
  return paid
}

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b

/** `move.poolOffPrice`: the pool pays `quoted` for the lane, under its `bound`. */
const laneOffPrice = (quoted: bigint, bound: bigint) =>
  new WalletError("move.poolOffPrice", `the lane pays ${quoted}, under ${bound}`, {
    data: { quoted: quoted.toString(), bound: bound.toString() },
  })

/**
 * The lane that tips `relayerTip` of the base's token, raised to {@link TIP_LANE_MIN_OUT}: the
 * slice the pool, not the feed, swaps for that plus the spot's slippage. A small slice loses more
 * to rounding than the feed allows for, and the route's own swap already checks the pool's price.
 * Throws `move.poolOffPrice` when a second pool quote still falls short.
 */
export async function sizeTipLane(
  client: Pick<PublicClient, "readContract" | "simulateBlocks" | "getBlock">,
  route: HoldingRoute,
  relayerTip: bigint,
): Promise<TipLane> {
  const { spot, held } = route.deployment
  if (!spot) throw new WalletError("invariant", "only a spot holding's exit takes a tip lane")
  const minOut = relayerTip > TIP_LANE_MIN_OUT ? relayerTip : TIP_LANE_MIN_OUT
  const target = ceilDiv(minOut * (BPS + spot.maxSlippageBps), BPS)
  const decimals = await client.readContract({
    address: held.token,
    abi: erc20Abi,
    functionName: "decimals",
  })
  const { usdPerToken } = await readAssetUsd(client, spot.price, decimals)
  const steps = route.conversion.steps("out", 0n)
  const first = ceilDiv(target * 10n ** BigInt(decimals), usdPerToken)
  const firstPaid = await quoteSteps(client, steps, first)
  if (firstPaid >= target) return { amount: first, minOut }
  if (firstPaid === 0n) throw laneOffPrice(firstPaid, target)
  const second = ceilDiv(first * target * (BPS + RESCALE_HEADROOM_BPS), firstPaid * BPS) + 1n
  const secondPaid = await quoteSteps(client, steps, second)
  if (secondPaid < target) throw laneOffPrice(secondPaid, target)
  return { amount: second, minOut }
}
