import { beforeEach, describe, expect, it, vi } from "vitest"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import type { Address, PublicClient } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  predictStakeEscrowAddressLocally,
  stakeEscrowArgs,
} from "@oxide/experiments/stake/stake_escrow.js"
import { fakeBroadcaster } from "@oxide/oxide-client/withdraw_escrows/test_helpers.js"
import { decodePlainWithdrawalPayload } from "@oxide/oxide-lib/plain_withdrawal.js"

const sdk = vi.hoisted(() => ({
  quoteSkyReleaseTip: vi.fn(),
  quoteStake: vi.fn(),
  readFpcFundingCut: vi.fn(),
}))
vi.mock("@obsidion/sdk", () => ({
  ...sdk,
  minStakeShares: (shares: bigint, bps: bigint) => (shares * (10_000n - bps)) / 10_000n,
  StakeTipExceedsFundingError: class StakeTipExceedsFundingError extends RangeError {
    constructor(readonly tip: { relayerTip: bigint }, readonly escrowFunding: bigint) {
      super("tip exceeds funding")
    }
  },
}))

import { StakeTipExceedsFundingError } from "@obsidion/sdk"
import {
  STAKE_SLIPPAGE_BPS,
  StakeFeeError,
  hasStakingStack,
  quoteStakeMove,
} from "../../../src/core/services/staking/stakeQuote"
import { buildStakeMove } from "../../../src/core/services/staking/stakeBuild"
import { stakeCostBasis } from "../../../src/core/services/staking/stakingPosition"
import { withdrawalRecipients } from "../../../src/core/services/bridge/withdrawalRecipients"
import { deriveStakeEscrowRecoverySalt } from "../../../src/oxide/oxideAccountKeys"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"

const ONE = 10n ** 18n
const RECEIVER = "0x0000000000000000000000000000000000057a4e" as Address
const RECOVERY = "0x00000000000000000000000000000000000000ac" as Address
const TUPLE = {
  portal: "0x00000000000000000000000000000000000000aa",
  token: "0x00000000000000000000000000000000000000d1",
  withdrawalSubsidy: `0x${"1".repeat(40)}`,
  operationExecutor: `0x${"2".repeat(40)}`,
  l2Broadcaster: `0x${"3".repeat(64)}`,
  plainWithdrawalExecutor: `0x${"4".repeat(40)}`,
  accountFactory: `0x${"5".repeat(40)}`,
  stakeEscrowFactory: `0x${"6".repeat(40)}`,
  stakeVault: `0x${"7".repeat(40)}`,
} as unknown as OxideEnvTuple
const client = {} as PublicClient

beforeEach(() => {
  vi.clearAllMocks()
  sdk.readFpcFundingCut.mockResolvedValue(ONE)
  sdk.quoteSkyReleaseTip.mockResolvedValue({ relayerTip: ONE / 2n })
  sdk.quoteStake.mockResolvedValue({
    relayerTip: 3n * ONE,
    shares: 49_000n * ONE,
    assets: 50_000n * ONE,
  })
})

describe("hasStakingStack", () => {
  it("needs every contract a stake reads", () => {
    expect(hasStakingStack(TUPLE)).toBe(true)
    expect(hasStakingStack({ ...TUPLE, stakeVault: undefined })).toBe(false)
    expect(hasStakingStack({ ...TUPLE, accountFactory: undefined })).toBe(false)
  })
})

describe("quoteStakeMove", () => {
  it("takes the cut and both tips off the burn and keeps a slippage floor under the shares", async () => {
    const quote = await quoteStakeMove({ client, tuple: TUPLE, receiver: RECEIVER }, 1_000n * ONE)

    const escrowFunding = 1_000n * ONE - ONE - ONE / 2n
    expect(sdk.quoteStake).toHaveBeenCalledWith(
      client,
      expect.objectContaining({
        stakeEscrowFactory: TUPLE.stakeEscrowFactory,
        stakeVault: TUPLE.stakeVault,
      }),
      expect.objectContaining({ escrowFunding, receiver: RECEIVER }),
    )
    expect(quote).toEqual({
      amount: 1_000n * ONE,
      sourceCut: ONE,
      releaseTip: ONE / 2n,
      escrowFunding,
      escrowTip: 3n * ONE,
      shares: 49_000n * ONE,
      minShares: (49_000n * ONE * (10_000n - STAKE_SLIPPAGE_BPS)) / 10_000n,
      assets: 50_000n * ONE,
      fee: ONE + ONE / 2n + 3n * ONE,
    })
  })

  it("refuses an amount the fees eat, naming what they come to", async () => {
    await expect(quoteStakeMove({ client, tuple: TUPLE, receiver: RECEIVER }, ONE)).rejects.toEqual(
      new StakeFeeError(ONE + ONE / 2n),
    )
    sdk.quoteStake.mockRejectedValue(
      new StakeTipExceedsFundingError({ relayerTip: 9n * ONE } as never, 0n),
    )
    const err = await quoteStakeMove({ client, tuple: TUPLE, receiver: RECEIVER }, 5n * ONE).catch(
      (e) => e,
    )
    expect(err).toBeInstanceOf(StakeFeeError)
    expect(err.fee).toBe(ONE + ONE / 2n + 9n * ONE)
  })
})

describe("buildStakeMove", () => {
  it("burns into the escrow its args derive, recoverable from the wallet secret", async () => {
    const masterSecret = new Fr(12345n)
    const quote = await quoteStakeMove({ client, tuple: TUPLE, receiver: RECEIVER }, 1_000n * ONE)
    const build = buildStakeMove(
      {
        broadcaster: fakeBroadcaster(),
        tuple: TUPLE,
        masterSecret,
        from: AztecAddress.fromStringUnsafe(`0x${"0".repeat(63)}1`),
        receiver: RECEIVER,
        recoveryAccount: RECOVERY,
      },
      quote,
    )

    const { stakeMove } = build
    const predicted = predictStakeEscrowAddressLocally(
      TUPLE.stakeEscrowFactory as Address,
      stakeEscrowArgs({
        receiver: RECEIVER,
        minShares: BigInt(stakeMove.minShares),
        recoveryCommitment: stakeMove.recoveryCommitment,
        relayerTip: BigInt(stakeMove.relayerTip),
        nonce: stakeMove.nonce,
      }),
    )
    expect(build.escrow).toBe(predicted)
    expect(stakeMove).toMatchObject({
      escrow: predicted,
      receiver: RECEIVER,
      minShares: quote.minShares.toString(),
      relayerTip: quote.escrowTip.toString(),
      quotedAssets: quote.assets.toString(),
    })
    expect(decodePlainWithdrawalPayload(build.escrowOptions.userPayload).recipient.toString()).toBe(
      predicted.toLowerCase(),
    )
    expect(build.escrowOptions.stake).toMatchObject({
      receiver: RECEIVER,
      minShares: quote.minShares,
    })
    expect(deriveStakeEscrowRecoverySalt(masterSecret, stakeMove.nonce)).toBeInstanceOf(Fr)
  })
})

describe("stake records", () => {
  const record = (phase: WithdrawalRecord["phase"], quotedAssets?: string) =>
    ({
      phase,
      recipient: RECEIVER,
      stakeMove: { escrow: `0x${"e5".repeat(20)}`, quotedAssets },
    } as unknown as WithdrawalRecord)

  it("release to the escrow and end at the staking account", () => {
    expect(withdrawalRecipients(record("swapping"))).toEqual({
      release: `0x${"e5".repeat(20)}`,
      final: RECEIVER,
      viaEscrow: true,
    })
  })

  it("count finished stakes with a quote toward the cost basis", () => {
    expect(stakeCostBasis([])).toBe(undefined)
    expect(
      stakeCostBasis([
        record("done", "100"),
        record("swapping", "50"),
        record("done"),
        record("done", "7"),
      ]),
    ).toBe(107n)
  })
})
