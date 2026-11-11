// @vitest-environment node
import { describe, expect, it } from "vitest"
import { getAddress, type Address } from "viem"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { SkyRoute, predictSkyEscrowAddressLocally } from "@oxide/experiments/sky/sky_savings.js"
import { L1_OPERATION_BROADCAST_TIERS } from "@oxide/oxide-lib/l1_operation_calldata.js"
import { decodePlainWithdrawalPayload } from "@oxide/oxide-lib/plain_withdrawal_executor.js"
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import { deriveRecoveryCommitment } from "@oxide/oxide-lib/sipa_recovery.js"
import { deriveSkyEscrowSalts } from "../../../src/oxide/oxideAccountKeys"
import { buildSavingsMove } from "../../../src/core/services/savings/savingsMoveBuild"
import type { SavingsQuote } from "../../../src/core/services/savings/types"

const ONE = 10n ** 18n
const tuple = (n: string): OxideEnvTuple =>
  ({
    portal: `0x${n.repeat(40)}`,
    plainWithdrawalExecutor: `0x${"e".repeat(39)}${n}`,
    l2Broadcaster: `0x${n.repeat(64)}`,
  } as OxideEnvTuple)

const quote: SavingsQuote = {
  direction: "in",
  amount: 100n * ONE,
  unit: `0x${"d1".repeat(20)}`,
  value: 100n * ONE,
  withdrawalFee: ONE / 10n,
  releaseTip: ONE,
  escrowTip: ONE / 2n,
  escrowFunding: 100n * ONE - ONE / 10n - ONE,
  net: 100n * ONE - ONE / 10n - ONE - ONE / 2n,
  fee: ONE / 10n + ONE + ONE / 2n,
}

const MAIN = tuple("1")
const SKY_EXECUTOR = `0x${"5e".repeat(20)}` as Address
const FACTORY = `0x${"fa".repeat(20)}` as Address
const MASTER_SECRET = new Fr(7n)
const RECIPIENT = AztecAddress.fromBigIntUnsafe(9n)
const RECOVERY_ACCOUNT = `0x${"ac".repeat(20)}` as Address

// Main's binding, which the gateway registers for either direction. The builder only names the
// broadcast methods; the burn rebuilds the broadcast.
const broadcaster = {
  address: AztecAddress.fromStringUnsafe(MAIN.l2Broadcaster!),
  methods: Object.fromEntries(
    L1_OPERATION_BROADCAST_TIERS.map(({ method }) => [method, () => ({})]),
  ),
} as never

const deps = {
  broadcaster,
  deployments: { main: MAIN, savings: tuple("2"), skyExecutor: SKY_EXECUTOR },
  factory: {
    address: FACTORY,
    dai: `0x${"da".repeat(20)}` as Address,
    sUsds: `0x${"5d".repeat(20)}` as Address,
  },
  masterSecret: MASTER_SECRET,
  recipient: RECIPIENT,
  recoveryAccount: RECOVERY_ACCOUNT,
}

describe("buildSavingsMove", () => {
  it.each([
    { move: quote, route: SkyRoute.Stake, executor: MAIN.plainWithdrawalExecutor },
    {
      move: { ...quote, direction: "out" as const, withdrawalFee: 0n },
      route: SkyRoute.Unstake,
      executor: SKY_EXECUTOR,
    },
  ])(
    "burns a move $move.direction into the escrow its keys derive, through $executor, on the quoted fees",
    async ({ move, route, executor }) => {
      const build = await buildSavingsMove(deps, move)

      const salts = deriveSkyEscrowSalts(MASTER_SECRET, build.nonce)
      const recipientCommitment = (
        await computeRecipientCommitment(salts.recipient, RECIPIENT)
      ).toString()
      const recoveryCommitment = deriveRecoveryCommitment(
        salts.recovery,
        EthAddress.fromString(RECOVERY_ACCOUNT),
      ).toString()
      expect(build.skyMove).toEqual({
        direction: move.direction,
        factory: FACTORY,
        recipientCommitment,
        recoveryCommitment,
        relayerTip: move.escrowTip.toString(),
        nonce: build.nonce,
      })
      const { memo } = build.escrowOptions
      if (!("sky" in memo)) throw new Error("The build's memo names no Sky escrow")
      const { factory, ...args } = memo.sky
      expect(args).toEqual({
        route,
        recipientCommitment,
        recoveryCommitment,
        relayerTip: move.escrowTip,
        nonce: build.nonce,
      })
      expect(factory).toBe(FACTORY)
      expect(getAddress(build.escrow)).toBe(predictSkyEscrowAddressLocally(FACTORY, args))
      const payload = decodePlainWithdrawalPayload(build.escrowOptions.userPayload)
      expect([payload.recipient.toString(), payload.relayerTip]).toEqual([
        build.escrow,
        move.releaseTip,
      ])
      expect(build.escrowOptions).toMatchObject({
        executor,
        withdrawalFee: move.withdrawalFee,
        broadcaster: MAIN.l2Broadcaster,
      })
    },
  )
})
