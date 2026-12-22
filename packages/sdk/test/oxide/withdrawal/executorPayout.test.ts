import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { decodeMultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import { getAddress, zeroAddress, type Hex } from "viem"
import { WITHDRAWAL_RECOVERY_CHUNKS } from "../../../src/feePaymentMethod/claimFpc/gas/claimFpcGasModel.js"
import {
  buildExecutorPayout,
  decodeExecutorPayout,
  executorPayoutUserPayload,
  type ExecutorPayoutRail,
} from "../../../src/oxide/withdrawal/executorPayout.js"
import { withdrawalRecoveryChunks } from "../../../src/oxide/withdrawal/plainWithdrawal.js"
import { EXECUTOR, MAIN_PORTAL, MULTI_STEP } from "../holdings/holdingFixtures.js"

const address = (byte: string) => getAddress(`0x${byte.repeat(20)}`)
const DAI = address("c0")
const JAR = address("6a")
const RECIPIENT = address("b0")
const UNUSED_ADAPTER = address("ad")
const FEE = 10n ** 17n
const PROVER_TIP = 3n

const RAIL: ExecutorPayoutRail = {
  fee: FEE,
  deployment: {
    executor: { ...MULTI_STEP, adapters: { ...MULTI_STEP.adapters, weth: UNUSED_ADAPTER } },
    portal: MAIN_PORTAL,
    token: DAI,
    feeJar: JAR,
  },
}
const payout = (over: { recipient?: string; amount?: bigint } = {}) =>
  buildExecutorPayout(RAIL, {
    from: AztecAddress.fromNumberUnsafe(2),
    recipient: EthAddress.fromString(over.recipient ?? RECIPIENT),
    amount: over.amount ?? 100n * 10n ** 18n,
    proverTip: PROVER_TIP,
  })

describe("buildExecutorPayout", () => {
  it("burns to the executor a payload that pays the tip, the fee jar and the recipient the rest", () => {
    const operation = payout()
    const payload = decodeMultiStepPayload(operation.userPayload)

    expect(operation.executor.toString()).toBe(EXECUTOR.toLowerCase())
    expect(payload.relayerTip).toBe(WITHDRAW_RELAYER_TIP)
    expect(payload.transfers).toEqual([{ amount: FEE, recipient: JAR }])
    expect(payload.steps).toEqual([])
    expect(decodeExecutorPayout(payload, JAR)).toEqual({ recipient: RECIPIENT, fee: FEE })
  })

  it("emits no more recovery chunks than every sponsored exit is budgeted", () => {
    expect(withdrawalRecoveryChunks(payout())).toBeLessThanOrEqual(WITHDRAWAL_RECOVERY_CHUNKS)
  })

  it("commits an email proof to the payload the burn carries, whatever its amount", () => {
    expect(executorPayoutUserPayload(RAIL, EthAddress.fromString(RECIPIENT))).toEqual(
      payout({ amount: 7n * 10n ** 18n }).userPayload,
    )
  })

  it.each([
    { name: "the executor", recipient: EXECUTOR },
    { name: "an adapter the route does not use", recipient: UNUSED_ADAPTER },
  ])("refuses $name as the recipient", ({ recipient }) => {
    expect(() => payout({ recipient })).toThrow(
      expect.objectContaining({ code: "withdraw.addressBlocked" }),
    )
  })

  it("refuses an amount the tips and the fee leave nothing of", () => {
    const charges = FEE + WITHDRAW_RELAYER_TIP + PROVER_TIP
    expect(() => payout({ amount: charges })).toThrow()
    expect(() => payout({ amount: charges + 1n })).not.toThrow()
  })
})

describe("decodeExecutorPayout", () => {
  const payload = decodeMultiStepPayload(payout().userPayload)
  const step = { target: address("99"), data: "0x" as Hex, value: 0n } as never

  it.each([
    { name: "a fee paid to another address", payload, jar: address("99") },
    { name: "a fee where the deployment has no fee jar", payload, jar: undefined },
    {
      name: "a second transfer",
      payload: { ...payload, transfers: [...payload.transfers, { amount: 1n, recipient: JAR }] },
      jar: JAR,
    },
    { name: "a step", payload: { ...payload, steps: [step] }, jar: JAR },
    {
      name: "no recipient for the rest",
      payload: { ...payload, remainderRecipient: zeroAddress },
      jar: JAR,
    },
  ])("reads $name as no payout", ({ payload, jar }) => {
    expect(decodeExecutorPayout(payload, jar)).toBeUndefined()
  })
})
