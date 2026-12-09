import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { EthAddress } from "@aztec-labs/foundation/eth-address"

import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"

import type { Operation } from "../../../src/oxide/token/l2_operations.js"
import {
  assertWalletWithdrawals,
  declaredWithdrawals,
  decodeWalletWithdrawalPayload,
} from "../../../src/oxide/withdrawal/plainWithdrawal.js"
import {
  plainUserPayload,
  stablecoinUserPayload,
} from "../../../src/services/withdrawal/plainWithdrawal.js"

const withdraw = (amount: bigint) => ({
  kind: "withdraw" as const,
  from: AztecAddress.fromBigIntUnsafe(1n),
  executor: EthAddress.fromNumber(2),
  userPayload: Buffer.alloc(64, Number(amount)),
  amount,
  proverTip: 0n,
})

describe("declaredWithdrawals", () => {
  it("collects direct withdrawals and the ones outer calls declare, in batch order", () => {
    const [a, b, c] = [withdraw(1n), withdraw(2n), withdraw(3n)]
    const operations = [
      { kind: "transfer", from: a.from, to: a.from, amount: 1n },
      a,
      { kind: "outerCall", interaction: {} as never, withdrawals: [b, c] },
      { kind: "outerCall", interaction: {} as never },
    ] as Operation[]

    expect(declaredWithdrawals(operations)).toEqual([a, b, c])
  })
})

describe("assertWalletWithdrawals", () => {
  const recipient = EthAddress.fromNumber(7)
  const executor = EthAddress.fromNumber(2)
  const buildFinalizationRequestCall = {} as never
  const payouts = {
    plain: plainUserPayload(recipient),
    stablecoin: stablecoinUserPayload(recipient),
  }

  it.each(Object.entries(payouts))(
    "checks a %s payload's relayer tip against what the executor's fee leaves",
    (_, userPayload) => {
      const burn = (amount: bigint) => ({
        ...withdraw(amount),
        executor,
        userPayload,
        buildFinalizationRequestCall,
      })
      const context = { executor, fee: 10n }
      expect(decodeWalletWithdrawalPayload(userPayload)).toMatchObject({
        recipient,
        relayerTip: WITHDRAW_RELAYER_TIP,
      })
      expect(() =>
        assertWalletWithdrawals([burn(WITHDRAW_RELAYER_TIP + 10n)], context),
      ).not.toThrow()
      expect(() => assertWalletWithdrawals([burn(WITHDRAW_RELAYER_TIP + 9n)], context)).toThrow(
        /relayer tip/,
      )
    },
  )

  it.each([
    ["plain", (tip?: bigint) => plainUserPayload(recipient, tip)],
    ["stablecoin", (tip?: bigint) => stablecoinUserPayload(recipient, { route: "DAI" }, tip)],
  ])(
    "takes a relayed %s withdrawal only without a broadcast and without a relayer tip",
    (_, payload) => {
      const context = { executor, fee: 10n, relayed: true }
      const burn = { ...withdraw(1_000n), executor }

      expect(() =>
        assertWalletWithdrawals([{ ...burn, userPayload: payload(0n) }], context),
      ).not.toThrow()
      expect(() => assertWalletWithdrawals([{ ...burn, userPayload: payload() }], context)).toThrow(
        /no relayer tip/,
      )
      expect(() =>
        assertWalletWithdrawals(
          [{ ...burn, userPayload: payload(0n), buildFinalizationRequestCall }],
          context,
        ),
      ).toThrow(/broadcasts no finalization request/)
    },
  )
})
