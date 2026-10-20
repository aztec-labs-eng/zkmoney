// @vitest-environment node
import { describe, expect, it, vi } from "vitest"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import type { Address, Hex } from "viem"
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import { deriveUnstakeSalts } from "../../../src/oxide/oxideAccountKeys"
import {
  UNSTAKE_LEG_CAP,
  UnstakeTooLargeError,
  planUnstake,
} from "../../../src/core/services/staking/unstake"
import {
  settleUnstake,
  type UnstakeSettleDeps,
} from "../../../src/core/services/staking/unstakeSettle"
import type { UnstakeLeg, UnstakeRecord } from "../../../src/core/services/staking/unstakeTypes"

const ONE = 10n ** 18n
const DAI_PER_AZTEC = 2n * 10n ** 16n

describe("planUnstake", () => {
  it("pays all of it now when the vault's free AZTEC covers it", () => {
    expect(
      planUnstake({
        shares: 1_000n * ONE,
        assets: 1_000n * ONE,
        free: 5_000n * ONE,
        daiPerAsset: DAI_PER_AZTEC,
      }),
    ).toEqual({
      nowShares: 1_000n * ONE,
      nowAssets: 1_000n * ONE,
      trancheShares: [],
    })
  })

  it("pays what is free now and queues the rest in parts under the deposit cap", () => {
    const capAssets = (UNSTAKE_LEG_CAP * ONE) / DAI_PER_AZTEC
    const shares = capAssets * 3n
    const plan = planUnstake({
      shares,
      assets: shares,
      free: 100_000n * ONE,
      daiPerAsset: DAI_PER_AZTEC,
    })
    expect(plan.nowShares).toBe(100_000n * ONE)
    expect(plan.trancheShares.reduce((a, b) => a + b, 0n) + plan.nowShares).toBe(shares)
    expect(plan.trancheShares.every((part) => part <= capAssets)).toBe(true)
    expect(plan.trancheShares).toHaveLength(3)
  })

  it("queues everything when nothing is free", () => {
    const plan = planUnstake({
      shares: 10n * ONE,
      assets: 10n * ONE,
      free: 0n,
      daiPerAsset: DAI_PER_AZTEC,
    })
    expect(plan.nowShares).toBe(0n)
    expect(plan.trancheShares).toEqual([10n * ONE])
  })

  it("refuses a now part above one unstake's cap", () => {
    const capAssets = (UNSTAKE_LEG_CAP * ONE) / DAI_PER_AZTEC
    expect(() =>
      planUnstake({
        shares: capAssets * 2n,
        assets: capAssets * 2n,
        free: capAssets * 3n,
        daiPerAsset: DAI_PER_AZTEC,
      }),
    ).toThrow(UnstakeTooLargeError)
  })
})

describe("settleUnstake", () => {
  const factory: Address = "0x1000000000000000000000000000000000000001"
  const portal: Address = "0x1000000000000000000000000000000000000002"
  const escrow: Address = "0x1000000000000000000000000000000000000003"
  const masterSecret = new Fr(7n)
  const nonce: Hex = `0x${"11".repeat(32)}`

  async function setup(logs: { amount: bigint; index: bigint }[]) {
    const recipient = AztecAddress.fromStringUnsafe(`0x${"0".repeat(63)}5`)
    const salt = deriveUnstakeSalts(masterSecret, nonce).recipient
    const commitment = (await computeRecipientCommitment(salt, recipient)).toString() as Hex
    const claimSweptDeposit = vi.fn(async () => {})
    const deps: UnstakeSettleDeps = {
      client: {
        getBlockNumber: async () => 120n,
        getContractEvents: async ({ eventName }: { eventName: string }) =>
          eventName === "Deposit"
            ? logs.map((l) => ({
                args: { index: l.index, amount: l.amount },
                blockNumber: 110n,
                transactionHash: "0xaa",
              }))
            : [],
        readContract: async () => 0n,
        getBlock: async () => ({ number: 0n, timestamp: 0n }),
        getTransaction: async () => ({ input: "0x" }),
      } as never,
      portal,
      masterSecret,
      recipient,
      claimer: async () => ({ claimSweptDeposit }),
    }
    const leg: UnstakeLeg = {
      kind: "now",
      escrow,
      args: {
        route: 1,
        receiver: escrow,
        recipientCommitment: commitment,
        minOut: "0",
        recoveryCommitment: commitment,
        relayerTip: "1",
        nonce,
      },
      shares: "1",
      quotedDai: "1",
      deposits: [],
      scanFrom: "100",
    }
    const record: UnstakeRecord = {
      id: "u1",
      startTime: 0,
      stakingAccount: escrow,
      factory,
      phase: "sent",
      userOp: { key: "0", nonce: "0" },
      legs: [leg],
    }
    return { deps, record, claimSweptDeposit, salt, recipient }
  }

  it("claims every chunk of the escrow's deposit with the salt derived from its nonce", async () => {
    const { deps, record, claimSweptDeposit, salt, recipient } = await setup([
      { amount: 2_500n * ONE, index: 5n },
      { amount: 1_000n * ONE, index: 6n },
    ])
    const { record: next, stored } = await settleUnstake(record, deps)
    expect(stored).toBe(true)
    expect(next.phase).toBe("done")
    expect(next.legs[0]!.settled).toBe(true)
    expect(claimSweptDeposit).toHaveBeenCalledTimes(2)
    expect(claimSweptDeposit).toHaveBeenCalledWith({
      inboxIndex: 5n,
      amount: 2_500n * ONE,
      recipient,
      sharedSecretSalt: salt,
    })
  })

  it("keeps a deposit unclaimed when its message has not reached L2 yet", async () => {
    const { deps, record, claimSweptDeposit } = await setup([{ amount: ONE, index: 5n }])
    claimSweptDeposit.mockRejectedValueOnce(new Error("message not in tree"))
    const { record: next, claimError } = await settleUnstake(record, deps)
    expect(claimError).toBeInstanceOf(Error)
    expect(next.legs[0]!.settled).toBe(false)
    expect(next.legs[0]!.deposits[0]!.claimed).toBe(false)
  })

  it("waits while the escrow has not run", async () => {
    const { deps, record } = await setup([])
    const { record: next } = await settleUnstake(record, deps)
    expect(next.phase).toBe("sent")
    expect(next.legs[0]!.scanFrom).toBe("121")
  })
})
