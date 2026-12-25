import { describe, expect, it, vi } from "vitest"
import {
  createWithdrawFunnel,
  memoryBackend,
  openDatabase,
  withdrawalRecord,
  type WithdrawalBurnFields,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import { reportWithdrawFunnel } from "../../../src/flows/withdraw/withdrawReports"

function record(over: Partial<WithdrawalBurnFields>): WithdrawalRecord {
  return withdrawalRecord({
    localId: "wdraw_a",
    recipient: "0x1111111111111111111111111111111111111111",
    recipientProvenance: "saved-recipient",
    amount: "10",
    tokenSymbol: "DAI",
    phase: "finalizing_l1",
    startTime: 1_000,
    phaseEnteredAt: 61_000,
    ...over,
  } as WithdrawalBurnFields)
}
describe("reportWithdrawFunnel", () => {
  it("reports each phase once, across a reload and two reports at once", async () => {
    const backend = memoryBackend()
    const funnel = () => createWithdrawFunnel({ db: openDatabase(backend) })
    const telemetry = { event: vi.fn() }
    const fired = telemetry.event

    const open = funnel()
    await Promise.all([
      reportWithdrawFunnel(telemetry, [record({})], open),
      reportWithdrawFunnel(telemetry, [record({})], open),
    ])
    expect(fired).toHaveBeenCalledTimes(1)

    await reportWithdrawFunnel(telemetry, [record({})], funnel())
    expect(fired).toHaveBeenCalledTimes(1)
    await reportWithdrawFunnel(telemetry, [record({ phase: "done", endTime: 2_000 })], funnel())
    expect(fired.mock.calls.map(([event]) => event)).toEqual([
      "withdraw_finalization_ready",
      "withdraw_finalized",
    ])
  })
})
