import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  buildRecoveryData,
  buildSimulationFinalizationData,
} from "@oxide/oxide-client/submitted_withdrawal.js"
import {
  assembleRecoveryData,
  chunkRecoveryData,
} from "@oxide/oxide-lib/withdrawal_recovery_data.js"
import { getAddress } from "viem"
import type { Hex } from "viem"
import { uniswapV3Conversion } from "../../../src/oxide/holdings/conversions/uniswapV3.js"
import { readMoveBurn } from "../../../src/oxide/holdings/moveBurns.js"
import { buildMove } from "../../../src/oxide/holdings/moveRoute.js"
import type { MoveDirection } from "../../../src/oxide/holdings/moveRoute.js"
import type { BoundConversion } from "../../../src/oxide/holdings/conversion.js"
import type { HoldingDeployment } from "../../../src/oxide/holdings/holdingDeployment.js"
import { encodeWithdrawalMemo } from "../../../src/services/withdrawal/withdrawalMemo.js"
import {
  DAI_USDS,
  DAI_VAULT,
  ETH_HOLDING,
  EXECUTOR,
  FEATURE,
  HELD_PORTAL,
  MAIN_PORTAL,
  NONE,
  USDS_VAULT,
  WETH_TOKEN,
  routeOf,
  uniswapChain,
} from "./holdingFixtures.js"

const COMMITMENT = `0x00${"ab".repeat(31)}` as Hex
const NONCE = `0x${"3e".repeat(32)}` as Hex
const AMOUNT = 10n ** 24n
const SWAPS = await uniswapV3Conversion.bind(uniswapChain(), FEATURE, 1n, ETH_HOLDING)

/** A move's burn as a fresh device reads it back from the account's recovery events. */
function recovered(
  deployment: HoldingDeployment,
  conversion: BoundConversion,
  direction: MoveDirection,
) {
  const { operation, calls } = buildMove(routeOf(deployment, conversion), {
    direction,
    minOut: 1n,
    conversionMinOut: 1n,
    recipientCommitment: COMMITMENT,
    from: AztecAddress.fromBigIntUnsafe(1n),
    amount: AMOUNT,
    proverTip: 0n,
    relayerTip: 3n,
    recovery: { salt: new Fr(7n), account: `0x${"42".repeat(20)}` },
    nonce: NONCE,
  })
  const [data] = buildRecoveryData([operation], [buildSimulationFinalizationData(operation)])
  const [read] = assembleRecoveryData(chunkRecoveryData(data!))
  return { read: read!, calls, payloadBytes: operation.userPayload.length }
}

describe("readMoveBurn", () => {
  it.each([
    { deployment: DAI_VAULT, conversion: NONE, direction: "in" as const, to: HELD_PORTAL },
    { deployment: USDS_VAULT, conversion: DAI_USDS, direction: "out" as const, to: MAIN_PORTAL },
    { deployment: WETH_TOKEN, conversion: SWAPS, direction: "in" as const, to: HELD_PORTAL },
    { deployment: WETH_TOKEN, conversion: SWAPS, direction: "out" as const, to: MAIN_PORTAL },
  ])(
    "reads a $deployment.kind $direction move back from its recovery data",
    ({ deployment, conversion, direction, to }) => {
      const { read, calls, payloadBytes } = recovered(deployment, conversion, direction)
      expect(readMoveBurn(read)).toEqual({
        executor: getAddress(EXECUTOR),
        amount: AMOUNT,
        nonce: NONCE,
        calls,
        payloadBytes,
        destination: getAddress(to),
        recipientCommitment: COMMITMENT,
      })
    },
  )

  it("passes over a burn whose memo names no move", () => {
    const { read } = recovered(DAI_VAULT, NONE, "in")
    const swap = encodeWithdrawalMemo({})
    expect(readMoveBurn({ ...read, memo: swap })).toBeUndefined()
    const payload = Buffer.from("not a route")
    const finalizationData = { ...read.finalizationData, userPayload: payload }
    expect(readMoveBurn({ ...read, finalizationData })).toBeUndefined()
  })
})
