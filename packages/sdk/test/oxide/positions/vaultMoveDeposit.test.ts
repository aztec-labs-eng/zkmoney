import { describe, expect, it, vi } from "vitest"
import type { Hex } from "viem"
import { findVaultMoveDeposit } from "../../../src/oxide/positions/vaultMoveDeposit.js"
import { DAI_VAULT, MAIN_PORTAL, POSITION_PORTAL } from "./vaultFixtures.js"

const COMMITMENT = `0x00${"ab".repeat(31)}` as Hex
const KEY = `0x${"cd".repeat(32)}` as Hex
const TX = `0x${"ef".repeat(32)}` as Hex

const clientWith = (logs: unknown[]) => ({ getContractEvents: vi.fn(async () => logs) as never })

describe("findVaultMoveDeposit", () => {
  it.each([
    ["in", POSITION_PORTAL],
    ["out", MAIN_PORTAL],
  ] as const)("reads a move %s's deposit at %s", async (direction, portal) => {
    const client = clientWith([
      {
        args: { amount: 5n, index: 7n, key: KEY, recipientCommitment: COMMITMENT },
        transactionHash: TX,
        blockNumber: 12n,
      },
    ])

    const deposit = await findVaultMoveDeposit(client, DAI_VAULT, {
      direction,
      recipientCommitment: COMMITMENT,
      fromBlock: 10n,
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
      }),
    )
  })

  it("is undefined until the release has run", async () => {
    const args = { direction: "in" as const, recipientCommitment: COMMITMENT, fromBlock: 0n }
    expect(await findVaultMoveDeposit(clientWith([]), DAI_VAULT, args)).toBeUndefined()
  })
})
