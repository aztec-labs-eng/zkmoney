import { describe, expect, it } from "vitest"
import { DEPLOYABLE_PROFILE_CONTRACTS } from "@obsidion/core/constants"
import { buildReleasePlan, parseFacts } from "../src/releaseCli.ts"

describe("parseFacts", () => {
  it("parses repeated key=value pairs", () => {
    expect(
      parseFacts([
        "services/account-service/url=https://account.staging.zk.money",
        "services/zkmoney-api/url=https://zkmoney.staging.zk.money",
      ]),
    ).toEqual({
      "services/account-service/url": "https://account.staging.zk.money",
      "services/zkmoney-api/url": "https://zkmoney.staging.zk.money",
    })
  })

  it("splits on the first separator only", () => {
    expect(parseFacts(["k=a=b"])).toEqual({ k: "a=b" })
  })

  it("refuses a pair it cannot store", () => {
    expect(() => parseFacts(["novalue"])).toThrow(/<key>=<value>/)
    expect(() => parseFacts(["=orphan"])).toThrow(/<key>=<value>/)
    expect(() => parseFacts(["k="])).toThrow(/non-empty/)
  })
})

describe("buildReleasePlan", () => {
  it("plans every deployable contract when none are named", () => {
    const plan = buildReleasePlan("contracts")
    expect(plan.contracts).toEqual([...DEPLOYABLE_PROFILE_CONTRACTS])
    // Standing facts are not deployable, so they are not in the catalog's deployable set.
    expect(plan.contracts).not.toContain("accountFactory")
    expect(plan.infra).toBe(false)
    expect(plan.backendServices).toEqual([])
  })

  it("refuses a contract no profile carries", () => {
    // A typo would otherwise widen the plan to something no deploy can record, and the release
    // would never complete.
    expect(() => buildReleasePlan("contracts", undefined, "sponsorFPCC")).toThrow(
      /not profile contracts: sponsorFPCC/,
    )
    expect(() => buildReleasePlan("contracts", undefined, "assertedToken")).toThrow(
      /not profile contracts: assertedToken/,
    )
  })

  it("refuses to plan a standing environment fact", () => {
    expect(() => buildReleasePlan("contracts", undefined, "accountFactory")).toThrow(
      /standing environment fact/,
    )
  })

  it("requires services when the backend is planned", () => {
    expect(() => buildReleasePlan("backend")).toThrow(/--services is required/)
    expect(buildReleasePlan("backend", "account-service").backendServices).toEqual(["account-service"])
  })

  it("refuses an unknown component and an empty selection", () => {
    expect(() => buildReleasePlan("database")).toThrow(/unknown release component database/)
    expect(() => buildReleasePlan("")).toThrow(/must name infra, backend/)
  })

  it("plans one component without implying the others", () => {
    const plan = buildReleasePlan("infra")
    expect(plan).toEqual({ infra: true, backendServices: [], contracts: [] })
  })
})
