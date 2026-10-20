import {
  bridgeByToken,
  featureBridge,
  requireNonZeroL1Address,
  type OxideBridge,
  type OxideDeployment,
  type OxideFeature,
} from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { SkyEscrowFactoryAbi } from "@oxide/experiments/sky/sky_savings.js"
import type { Address, PublicClient } from "viem"
import type { SavingsDirection } from "./types"

/** The Etherplan project of oxide's Sky savings feature. */
export const SKY_PROJECT = "sky"

/** The roles a Sky feature binds its bridges in: the sUSDS bridge, and the DAI bridge an unstake deposits into. */
export const SKY_ROLES = { savings: "sUsds", main: "dai" } as const

/** Main is the DAI bridge; Savings the sUSDS one. */
export interface SavingsDeployments {
  main: OxideEnvTuple
  savings: OxideEnvTuple
  /** The Sky withdrawal executor: a move out's burn pays it, and it redeems the shares to DAI. */
  skyExecutor: Address
}

export interface SkyFactory {
  address: Address
  dai: Address
  sUsds: Address
}

/** Sky savings on one deployment. */
export interface SkySavings {
  deployments: SavingsDeployments
  factory: SkyFactory
}

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** The deployment's Sky feature, if it lists one. */
export function skyFeature(deployment: OxideDeployment): OxideFeature | undefined {
  return deployment.features?.find((feature) => feature.project === SKY_PROJECT)
}

function roleBridges(
  deployment: OxideDeployment,
  feature: OxideFeature,
): { main: OxideBridge; savings: OxideBridge } {
  const main = featureBridge(deployment, feature, SKY_ROLES.main)
  const savings = featureBridge(deployment, feature, SKY_ROLES.savings)
  if (!main || !savings) {
    const role = main ? SKY_ROLES.savings : SKY_ROLES.main
    throw new Error(
      `Sky feature ${feature.id} binds no ${role} bridge of deployment ${deployment.label}`,
    )
  }
  return { main, savings }
}

/**
 * Sky savings on `deployment`: the escrow factory and withdrawal executor its Sky feature lists, between the bridges
 * the feature binds by role. Undefined where the deployment names no Sky savings.
 *
 * A deployment without the feature falls back to a `skyEscrowFactory` published beside its fields: its bridges are
 * the rows of the tokens the factory moves, and the Sky executor is the sUSDS bridge's executor.
 */
export async function resolveSkySavings(
  client: Pick<PublicClient, "readContract">,
  deployment: OxideDeployment,
): Promise<SkySavings | undefined> {
  const feature = skyFeature(deployment)
  if (feature) {
    const { main, savings } = roleBridges(deployment, feature)
    const contract = (name: string) =>
      requireNonZeroL1Address(feature.contracts[name], `${feature.id}.${name}`) as Address
    return {
      deployments: {
        main: main.tuple,
        savings: savings.tuple,
        skyExecutor: contract("skyWithdrawalExecutor"),
      },
      factory: {
        address: contract("skyEscrowFactory"),
        dai: main.underlying as Address,
        sUsds: savings.underlying as Address,
      },
    }
  }
  const address = deployment.bridges.find((bridge) => bridge.tuple.skyEscrowFactory)?.tuple
    .skyEscrowFactory as Address | undefined
  if (!address) return undefined
  const read = (functionName: "DAI" | "SUSDS") =>
    client.readContract({ address, abi: SkyEscrowFactoryAbi, functionName }) as Promise<Address>
  const [dai, sUsds] = await Promise.all([read("DAI"), read("SUSDS")])
  const main = bridgeByToken(deployment, dai)
  const savings = bridgeByToken(deployment, sUsds)
  if (!main || !savings) {
    throw new Error(
      `The Sky escrow factory ${address} moves ${dai} and ${sUsds}, not tokens of deployment ${deployment.label}`,
    )
  }
  return {
    deployments: {
      main: main.tuple,
      savings: savings.tuple,
      skyExecutor: tupleField(savings.tuple, "plainWithdrawalExecutor"),
    },
    factory: { address, dai, sUsds },
  }
}

/**
 * The bridges the Sky feature listing `factory` binds, in any of `deployments`: where an older move's escrow deposits.
 * Undefined where no deployment lists that factory.
 */
export function skyBridgesOfFactory(
  deployments: readonly OxideDeployment[],
  factory: string,
): { main: OxideEnvTuple; savings: OxideEnvTuple } | undefined {
  for (const deployment of deployments) {
    for (const feature of deployment.features ?? []) {
      const listed = feature.contracts.skyEscrowFactory
      if (feature.project !== SKY_PROJECT || !listed || !sameAddress(listed, factory)) continue
      const { main, savings } = roleBridges(deployment, feature)
      return { main: main.tuple, savings: savings.tuple }
    }
  }
  return undefined
}

export const tupleField = (tuple: OxideEnvTuple, field: keyof OxideEnvTuple): Address => {
  const value = tuple[field]
  if (typeof value !== "string" || !value) throw new Error(`oxide manifest lacks ${field}`)
  return value as Address
}

/** The executor a move's burn pays: Main's plain executor for a move in, the Sky executor for a move out. */
export const savingsSourceExecutor = (
  deployments: SavingsDeployments,
  direction: SavingsDirection,
): Address =>
  direction === "in"
    ? tupleField(deployments.main, "plainWithdrawalExecutor")
    : deployments.skyExecutor
