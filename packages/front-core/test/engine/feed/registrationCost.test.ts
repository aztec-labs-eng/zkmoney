import { describe, expect, it } from "vitest"
import type { SipaDeposit } from "../../../src/engine/deposits/sipaDeposits"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import {
  withdrawalRecord,
  type WithdrawalBurnFields,
} from "../../../src/engine/withdrawals/withdrawalRecord"
import { registrationCost } from "../../../src/engine/feed/feedRules"

const cents = (n: bigint) => (n * 10n ** 16n).toString()

// A ticket signup: 0.85 burned, 0.65 reached the address, its 0.50 fee swept and 0.15 came back.
const burn = withdrawalRecord({
  localId: "wdraw_registration_a1",
  intent: "registration",
  phase: "finalizing_l1",
  amount: "0.85",
  rawAmount: cents(85n),
  returned: cents(15n),
  relayerTip: cents(10n),
  withdrawalFee: cents(10n),
  tokenDecimals: 18,
} as WithdrawalBurnFields)
const sweep = { inboxIndex: "1", sweepTxHash: "0x01", netAmount: cents(15n), fee: cents(50n) }
const swept = {
  sipaAddress: "0x000000000000000000000000000000000000d0d0",
  intent: "registration",
  phase: "claimed",
  sweeps: [sweep],
} as SipaDeposit
const rebuilt = {
  ...burn,
  intent: undefined,
  returned: undefined,
  phase: "done",
} as WithdrawalRecord
const gross = 85n * 10n ** 16n
const cost = 70n * 10n ** 16n

describe("registrationCost", () => {
  it("leaves out what the sweep sends back, from the record or, rebuilt from chain, the sweep", () => {
    expect(registrationCost(burn, undefined)).toBe(cost)
    expect(registrationCost(rebuilt, swept)).toBe(cost)
  })

  it("names no cost it cannot know", () => {
    // A rebuilt burn before its sweep, and a sweep that took other money paid to the address.
    expect(registrationCost({ ...rebuilt, phase: "finalizing_l1" }, swept)).toBeUndefined()
    const shared = [{ ...sweep, netAmount: cents(25n) }]
    expect(registrationCost(rebuilt, { ...swept, sweeps: shared })).toBeUndefined()
    expect(registrationCost({ ...burn, phase: "failed" }, undefined)).toBeUndefined()
    expect(registrationCost({ ...burn, intent: undefined }, undefined)).toBeUndefined()
  })

  // A zero-minimum schedule leaves the bridge remainder, which the signup review counts as fee.
  it("counts a return of at most the bridge remainder as cost, as the review does", () => {
    const dust = { ...burn, rawAmount: cents(71n), returned: cents(1n) } as WithdrawalRecord
    expect(registrationCost(dust, undefined)).toBe(71n * 10n ** 16n)
    const dustSwept = { ...swept, sweeps: [{ ...sweep, netAmount: cents(1n) }] } as SipaDeposit
    const dustRebuilt = { ...rebuilt, rawAmount: cents(71n) } as WithdrawalRecord
    expect(registrationCost(dustRebuilt, dustSwept)).toBe(71n * 10n ** 16n)
  })

  it("leaves nothing out when the deposit goes back out on L1 instead of to the account", () => {
    for (const phase of ["recoverable", "recovered"] as const)
      expect(registrationCost(burn, { ...swept, phase, sweeps: undefined })).toBe(gross)
  })
})
