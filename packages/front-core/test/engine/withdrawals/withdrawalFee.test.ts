// @vitest-environment node
/** What a direct burn pays on a deployment: its executor, the fee and who takes it. */
import { describe, expect, it } from "vitest"
import { WITHDRAWAL_FEES } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { getAddress, type Address } from "viem"
import { directPayout } from "../../../src/engine/withdrawals/withdrawalFee"

const EXECUTOR = getAddress(`0x${"e7".repeat(20)}`)
const PORTAL = getAddress(`0x${"0b".repeat(20)}`)
const JAR = getAddress(`0x${"6a".repeat(20)}`)
const TUPLE = {
  portal: PORTAL,
  bridgeKey: "dai",
  token: getAddress(`0x${"0c".repeat(20)}`),
  feeJar: JAR,
} as OxideEnvTuple

const onDeployment = (executor?: Address) => ({
  multiStepExecutor: async () =>
    executor && { id: "fea-multistep", address: executor, adapters: {} },
})

describe("directPayout", () => {
  it("pays through the deployment's MultiStepExecutor, at the fee its fee jar takes", async () => {
    const paid = await directPayout(onDeployment(EXECUTOR), TUPLE)
    expect(paid).toMatchObject({ address: EXECUTOR, fee: WITHDRAWAL_FEES.dai, beneficiary: JAR })
    expect(paid.rail.deployment).toMatchObject({ portal: PORTAL, feeJar: JAR })
  })

  it("refuses a deployment with no MultiStepExecutor", async () => {
    await expect(directPayout(onDeployment(), TUPLE)).rejects.toMatchObject({
      code: "config.invalid",
    })
  })
})
