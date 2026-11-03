import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { decodePlainWithdrawalPayload } from "@oxide/oxide-lib/plain_withdrawal_executor.js"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  planPayout,
  plainUserPayload,
  type WithdrawalOptions,
} from "../../../src/services/withdrawal/plainWithdrawal.js"
import { buildVaultMove } from "../../../src/oxide/positions/vaultRoute.js"
import { EXECUTOR, FEATURE, USDS_VAULT } from "../../oxide/positions/vaultFixtures.js"

const token = AztecAddress.fromBigIntUnsafe(10n)
const from = AztecAddress.fromBigIntUnsafe(20n)
const recipient = EthAddress.fromString(`0x${"66".repeat(20)}`)
const tuple = {
  l2Token: token.toString(),
  portal: `0x${"11".repeat(20)}`,
  token: `0x${"33".repeat(20)}`,
  plainWithdrawalExecutor: `0x${"44".repeat(20)}`,
  l2Broadcaster: AztecAddress.fromBigIntUnsafe(11n).toString(),
  swapEscrowFactoryV2: `0x${"55".repeat(20)}`,
} as OxideEnvTuple
const wallet = { pxe: {}, node: {} } as never
const service = { getOxideClient: () => null, getArtifactForInstance: async () => ({}) } as never
/** Answers the executor's `FEE()`. */
const l1 = { readContract: async () => 7n }
const options: WithdrawalOptions = { tuple, l1: l1 as never }
const burn = { from, recipient, amount: 1_000n * 10n ** 18n }

describe("plainUserPayload", () => {
  it("pays the recipient and offers the wallet's relayer tip", () => {
    const payload = decodePlainWithdrawalPayload(plainUserPayload(recipient))
    expect(payload.recipient.equals(recipient)).toBe(true)
    expect(payload.relayerTip).toBe(WITHDRAW_RELAYER_TIP)
  })
})

describe("planPayout", () => {
  it("refuses an unknown or incomplete source deployment before registering anything", async () => {
    await expect(planPayout(wallet, service, token, burn, { l1: l1 as never })).rejects.toThrow(
      "source deployment tuple",
    )
    const unavailable = {
      ...(service as object),
      getOxideClient: () => ({ initialize: async () => {}, getCurrentTuple: () => null }),
    } as never
    await expect(planPayout(wallet, unavailable, token, burn, { l1: l1 as never })).rejects.toThrow(
      "deployment is unavailable",
    )
    await expect(
      planPayout(wallet, service, AztecAddress.fromBigIntUnsafe(12n), burn, options),
    ).rejects.toThrow("differs from its source deployment")
    for (const missing of ["plainWithdrawalExecutor", "l2Broadcaster"] as const) {
      await expect(
        planPayout(wallet, service, token, burn, {
          ...options,
          tuple: { ...tuple, [missing]: undefined },
        }),
      ).rejects.toThrow("no plain withdrawal executor or broadcaster")
    }
  })
})

describe("planPayout of a vault move", () => {
  const { userPayload } = buildVaultMove(USDS_VAULT, {
    direction: "in",
    minOut: 1n,
    recipientCommitment: `0x${"01".repeat(32)}`,
    relayerTip: 1n,
    recovery: { salt: new Fr(1n), account: `0x${"42".repeat(20)}` },
  })
  const multiStep = { feature: FEATURE, userPayload }
  const toExecutor = { ...burn, recipient: EthAddress.fromString(EXECUTOR) }

  it("refuses, before registering anything, a move the manifest's executor does not run", async () => {
    await expect(
      planPayout(wallet, service, token, burn, { ...options, multiStep }),
    ).rejects.toThrow("not the manifest's")
    const foreign = { ...FEATURE, erc4626Adapter: `0x${"99".repeat(20)}` }
    await expect(
      planPayout(wallet, service, token, toExecutor, {
        ...options,
        multiStep: { feature: foreign, userPayload },
      }),
    ).rejects.toThrow("which the manifest does not name")
  })

  it("refuses a move that also names an escrow", async () => {
    const swap = {} as NonNullable<WithdrawalOptions["swap"]>
    await expect(
      planPayout(wallet, service, token, toExecutor, { ...options, multiStep, swap }),
    ).rejects.toThrow("runs no escrow")
  })
})
