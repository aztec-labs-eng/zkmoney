import { describe, expect, it } from "vitest"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { RELAY_SPONSORED_FUNCTIONS } from "@obsidion/l1-contracts/relay_sponsored_functions.js"
import { relayTargets, sponsoredLimits } from "../src/relay/relaySponsorTargets.js"

const A = (byte: string) => `0x${byte.repeat(20)}`

const features = [
  {
    id: "fea-relay",
    project: "relay",
    bridges: {},
    contracts: { relayWithdrawalAdapter: A("A1") },
    variables: {},
  },
  {
    id: "fea-migdai",
    project: "migration",
    bridges: { destination: "brg-dai" },
    contracts: { migrationExecutorSubsidy: A("b2") },
    variables: { sourcePortal: A("B3") },
  },
]

/** A bridge of a deployment with a factory per SIPA type, after one with the intent factory. */
const dai = {
  portal: A("01"),
  entryPoint: A("E1"),
  depositSIPAFactory: A("d1"),
  depositSubsidy: A("D2"),
  priorSipaGenerations: [{ sipaFactory: A("f1"), depositSubsidy: A("D3") }],
  features,
} as unknown as OxideEnvTuple
/** A row without a subsidy. */
const usdc = { portal: A("02"), entryPoint: A("e1"), features } as unknown as OxideEnvTuple

const sources = { bridges: [dai, usdc], fpcFunderFeePool: A("F5") }

describe("relayTargets", () => {
  it("reads each target kind from the deployment, once and in lower case", () => {
    expect(relayTargets(sources)).toEqual({
      exitAdapter: [A("a1")],
      depositSubsidy: [A("d2")],
      intentDepositSubsidy: [A("d3")],
      migrationSourcePortal: [A("b3")],
      fpcFunderFeePool: [A("f5")],
      entryPoint: [A("e1")],
    })
  })

  it("takes the given exit adapter over the manifest's", () => {
    expect(relayTargets({ ...sources, exitAdapter: A("C4") }).exitAdapter).toEqual([A("c4")])
  })

  it("has no target for what the manifest does not list", () => {
    const bare = {
      portal: A("01"),
      depositSubsidy: `0x${"0".repeat(40)}`,
    } as unknown as OxideEnvTuple
    expect(Object.values(relayTargets({ bridges: [bare] })).flat()).toEqual([])
  })
})

describe("sponsoredLimits", () => {
  it("sets every limit of the table on each address of its target kind", () => {
    const { limits, missing, skippedOpen } = sponsoredLimits(sources, ["entryPoint"])
    expect(missing).toEqual([])
    expect(skippedOpen).toEqual([])
    expect(
      limits.map(({ target, signature, gasLimit }) => ({ target, signature, gasLimit })),
    ).toEqual(
      RELAY_SPONSORED_FUNCTIONS.map(({ target, signature, gasLimit }) => ({
        target,
        signature,
        gasLimit,
      })),
    )
    const withdraw4 = limits.find((limit) => limit.signature.startsWith("withdraw4("))!
    expect(withdraw4).toMatchObject({ address: A("a1"), selector: 0x4d20e669, gasLimit: 650_000n })
  })

  it("leaves an open target out unless it is named", () => {
    const { limits, skippedOpen } = sponsoredLimits(sources, [])
    expect(skippedOpen).toEqual(["entryPoint"])
    expect(limits.filter((limit) => limit.target === "entryPoint")).toEqual([])
  })

  it("reports the kinds that have no address", () => {
    const { limits, missing } = sponsoredLimits({ bridges: [usdc] }, [])
    expect(missing).toEqual(["depositSubsidy", "intentDepositSubsidy", "fpcFunderFeePool"])
    expect(new Set(limits.map((limit) => limit.target))).toEqual(
      new Set(["exitAdapter", "migrationSourcePortal"]),
    )
  })

  it("sets a limit on the subsidy of every bridge", () => {
    const sky = { portal: A("03"), depositSIPAFactory: A("d1"), depositSubsidy: A("D7") }
    const { limits } = sponsoredLimits({ bridges: [dai, sky as unknown as OxideEnvTuple] }, [])
    const swept = limits.filter((limit) => limit.signature.startsWith("sweepForSubsidy("))
    expect(swept.map((limit) => [limit.target, limit.address])).toEqual([
      ["depositSubsidy", A("d2")],
      ["depositSubsidy", A("d7")],
      ["intentDepositSubsidy", A("d3")],
    ])
  })
})
