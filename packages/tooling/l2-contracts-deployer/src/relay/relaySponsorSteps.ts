/**
 * The RelaySponsor part of the step graph: the sponsor, its tip caps and one gas limit per sponsored L1 function.
 *
 * The sponsor's address is fixed by its class, the deployer, the slot salt and its config: the ledger, the admin, the
 * allowance and the refill period. The tip caps are not in the address. The sponsor starts with caps of zero, and
 * the admin raises them like a gas limit, so a later run can raise either without a new sponsor.
 *
 * The admin can only raise a limit or a cap, and a raise takes effect an hour after its tx. The sponsor has no getter
 * for a pending raise, so a step is done when the same raise would revert as "can only increase".
 */
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import type { Ctx, GeneratedContractClass, StepSpec, Steps } from "@aztec-labs/aztec/deploy"
import { RelaySponsorContract } from "@obsidion/contracts"
import { relaySponsoredSelectorHex } from "@obsidion/l1-contracts/relay_sponsored_functions.js"
import type { RelaySponsorInputs } from "./relaySponsorInputs.js"
import type { SponsoredLimit } from "./relaySponsorTargets.js"

export const RELAY_SPONSOR_STEP = "relaySponsor"
const TIP_CAPS_STEP = `${RELAY_SPONSOR_STEP}:tipCaps`

const GAS_LIMIT_REVERT = "gas limit can only increase"
const TIP_CAPS_REVERT = "tip caps can only increase"
const U128_MAX = 2n ** 128n - 1n

/** The step that sets one gas limit. */
export function gasLimitStepId(limit: Pick<SponsoredLimit, "address" | "signature">): string {
  return `${RELAY_SPONSOR_STEP}:gas:${limit.address}:${relaySponsoredSelectorHex(limit)}`
}

/** Whether a simulated call reverts with `message`. Any other failure is thrown. */
export async function revertsWith(
  call: Pick<ContractFunctionInteraction, "simulate">,
  from: AztecAddress,
  message: string,
): Promise<boolean> {
  try {
    await call.simulate({ from })
    return false
  } catch (error) {
    if (String(error instanceof Error ? error.message : error).includes(message)) return true
    throw error
  }
}

/** What the steps call on the sponsor. */
type Sponsor = Pick<RelaySponsorContract, "methods">

/** Whether the sponsor's gas limit for `limit`, in effect or pending, is at least `limit.gasLimit`. */
export function gasLimitSet(sponsor: Sponsor, from: AztecAddress, limit: SponsoredLimit) {
  return revertsWith(
    sponsor.methods.increase_max_gas_limit(
      EthAddress.fromString(limit.address),
      limit.selector,
      limit.gasLimit,
    ),
    from,
    GAS_LIMIT_REVERT,
  )
}

/**
 * Whether both of the sponsor's tip caps, in effect or pending, are at least the inputs'. A cap is at least `n` when
 * a raise to `n - 1` reverts. The other cap of that raise is the largest, which never reverts.
 */
export async function tipCapsSet(
  sponsor: Sponsor,
  from: AztecAddress,
  caps: Pick<RelaySponsorInputs, "maxRelayTip" | "maxLatencyTip">,
): Promise<boolean> {
  const atLeast = (relay: bigint, latency: bigint) =>
    revertsWith(
      sponsor.methods.increase_tip_caps({ max_relay_tip: relay, max_latency_tip: latency }),
      from,
      TIP_CAPS_REVERT,
    )
  const relay = caps.maxRelayTip === 0n || (await atLeast(caps.maxRelayTip - 1n, U128_MAX))
  const latency = caps.maxLatencyTip === 0n || (await atLeast(U128_MAX, caps.maxLatencyTip - 1n))
  return relay && latency
}

function generated(artifact: ContractArtifact): GeneratedContractClass<RelaySponsorContract> {
  return { artifact, at: (address, wallet) => RelaySponsorContract.at(address, artifact, wallet) }
}

/**
 * The sponsor's steps. With an admin other than the deployer's, the graph only deploys the sponsor: that admin sets
 * the caps and the limits.
 */
export function relaySponsorSteps(args: {
  artifact: ContractArtifact
  inputs: RelaySponsorInputs
  limits: readonly SponsoredLimit[]
}): Steps {
  const { artifact, inputs, limits } = args
  const sponsorAt = (ctx: Ctx) =>
    RelaySponsorContract.at(ctx.contract(RELAY_SPONSOR_STEP), artifact, ctx.wallet)
  const steps: Steps = {
    [RELAY_SPONSOR_STEP]: {
      kind: "contract",
      mode: "publish",
      contract: generated(artifact),
      deployer: (r) => r.account("admin"),
      initializerArgs: (r) => [
        {
          ledger: AztecAddress.fromStringUnsafe(inputs.ledger),
          admin: inputs.admin ? AztecAddress.fromStringUnsafe(inputs.admin) : r.account("admin"),
          allowance: inputs.allowance,
          refill_period: inputs.refillPeriod,
        },
        { max_relay_tip: 0n, max_latency_tip: 0n },
      ],
    },
  }
  if (inputs.admin) return steps
  if (inputs.maxRelayTip > 0n || inputs.maxLatencyTip > 0n) {
    steps[TIP_CAPS_STEP] = {
      kind: "action",
      from: (r) => r.account("admin"),
      call: (ctx) =>
        sponsorAt(ctx).methods.increase_tip_caps({
          max_relay_tip: inputs.maxRelayTip,
          max_latency_tip: inputs.maxLatencyTip,
        }),
      done: (ctx) => tipCapsSet(sponsorAt(ctx), ctx.account("admin"), inputs),
      dependsOn: [RELAY_SPONSOR_STEP],
    } satisfies StepSpec
  }
  for (const limit of limits) {
    steps[gasLimitStepId(limit)] = {
      kind: "action",
      from: (r) => r.account("admin"),
      call: (ctx) =>
        sponsorAt(ctx).methods.increase_max_gas_limit(
          EthAddress.fromString(limit.address),
          limit.selector,
          limit.gasLimit,
        ),
      done: (ctx) => gasLimitSet(sponsorAt(ctx), ctx.account("admin"), limit),
      dependsOn: [RELAY_SPONSOR_STEP],
    } satisfies StepSpec
  }
  return steps
}
