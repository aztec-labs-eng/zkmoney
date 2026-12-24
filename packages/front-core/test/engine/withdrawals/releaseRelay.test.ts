// @vitest-environment node
/**
 * A proven burn's release as a later batch requests it: the same L1 call and proof the burn's own
 * request named, waiting on the burn's tx, at the gas limit the release was measured at. And where
 * a burn is released: the release contracts of the bridge whose portal it left.
 */
import { RELAY_GAS_LIMITS } from "@obsidion/l1-contracts/relay_gas_limits.js"
import { withdrawalReleaseCall, withdrawalReleaseMessage } from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import {
  releaseDeploymentOf,
  releaseRelay,
  type RequestableWithdrawal,
} from "../../../src/engine/withdrawals/releaseRequests"
import {
  FINALIZATION_DATA,
  JAR,
  OTHER_PORTAL,
  PORTAL,
  WITHDRAWER,
  deploymentOf,
  domainOf,
  provenBurn,
  txHash,
} from "./releaseFixtures"

const owed = (over: Parameters<typeof provenBurn>[1] = {}, attempt = 1) => ({
  record: provenBurn(1, over) as RequestableWithdrawal,
  attempt,
  deployment: deploymentOf(),
  finalizationData: FINALIZATION_DATA,
})

describe("releaseRelay", () => {
  it("calls the release contract with the burn's finalization data, once the burn's tx is proven", () => {
    const relay = releaseRelay(owed())
    expect(relay.call).toEqual(withdrawalReleaseCall(deploymentOf(), FINALIZATION_DATA))
    expect(relay.call.to).toBe(WITHDRAWER)
    expect(relay.precondition?.message).toBe(
      withdrawalReleaseMessage(domainOf(PORTAL), FINALIZATION_DATA),
    )
    expect(relay.precondition?.tx?.toString()).toBe(txHash(1))
    expect(relay.attempt).toBe(1)
  })

  it.each([
    [
      "the limit its release was measured at",
      "ETH_FROM_DAI",
      RELAY_GAS_LIMITS.WITHDRAWAL_ETH_FROM_DAI,
    ],
    ["the cap where its record names no measurement", undefined, RELAY_GAS_LIMITS.WITHDRAWAL_CAP],
  ] as const)("takes %s", (_, measuredRelease, gasLimit) => {
    expect(releaseRelay(owed({ measuredRelease })).gasLimit).toBe(gasLimit)
  })
})

describe("releaseDeploymentOf", () => {
  const bridge = (portal: string, tuple: object) => ({ portal, tuple })
  const chain = (bridges: ReturnType<typeof bridge>[]) =>
    ({
      oxideDeployment: { read: async () => ({ deployment: { bridges } }) },
      portalDomain: (portal: string) => ({ read: async () => domainOf(portal as never) }),
    } as never)
  const contracts = { oxideWithdrawer: WITHDRAWER.toLowerCase(), feeJar: JAR.toLowerCase() }

  it("names the release contracts of the bridge whose portal the burn left, and that portal's domain", async () => {
    const listed = chain([bridge(PORTAL, {}), bridge(OTHER_PORTAL.toLowerCase(), contracts)])
    expect(await releaseDeploymentOf(listed, OTHER_PORTAL)).toEqual(deploymentOf(OTHER_PORTAL))
  })

  it.each([
    ["the deployment does not list the portal", [bridge(PORTAL, contracts)]],
    ["its bridge names no release contract", [bridge(OTHER_PORTAL, { feeJar: JAR })]],
    ["its bridge names no fee jar", [bridge(OTHER_PORTAL, { oxideWithdrawer: WITHDRAWER })]],
  ])("names nothing where %s", async (_, bridges) => {
    expect(await releaseDeploymentOf(chain(bridges), OTHER_PORTAL)).toBeUndefined()
  })
})
