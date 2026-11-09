// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { Hash, Hex } from "viem"
import type { MoveRecord } from "../../src/engine/moveTransition"
import { burn, feedOf, HOUR, kinds, NOW } from "./feedFixtures"

const move = (over: Partial<MoveRecord> = {}): MoveRecord =>
  ({
    id: "m1",
    holdingId: "fea-sky",
    rail: "executor",
    direction: "in",
    amount: 100n,
    withdrawalLocalId: "w-move",
    nonce: `0x${"01".repeat(32)}` as Hex,
    recipientCommitment: `0x${"0c".repeat(32)}` as Hex,
    scanFrom: 7n,
    phase: "burned",
    startTime: NOW - HOUR,
    ...over,
  } as MoveRecord)

describe("selectFeed: holding moves", () => {
  it("shows each move as one item with its burn, which leaves the withdrawals", () => {
    const own = burn({ localId: "w-move", phase: "finalizing_l1", minedAt: NOW - HOUR })
    const replayedBurn = burn({ localId: "w-rebuilt", l2TxHash: `0x${"0b".repeat(32)}` as Hash })
    const plain = burn({ localId: "w-plain" })
    const feed = feedOf({
      withdrawals: [own, replayedBurn, plain],
      holdingMoves: [
        move(),
        move({
          id: "m2",
          direction: "out",
          phase: "claimed",
          withdrawalLocalId: undefined,
          replayedFrom: `0x${"0B".repeat(32)}`,
          startTime: NOW - 2 * HOUR,
        }),
        move({ id: "m3", phase: "dropped", startTime: NOW }),
      ],
    })
    expect(kinds(feed.items)).toEqual(["move:move:m1", "move:move:m2", "withdrawal:w-plain"])
    expect(feed.items[0]).toMatchObject({
      direction: "out",
      pending: true,
      burn: own,
      state: { kind: "pending" },
    })
    expect(feed.items[1]).toMatchObject({
      direction: "in",
      pending: false,
      burn: replayedBurn,
      state: { kind: "done" },
    })
  })
})
