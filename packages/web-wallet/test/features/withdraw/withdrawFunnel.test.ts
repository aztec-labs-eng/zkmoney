import { describe, expect, it, vi } from "vitest"
import {
  createWithdrawFunnel,
  memoryBackend,
  openDatabase,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { reportWithdrawFunnel } from "../../../src/app/withdrawReports"
import { fireEvent } from "../../../src/lib/analytics"

vi.mock("../../../src/lib/analytics", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fireEvent: vi.fn(),
}))

function record(over: Partial<WithdrawalRecord>): WithdrawalRecord {
  return {
    localId: "wdraw_a",
    recipient: "0x1111111111111111111111111111111111111111",
    recipientProvenance: "saved-recipient",
    amount: "10",
    tokenSymbol: "DAI",
    phase: "finalizing_l1",
    startTime: 1_000,
    phaseEnteredAt: 61_000,
    ...over,
  } as WithdrawalRecord
}
describe("reportWithdrawFunnel", () => {
  it("reports each phase once, across a reload and two reports at once", async () => {
    const backend = memoryBackend()
    const funnel = () => createWithdrawFunnel({ db: openDatabase(backend) })
    const fired = vi.mocked(fireEvent)
    fired.mockClear()

    const open = funnel()
    await Promise.all([
      reportWithdrawFunnel([record({})], open),
      reportWithdrawFunnel([record({})], open),
    ])
    expect(fired).toHaveBeenCalledTimes(1)

    await reportWithdrawFunnel([record({})], funnel())
    expect(fired).toHaveBeenCalledTimes(1)
    await reportWithdrawFunnel([record({ phase: "done", endTime: 2_000 })], funnel())
    expect(fired.mock.calls.map(([event]) => event)).toEqual([
      "withdraw_finalization_ready",
      "withdraw_finalized",
    ])
  })
})
