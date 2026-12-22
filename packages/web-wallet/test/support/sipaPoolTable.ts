import type { Address } from "viem"
import { deploymentOfTuples, type OxideDeploymentTable } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { answered } from "./query"

export const POOL_TOKEN = `0x${"d4".repeat(20)}` as Address

export function oneRowTable(tuple: OxideEnvTuple): OxideDeploymentTable {
  const deployment = deploymentOfTuples([
    {
      ...tuple,
      version: "v6",
      gitSha: "",
      timestamp: "2026-10-14T00:00:00.000Z",
      deployedAt: "2026-10-14T00:00:00.000Z",
      token: POOL_TOKEN,
      underlying: POOL_TOKEN,
      feeToken: POOL_TOKEN,
      l2Token: `0x${"0c".repeat(32)}`,
      enclaveUrl: "https://enclave.example/rpc",
      pcr0: "",
      depositSubsidy: `0x${"5b".repeat(20)}`,
    },
  ])
  const terms = { sweepTip: 1n, beneficiaryFee: 0n }
  return {
    deployment,
    rows: [{ bridge: deployment.bridges[0]!, intents: { deposit: terms }, txAmountCap: 1n }],
  }
}

export function oneRowTableRead(tuple: OxideEnvTuple) {
  const entry = answered(oneRowTable(tuple))
  return () => entry
}
