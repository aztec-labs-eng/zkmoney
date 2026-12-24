import {
  deploymentOfTuples,
  type OxideDeploymentTable,
  type SipaIntentName,
} from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"

/** A forwarding table with one row, of `tuple`'s token, which prices each of `intents`. */
export function feeRowTable(
  tuple: OxideEnvTuple,
  intents: readonly SipaIntentName[],
): OxideDeploymentTable {
  const deployment = deploymentOfTuples([tuple])
  const terms = { sweepTip: 0n, beneficiaryFee: 1n }
  return {
    deployment,
    rows: [
      {
        bridge: deployment.bridges[0]!,
        intents: Object.fromEntries(intents.map((intent) => [intent, terms])),
        txAmountCap: 1n,
      },
    ],
  }
}
