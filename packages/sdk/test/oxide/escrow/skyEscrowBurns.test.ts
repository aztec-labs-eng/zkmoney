import { describe, expect, it } from "vitest"
import { getAddress, type Address, type Hex } from "viem"
import { SkyRoute } from "@oxide/experiments/sky/sky_savings.js"
import { recoverSkyEscrowBurns } from "../../../src/oxide/escrow/skyEscrowBurns.js"
import type { ScannedWithdrawEvent } from "../../../src/services/withdrawal/withdrawEventSource.js"
import type { SkyWithdrawalMemo } from "../../../src/services/withdrawal/withdrawalMemo.js"

const FACTORY = "0x00000000000000000000000000000000000fac70" as Address
const OTHER_FACTORY = getAddress("0x00000000000000000000000000000000000fac71")

const sky = (factory: Address): SkyWithdrawalMemo => ({
  route: SkyRoute.Unstake,
  factory: getAddress(factory),
  recipientCommitment: `0x${"ab".repeat(32)}` as Hex,
  recoveryCommitment: `0x${"cd".repeat(32)}` as Hex,
  relayerTip: 7n,
  nonce: `0x${"ef".repeat(32)}` as Hex,
})

// The source keeps a memo only when its args derive `l1Recipient`, so the escrows are stubbed here.
const burn = (n: number, memo?: SkyWithdrawalMemo): ScannedWithdrawEvent => ({
  txHash: `0x${n.toString(16).padStart(64, "0")}`,
  blockNumber: n,
  withdrawalId: `0x${n.toString(16).padStart(64, "1")}`,
  executor: getAddress(`0x${"e0".repeat(20)}`),
  withdrawalFee: 0n,
  l1Recipient: getAddress(`0x${n.toString(16).padStart(40, "0")}`),
  amount: 500n,
  proverTip: 0n,
  relayerTip: 3n,
  ...(memo ? { sky: memo } : {}),
})

describe("recoverSkyEscrowBurns", () => {
  it("keeps the burns into an escrow of a factory asked, and no plain burn or other factory's", async () => {
    const ours = burn(7, sky(FACTORY))
    const asked: [number, number][] = []
    const source = {
      scanWithdrawals: async (fromBlock: number, toBlockExclusive: number) => {
        asked.push([fromBlock, toBlockExclusive])
        return { withdrawals: [ours, burn(8), burn(9, sky(OTHER_FACTORY))], unindexed: [] }
      },
    }
    const args = { factories: [FACTORY], fromBlock: 7, toBlockExclusive: 12 }
    expect(await recoverSkyEscrowBurns(source, args)).toEqual({ burns: [ours], unindexed: false })
    // The source reads the account's L2 blocks in exactly the range asked.
    expect(asked).toEqual([[7, 12]])
  })

  it("reads every factory's burns in one scan, and says when one was not indexed", async () => {
    const first = burn(7, sky(FACTORY))
    const second = burn(9, sky(OTHER_FACTORY))
    const source = {
      scanWithdrawals: async () => ({ withdrawals: [first, second], unindexed: ["0x01"] }),
    }
    const args = { factories: [FACTORY, OTHER_FACTORY], fromBlock: 1, toBlockExclusive: 12 }
    expect(await recoverSkyEscrowBurns(source, args)).toEqual({
      burns: [first, second],
      unindexed: true,
    })
  })
})
