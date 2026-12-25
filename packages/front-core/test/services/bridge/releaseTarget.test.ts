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
  type ReleaseTarget,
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

const target = (record: WithdrawalRecord, unspent = Object.keys(AMOUNTS) as Hex[]) =>
  releaseTarget(record, unspent)

describe("releaseTarget", () => {
  it.each<[string, WithdrawalMessage[], Hex | undefined]>([
    ["the first of the burn's", [message(ID_1), message(ID_2)], ID_1],
    ["one the user sent nothing for", [message(ID_1, sent("failed")), message(ID_2)], ID_2],
    [
      "one that reverted before one that can still land",
      [message(ID_1, sent("pending")), message(ID_2, sent("failed"))],
      ID_2,
    ],
    [
      "one that can still land before one that succeeded and L1 took back",
      [message(ID_1, sent("succeeded")), message(ID_2, sent("pending"))],
      ID_2,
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
    expect(target(burn(messages))?.withdrawalId).toBe(withdrawalId)
  })

  it.each<[string, WithdrawalMessage[], Hex[], Hex | undefined]>([
    ["one it reads unspent", [message(ID_1), message(ID_2)], [ID_2], ID_2],
    [
      "one a reorg took back after the record kept its release",
      [message(ID_1, { ...RELEASED, ...sent("succeeded") }), message(ID_2, RELEASED)],
      [ID_1],
      ID_1,
    ],
    ["none where it reads none unspent", [message(ID_1), message(ID_2)], [], undefined],
  ])("of several is what L1 says as the exit opens: %s", (_, messages, unspent, withdrawalId) => {
    expect(target(burn(messages), unspent)?.withdrawalId).toBe(withdrawalId)
  })

  it("of a burn of one is its own, before the record settles", () => {
    expect(releaseTarget(burn([message(ID_1, RELEASED)]))?.withdrawalId).toBe(ID_1)
  })

  describe("after releases of the burn failed", () => {
    const failed = (id: Hex, fields?: Partial<WithdrawalRecord>) =>
      releaseTarget(burn([message(id)], fields))!
    const next = (messages: WithdrawalMessage[], attempted: ReleaseTarget[]) =>
      releaseTarget(burn(messages), [ID_1, ID_2, ID_3], attempted)?.withdrawalId

    it.each<[string, WithdrawalMessage[], Hex[], Hex]>([
      [
        "one not tried, though it can still land",
        [message(ID_1, sent("failed")), message(ID_2, sent("pending"))],
        [ID_1],
        ID_2,
      ],
      ["the one tried longest ago", [message(ID_1), message(ID_2)], [ID_1, ID_2, ID_1], ID_2],
      [
        "the one tried longest ago, though it can still land",
        [message(ID_1), message(ID_2, sent("pending"))],
        [ID_2, ID_1],
        ID_2,
      ],
    ])("is %s", (_, messages, attempted, withdrawalId) => {
      const past = attempted.map((id) => failed(id))
      expect(next(messages, past)).toBe(withdrawalId)
    })

    it("counts only those of this burn", () => {
      const others = [{ localId: "w2" }, { l2TxHash: SENT }, { reorgEpoch: EPOCH - 1 }]
      const past = others.map((fields) => failed(ID_1, fields))
      expect(next([message(ID_1), message(ID_2)], past)).toBe(ID_1)
    })
  })

  it("is what the message takes and the burn it is of", () => {
    const second = message(ID_2, { finalizationRequest: "0xfeed" })
    expect(target(burn([message(ID_1), second]), [ID_2])).toEqual({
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
    expect(target(some)?.withdrawalId).toBe(ID_2)
    const none = burn([message(ID_1), message(ID_2)], { source: "paylink" })
    expect(canBuildRelease(none)).toBe(false)
    expect(target(none)).toBeUndefined()
  })
})

describe("a burn past its delay", () => {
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
      "waits on the user's own releases of them all",
      [message(ID_1, sent("succeeded")), message(ID_2, sent("succeeded"))],
      { selfFinalize: false, releaseSent: true },
    ],
    [
      "offers a release until it settles, though a relayer released them all",
      [message(ID_1, RELEASED), message(ID_2, RELEASED)],
      { selfFinalize: true, releaseSent: false },
    ],
    [
      "of one offers a release until it settles, though a relayer released it",
      [message(ID_1, RELEASED)],
      { selfFinalize: true, releaseSent: false },
    ],
    [
      "of one waits on the user's own release",
      [message(ID_1, sent("succeeded"))],
      { selfFinalize: false, releaseSent: true },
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
