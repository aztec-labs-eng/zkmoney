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
import { getAddress, type Hex } from "viem"
import { readVaultMoveBurn } from "../../../src/oxide/positions/vaultMoveBurns.js"
import { buildVaultMove, type VaultMoveDirection } from "../../../src/oxide/positions/vaultRoute.js"
import type { BoundConversion } from "../../../src/oxide/positions/vaultConversion.js"
import type { VaultRouteDeployment } from "../../../src/oxide/positions/vaultDeployment.js"
import { encodeWithdrawalMemo } from "../../../src/services/withdrawal/withdrawalMemo.js"
import {
  DAI_USDS,
  EXECUTOR,
  MAIN_PORTAL,
  NONE,
  POSITION_PORTAL,
  PSM,
  USDC_VAULT,
  USDS_VAULT,
  VAULT,
  DAI_VAULT,
} from "./vaultFixtures.js"

const COMMITMENT = `0x00${"ab".repeat(31)}` as Hex
const NONCE = `0x${"3e".repeat(32)}` as Hex
const AMOUNT = 10n ** 24n

/** A move's burn as a fresh device reads it back from the account's recovery events. */
function recovered(
  deployment: VaultRouteDeployment,
  conversion: BoundConversion,
  direction: VaultMoveDirection,
) {
  const { operation, calls } = buildVaultMove(deployment, conversion, {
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

describe("readVaultMoveBurn", () => {
  it.each([
    { deployment: DAI_VAULT, conversion: NONE, direction: "in" as const, to: POSITION_PORTAL },
    { deployment: USDS_VAULT, conversion: DAI_USDS, direction: "out" as const, to: MAIN_PORTAL },
    { deployment: USDC_VAULT, conversion: PSM, direction: "in" as const, to: POSITION_PORTAL },
    { deployment: USDC_VAULT, conversion: PSM, direction: "out" as const, to: MAIN_PORTAL },
  ])(
    "reads a $direction move back from its recovery data",
    ({ deployment, conversion, direction, to }) => {
      const { read, calls, payloadBytes } = recovered(deployment, conversion, direction)
      expect(readVaultMoveBurn(read)).toEqual({
        executor: getAddress(EXECUTOR),
        amount: AMOUNT,
        nonce: NONCE,
        calls,
        payloadBytes,
        vault: getAddress(VAULT),
        destination: getAddress(to),
        recipientCommitment: COMMITMENT,
      })
    },
  )

  it("passes over a burn whose memo names no vault move", () => {
    const { read } = recovered(DAI_VAULT, NONE, "in")
    const swap = encodeWithdrawalMemo({})
    expect(readVaultMoveBurn({ ...read, memo: swap })).toBeUndefined()
    const payload = Buffer.from("not a route")
    const finalizationData = { ...read.finalizationData, userPayload: payload }
    expect(readVaultMoveBurn({ ...read, finalizationData })).toBeUndefined()
  })
})
