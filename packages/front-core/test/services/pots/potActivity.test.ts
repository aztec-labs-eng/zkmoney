// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest"
import type { Address, Hex } from "viem"
import {
  PotActivityStore,
  arrivalRanEscrow,
  potEthAddId,
  potMoneyRowView,
  potPayoutId,
  potRunId,
  potRunReason,
} from "../../../src/core/services/pots"
import { savingsMoveOfWithdrawal } from "../../../src/oxide/savingsMoves"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import { InMemoryStorageAdapter } from "../../__test-helpers__/InMemoryStorageAdapter"

const E18 = 10n ** 18n
const POT = "0x" + "ab".repeat(32)
const ESCROW = "0x00000000000000000000000000000000000e5c40" as Address

describe("PotActivityStore", () => {
  beforeEach(() => PotActivityStore.resetForTests())

  it("keeps the first record per id and names a run's reason by its hash", async () => {
    const store = PotActivityStore.get(new InMemoryStorageAdapter())
    const payout = {
      kind: "payout" as const,
      id: potPayoutId("0xDD", 4n),
      at: 1,
      potAddress: POT,
      amount: (5n * E18).toString(),
    }
    await store.add(payout)
    await store.add({ ...payout, amount: "1" })
    await store.add({
      kind: "run",
      id: potRunId("0xABC"),
      at: 2,
      txHash: "0xabc",
      reason: "refund",
    })
    expect(store.getByKey(payout.id)).toMatchObject({ amount: (5n * E18).toString() })
    expect(store.reasonFor("0xAbC")).toBe("refund")
    expect(store.reasonFor("0xdef")).toBeUndefined()
  })
})

describe("potMoneyRowView", () => {
  it("credits a payout with its reason and shows an Ethereum add unsigned", () => {
    expect(
      potMoneyRowView({
        kind: "payout",
        id: "p",
        at: 0,
        potName: "Ski trip",
        amount: ((125n * E18) / 10n).toString(),
        reason: "refund",
      }),
    ).toEqual({ title: "Ski trip", line: "Pot refund", amount: "+$12.50", direction: "in" })
    expect(
      potMoneyRowView({ kind: "payout", id: "p", at: 0, amount: (3n * E18).toString() }),
    ).toEqual({ title: "Pot", line: "From pot", amount: "+$3", direction: "in" })
    expect(
      potMoneyRowView({
        kind: "ethAdd",
        id: potEthAddId(POT, 7n),
        at: 0,
        potName: "Rent",
        escrow: ESCROW,
        amount: (20n * E18).toString(),
      }),
    ).toEqual({ title: "Rent", line: "Added from Ethereum", amount: "$20", direction: "out" })
  })

  it("names what each proposal pays out as", () => {
    expect(potRunReason("pay")).toBe("pay")
    expect(potRunReason("close")).toBe("payout")
    expect(potRunReason("refund")).toBe("refund")
    expect(potRunReason("sweep")).toBe("refund")
    expect(potRunReason("cancel")).toBeUndefined()
  })
})

describe("arrivalRanEscrow", () => {
  const receipt = (logs: { address: string; topics: string[] }[]) => ({
    getTransactionReceipt: async () => ({ logs } as never),
  })

  it("finds the escrow named on the arrival's receipt, as emitter or topic", async () => {
    const asTopic = `0x${ESCROW.slice(2).padStart(64, "0")}`
    const other = "0x00000000000000000000000000000000000000ff" as Address
    expect(
      await arrivalRanEscrow(
        receipt([{ address: "0xda1", topics: ["0xddf2", asTopic] }]),
        "0x1" as Hex,
        [other, ESCROW],
      ),
    ).toBe(ESCROW)
    expect(
      await arrivalRanEscrow(receipt([{ address: ESCROW, topics: [] }]), "0x1" as Hex, [ESCROW]),
    ).toBe(ESCROW)
    expect(
      await arrivalRanEscrow(receipt([{ address: "0xda1", topics: ["0xddf2"] }]), "0x1" as Hex, [
        ESCROW,
      ]),
    ).toBeUndefined()
  })
})

describe("savingsMoveOfWithdrawal", () => {
  it("keeps a move's pot from its burn", () => {
    const pot = { address: POT, memberIndex: 1, arrivalSalt: "0x5" }
    const move = savingsMoveOfWithdrawal({
      localId: "w1",
      recipient: ESCROW,
      amount: "10",
      rawAmount: (10n * E18).toString(),
      skyMove: {
        direction: "in",
        factory: ESCROW,
        recipientCommitment: "0x1",
        recoveryCommitment: "0x2",
        relayerTip: "0",
        nonce: "0x3",
        pot,
      },
    } as unknown as WithdrawalRecord)
    expect(move?.pot).toEqual(pot)
  })
})
