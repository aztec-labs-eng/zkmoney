import { describe, expect, it, vi } from "vitest"
import type { Hex } from "viem"
import { findMoveDeposit } from "../../../src/oxide/holdings/moveDeposit.js"
import { DAI_VAULT, MAIN_PORTAL, HELD_PORTAL } from "./holdingFixtures.js"

const COMMITMENT = `0x00${"ab".repeat(31)}` as Hex
const KEY = `0x${"cd".repeat(32)}` as Hex
const TX = `0x${"ef".repeat(32)}` as Hex

const clientWith = (logs: unknown[]) => ({ getContractEvents: vi.fn(async () => logs) as never })

describe("findMoveDeposit", () => {
  it.each([
    ["in", HELD_PORTAL],
    ["out", MAIN_PORTAL],
  ] as const)("reads a move %s's deposit at %s", async (direction, portal) => {
    const client = clientWith([
      {
        args: { amount: 5n, index: 7n, key: KEY, recipientCommitment: COMMITMENT },
        transactionHash: TX,
        blockNumber: 12n,
      },
    ])

    const deposit = await findMoveDeposit(client, DAI_VAULT, {
      direction,
      recipientCommitment: COMMITMENT,
      fromBlock: 10n,
      toBlock: 20n,
    })

    expect(deposit).toEqual({
      amount: 5n,
      inboxIndex: 7n,
      messageKey: KEY,
      txHash: TX,
      blockNumber: 12n,
    })
    expect(client.getContractEvents).toHaveBeenCalledWith(
      expect.objectContaining({
        address: portal,
        eventName: "Deposit",
        args: { recipientCommitment: COMMITMENT },
        fromBlock: 10n,
        toBlock: 20n,
      }),
    )
  })

  it("is undefined until the release has run", async () => {
    const args = { direction: "in" as const, recipientCommitment: COMMITMENT, fromBlock: 0n }
    expect(await findMoveDeposit(clientWith([]), DAI_VAULT, args)).toBeUndefined()
  })
})
