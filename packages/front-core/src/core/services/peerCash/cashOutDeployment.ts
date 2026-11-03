import { featureBridge, isAllZeroHex, type OxideDeployment } from "@obsidion/core/oxide"
import type { Address } from "viem"

/** The Etherplan project of oxide's `MultiStepExecutor` and its adapters. */
export const MULTI_STEP_PROJECT = "multi-step"

/** The contracts and settings a cash-out route runs on, from the deployment's multi-step feature. */
export interface CashOutDeployment {
  /** The DAI bridge a cash-out burns from. */
  portal: Address
  dai: Address
  executor: Address
  makerPsm: { adapter: Address; psm: Address }
  usdc: Address
  cctpAdapter: Address
  lifi: {
    adapter: Address
    inputSettler: Address
    inputOracle: Address
    /** LI.FI's output settler and oracle on Base, where the gas lane fills. */
    baseOutputSettler: Address
    baseOutputOracle: Address
  }
}

const isAddress = (value: unknown): value is Address =>
  typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value) && !isAllZeroHex(value)

/**
 * The cash-out route of the deployment's multi-step feature, bound to its DAI bridge. Undefined when the deployment
 * lists no such feature, or one that misses a contract or setting: the cash-out then stays hidden.
 */
export function cashOutDeployment(deployment: OxideDeployment): CashOutDeployment | undefined {
  for (const feature of deployment.features ?? []) {
    if (feature.project !== MULTI_STEP_PROJECT) continue
    const bridge = featureBridge(deployment, feature, "dai")
    const { contracts: c, variables: v } = feature
    const fields = [
      c.multiStepExecutor,
      c.makerPsmAdapter,
      c.cctpAdapter,
      c.lifiIntentAdapter,
      v.litePsm,
      v.usdc,
      v.lifiInputSettler,
      v.lifiInputOracle,
      v.baseLifiOutputSettler,
      v.baseLifiOutputOracle,
    ]
    if (!bridge || !isAddress(bridge.portal) || !fields.every(isAddress)) continue
    return {
      portal: bridge.portal as Address,
      dai: bridge.underlying as Address,
      executor: c.multiStepExecutor as Address,
      makerPsm: { adapter: c.makerPsmAdapter as Address, psm: v.litePsm as Address },
      usdc: v.usdc as Address,
      cctpAdapter: c.cctpAdapter as Address,
      lifi: {
        adapter: c.lifiIntentAdapter as Address,
        inputSettler: v.lifiInputSettler as Address,
        inputOracle: v.lifiInputOracle as Address,
        baseOutputSettler: v.baseLifiOutputSettler as Address,
        baseOutputOracle: v.baseLifiOutputOracle as Address,
      },
    }
  }
  return undefined
}
