import { describe, expect, it } from "vitest"
import {
  deploymentOfTuples,
  type OxideDeploymentTable,
  type OxideRowTerms,
  type SipaIntentName,
} from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { sipaSweepTokens } from "../../../src/engine/deposits/sipaSweepTokens"

const TEST = `0x${"7e".repeat(20)}`
const SECOND = `0x${"8e".repeat(20)}`
const terms: OxideRowTerms = { sweepTip: 1n, beneficiaryFee: 0n }

const tuple = (token: string, byte: string, feeToken: string): OxideEnvTuple => ({
  version: "v6.0.0",
  gitSha: "",
  timestamp: "2026-10-14T00:00:00.000Z",
  deployedAt: "2026-10-14T00:00:00.000Z",
  portal: `0x${byte.repeat(20)}`,
  token,
  underlying: token,
  l2Token: `0x${byte.repeat(32)}`,
  enclaveUrl: "https://enclave.example/rpc",
  pcr0: "",
  rollupVersion: "1",
  forwardingTable: `0x${"fb".repeat(20)}`,
  feeToken,
})

/** One row per `[token, intents]`, the first token the fee token. */
function table(rows: [string, SipaIntentName[]][]): OxideDeploymentTable {
  const feeToken = rows[0]![0]
  const tuples = rows.map(([token], i) => tuple(token, (10 + i).toString(), feeToken))
  const deployment = deploymentOfTuples(tuples as [OxideEnvTuple, ...OxideEnvTuple[]])
  return {
    deployment,
    rows: deployment.bridges.map((bridge, i) => ({
      bridge,
      intents: Object.fromEntries(rows[i]![1].map((intent) => [intent, terms])),
      txAmountCap: 100n,
    })),
  }
}

const lower = (value: string) => value.toLowerCase()

describe("sipaSweepTokens", () => {
  const twoRows = table([
    [TEST, ["deposit", "registration"]],
    [SECOND, ["deposit"]],
  ])

  it("sweeps every deposit row's token, and a registration in the fee token alone", () => {
    expect(sipaSweepTokens(twoRows, 31337, "deposit").map(lower)).toEqual([TEST, SECOND])
    expect(sipaSweepTokens(twoRows, 31337, "registration").map(lower)).toEqual([TEST])
  })

  it("refuses a table that routes nothing", () => {
    expect(() => sipaSweepTokens(table([[TEST, ["registration"]]]), 31337, "deposit")).toThrow(
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1682
      "routes no deposit sweep",
    )
  })
})
