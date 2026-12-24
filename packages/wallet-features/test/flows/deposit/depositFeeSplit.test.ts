/** The fee a deposit's detail lists: a registration's tag price apart, and the fee left. */
import { describe, expect, it } from "vitest"
import type { SipaDeposit } from "@obsidion/front-core/headless"
import { REGISTRATION_SCHEDULE_DEFAULTS } from "@obsidion/core/constants"
import { selectDepositFeeSplit } from "../../../src/flows/deposit/depositFeeSplit"

const E16 = 10n ** 16n
const SWEEP_FEE = REGISTRATION_SCHEDULE_DEFAULTS.earned_tag.fee
const TAG_PRICE = 375n * E16

/** A registration's address, paid twice: its first payment (index 7) bought the tag. */
const sweeps = [
  { inboxIndex: "7", sweepTxHash: "0x07", netAmount: "1" },
  { inboxIndex: "8", sweepTxHash: "0x08", netAmount: "1" },
]
const first = {
  sipaAddress: "0xd1",
  phase: "claimed",
  inboxIndex: "7",
  amountAtomic: "0",
  fee: (SWEEP_FEE + TAG_PRICE).toString(),
  registrationFee: (SWEEP_FEE + TAG_PRICE).toString(),
  sweeps,
} as unknown as SipaDeposit
const later = { ...first, inboxIndex: "8", fee: SWEEP_FEE.toString() } as SipaDeposit

describe("selectDepositFeeSplit", () => {
  it.each([
    [
      "a deposit that registered nothing",
      first,
      undefined,
      { tagPrice: 0n, fee: SWEEP_FEE + TAG_PRICE },
    ],
    ["a registration's first payment", first, "ada", { tagPrice: TAG_PRICE, fee: SWEEP_FEE }],
    [
      "a first payment still waiting for its claim",
      { ...first, phase: "pendingClaim", sweeps: undefined } as SipaDeposit,
      "ada",
      { tagPrice: TAG_PRICE, fee: SWEEP_FEE },
    ],
    ["a fee not known yet", { ...first, fee: undefined } as SipaDeposit, "ada", undefined],
    ["a later payment to the same address", later, "ada", { tagPrice: 0n, fee: SWEEP_FEE }],
  ])("splits %s", (_, record, tag, split) => {
    expect(selectDepositFeeSplit(record, tag)).toEqual(split)
  })
})
