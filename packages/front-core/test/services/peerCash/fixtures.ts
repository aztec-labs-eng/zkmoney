import type { OxideDeployment } from "@obsidion/core/oxide"
import type { Address } from "viem"
import type { CashOutDeployment } from "../../../src/core/services/peerCash/cashOutDeployment"
import type { CashOutRecord } from "../../../src/core/services/peerCash/cashOutRecord"

export const addr = (byte: string) => `0x${byte.repeat(20)}` as Address

export const CONTRACTS = {
  multiStepExecutor: addr("a1"),
  makerPsmAdapter: addr("a2"),
  cctpAdapter: addr("a3"),
  lifiIntentAdapter: addr("a4"),
}
export const VARIABLES = {
  litePsm: addr("b1"),
  usdc: addr("b2"),
  lifiInputSettler: addr("b3"),
  lifiInputOracle: addr("b4"),
  baseLifiOutputSettler: addr("b5"),
  baseLifiOutputOracle: addr("b6"),
}

export function multiStepDeployment(
  feature: Partial<{ contracts: object; variables: object; bridges: object }> = {},
): OxideDeployment {
  return {
    label: "dep",
    rollupVersion: "1",
    bridges: [
      {
        id: "brg-dai",
        key: "dai",
        underlying: addr("da"),
        token: addr("da"),
        portal: addr("0f"),
        l2Token: `0x${"11".repeat(32)}`,
        tuple: {} as never,
      },
    ],
    features: [
      {
        id: "fea-multi-step",
        project: "multi-step",
        bridges: { dai: "brg-dai", ...feature.bridges },
        contracts: { ...CONTRACTS, ...feature.contracts },
        variables: { ...VARIABLES, ...feature.variables },
      },
    ],
  }
}

export const DEPLOYMENT: CashOutDeployment = {
  portal: addr("0f"),
  dai: addr("da"),
  executor: CONTRACTS.multiStepExecutor,
  makerPsm: { adapter: CONTRACTS.makerPsmAdapter, psm: VARIABLES.litePsm },
  usdc: VARIABLES.usdc,
  cctpAdapter: CONTRACTS.cctpAdapter,
  lifi: {
    adapter: CONTRACTS.lifiIntentAdapter,
    inputSettler: VARIABLES.lifiInputSettler,
    inputOracle: VARIABLES.lifiInputOracle,
    baseOutputSettler: VARIABLES.baseLifiOutputSettler,
    baseOutputOracle: VARIABLES.baseLifiOutputOracle,
  },
}

export function cashOut(patch: Partial<CashOutRecord> = {}): CashOutRecord {
  return {
    id: addr("c1").toLowerCase(),
    index: 0,
    address: addr("c1"),
    payouts: [{ platform: "revolut", currencies: ["USD"], payee: "alice" }],
    amount: 101n * 10n ** 18n,
    minUsdc: 99_000_000n,
    withdrawal: "w1",
    phase: "withdrawing",
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  }
}
