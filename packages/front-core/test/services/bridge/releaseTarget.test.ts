// @vitest-environment node
/**
 * Which message of a burn the user can release themselves, and what a burn of several waits on
 * while its messages are released one at a time.
 */
import { describe, expect, it } from "vitest"
import { formatUnits, type Hex } from "viem"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import {
  canBuildRelease,
  canRecoverStablecoinPayout,
  releaseTarget,
  WITHDRAWAL_DELAYED_THRESHOLD_MS,
} from "../../../src/core/services/bridge/withdrawalPhases"
import type {
  ManualRelease,
  WithdrawalMessage,
} from "../../../src/engine/withdrawals/withdrawalMessage"
import { withdrawalRecord } from "../../../src/engine/withdrawals/withdrawalRecord"
import { withdrawalWait } from "../../../src/engine/withdrawals/withdrawalWait"

const hash = (byte: string) => `0x${byte.repeat(32)}` as Hex
const [BURN, ID_1, ID_2, ID_3, SENT] = ["b1", "1d", "2d", "3d", "5e"].map(hash)
const NOW = 10_000_000_000
const EPOCH = 2
const DECIMALS = 2
/** What each message takes, raw. */
const AMOUNTS: Record<Hex, string> = { [ID_1]: "300", [ID_2]: "450", [ID_3]: "500" }
const TOTAL = formatUnits(
  Object.values(AMOUNTS).reduce((sum, amount) => sum + BigInt(amount), 0n),
  DECIMALS,
)

const message = (
  withdrawalId: Hex,
  fields: Partial<WithdrawalMessage> = {},
): WithdrawalMessage => ({
  withdrawalId,
  amount: AMOUNTS[withdrawalId],
  released: false,
  ...fields,
})
const sent = (state: ManualRelease["state"]) => ({ manualRelease: { hash: SENT, state } })
const RELEASED = { released: true } as const

/** A burn of `messages` that has waited on L1 past the delay. */
const burn = (
  messages: readonly WithdrawalMessage[],
  fields: Partial<WithdrawalRecord> = {},
): WithdrawalRecord => ({
  ...withdrawalRecord({
    localId: "w1",
    phase: "finalizing_l1",
    phaseEnteredAt: NOW - WITHDRAWAL_DELAYED_THRESHOLD_MS,
    l2TxHash: BURN,
    reorgEpoch: EPOCH,
    recipient: "0x0000000000000000000000000000000000000001",
    recipientProvenance: "saved-recipient",
    amount: TOTAL,
    tokenSymbol: "DAI",
    tokenDecimals: DECIMALS,
    startTime: 1_000,
  }),
  ...fields,
  messages,
})

describe("releaseTarget", () => {
  it.each<[string, WithdrawalMessage[], Hex | undefined]>([
    ["the first of the burn's", [message(ID_1), message(ID_2)], ID_1],
    ["one L1 has not released", [message(ID_1, RELEASED), message(ID_2)], ID_2],
    ["one the user sent nothing for", [message(ID_1, sent("pending")), message(ID_2)], ID_2],
    ["not one that is sent", [message(ID_1, sent("succeeded")), message(ID_2)], ID_2],
    [
      "one that reverted once the rest are sent for",
      [message(ID_1, sent("pending")), message(ID_2, sent("failed"))],
      ID_2,
    ],
    [
      "one still pending when nothing else is left",
      [message(ID_1, sent("succeeded")), message(ID_2, sent("pending")), message(ID_3, RELEASED)],
      ID_2,
    ],
    ["none once L1 released all", [message(ID_1, RELEASED), message(ID_2, RELEASED)], undefined],
    [
      "none a release was sent for and L1 made",
      [message(ID_1, { ...RELEASED, ...sent("pending") }), message(ID_2, RELEASED)],
      undefined,
    ],
    [
      "one with an ID and an amount to tell it by",
      [
        message(ID_1, { withdrawalId: undefined }),
        message(ID_2, { amount: undefined }),
        message(ID_3),
      ],
      ID_3,
    ],
  ])("is %s", (_, messages, withdrawalId) => {
    expect(releaseTarget(burn(messages))?.withdrawalId).toBe(withdrawalId)
  })

  it("is what the message takes and the burn it is of", () => {
    const second = message(ID_2, { finalizationRequest: "0xfeed" })
    expect(releaseTarget(burn([message(ID_1, RELEASED), second]))).toEqual({
      localId: "w1",
      l2TxHash: BURN,
      reorgEpoch: EPOCH,
      withdrawalId: ID_2,
      finalizationRequest: second.finalizationRequest,
      amount: BigInt(AMOUNTS[ID_2]),
    })
  })

  it.each<[string, WithdrawalMessage, Partial<WithdrawalRecord>, bigint | undefined]>([
    ["the message's own", message(ID_1), { rawAmount: AMOUNTS[ID_2] }, BigInt(AMOUNTS[ID_1])],
    ["the record's", { released: false }, { rawAmount: AMOUNTS[ID_2] }, BigInt(AMOUNTS[ID_2])],
    ["unknown where neither kept it", { released: false }, {}, undefined],
  ])("takes the raw amount of a burn of one: %s", (_, only, fields, amount) => {
    expect(releaseTarget(burn([only], fields))).toMatchObject({ localId: "w1", amount })
  })

  it("is a message of a link's burn only where it kept its request", () => {
    const kept = message(ID_2, { finalizationRequest: "0xfeed" })
    const some = burn([message(ID_1), kept], { source: "paylink" })
    expect(canBuildRelease(some)).toBe(true)
    expect(releaseTarget(some)?.withdrawalId).toBe(ID_2)
    const none = burn([message(ID_1), message(ID_2)], { source: "paylink" })
    expect(canBuildRelease(none)).toBe(false)
    expect(releaseTarget(none)).toBeUndefined()
  })
})

describe("a burn of several messages past its delay", () => {
  it.each<[string, WithdrawalMessage[], { selfFinalize: boolean; releaseSent: boolean }]>([
    [
      "offers a release while one message is left",
      [message(ID_1, RELEASED), message(ID_2)],
      { selfFinalize: true, releaseSent: false },
    ],
    [
      "offers the next while the user's own release of another lands",
      [message(ID_1, sent("succeeded")), message(ID_2)],
      { selfFinalize: true, releaseSent: false },
    ],
    [
      "waits on the user's own release once L1 released the others",
      [message(ID_1, RELEASED), message(ID_2, sent("succeeded"))],
      { selfFinalize: false, releaseSent: true },
    ],
    [
      "offers none once a relayer released them all",
      [message(ID_1, RELEASED), message(ID_2, RELEASED)],
      { selfFinalize: false, releaseSent: false },
    ],
  ])("%s", (_, messages, wait) => {
    const record = burn(messages)
    expect(withdrawalWait(record, NOW)).toMatchObject({ ...wait, delayed: true })
  })

  it("offers no recovery of a swapped payout, which is built for one message", () => {
    const payout = { stablecoinPayout: { output: "USDC", minOut: "1", nonce: SENT } } as const
    expect(canRecoverStablecoinPayout(burn([message(ID_1)], payout), NOW)).toBe(true)
    expect(canRecoverStablecoinPayout(burn([message(ID_1), message(ID_2)], payout), NOW)).toBe(
      false,
    )
  })
})
