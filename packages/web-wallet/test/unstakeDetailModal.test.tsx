import { act } from "react"
import { createRoot } from "react-dom/client"
import { describe, expect, it, vi } from "vitest"
import type { UnstakeLeg, UnstakeRecord } from "@obsidion/front-core"

vi.mock("../src/config/env", () => ({
  getConfig: () => ({ network: "sandbox", nodeUrl: "http://node", l1ChainId: 31337 }),
}))

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const { UnstakeDetailModal } = await import("../src/features/staking/UnstakeDetailModal")
const { unstakeParts } = await import("../src/features/staking/UnstakeRow")

const ONE = 10n ** 18n
const leg = (over: Partial<UnstakeLeg>): UnstakeLeg => ({
  kind: "now",
  escrow: "0x00000000000000000000000000000000000000aa",
  args: {} as never,
  shares: "1",
  quotedDai: (100n * ONE).toString(),
  deposits: [],
  scanFrom: "0",
  ...over,
})
const record: UnstakeRecord = {
  id: "u1",
  startTime: Date.now(),
  stakingAccount: "0x0000000000000000000000000000000000000001",
  factory: "0x0000000000000000000000000000000000000002",
  phase: "done",
  userOp: { key: "0", nonce: "0" },
  legs: [
    leg({
      settled: true,
      assets: (29_565n * ONE).toString(),
      fee: ONE.toString(),
      deposits: [{ inboxIndex: "5", amount: (99n * ONE).toString(), claimed: true }],
    }),
    leg({
      kind: "finish",
      escrow: "0x00000000000000000000000000000000000000bb",
      quotedDai: (60n * ONE).toString(),
      shares: (26_418n * ONE).toString(),
      fee: (ONE / 2n).toString(),
      feeIsCap: true,
    }),
  ],
}

async function open(index: number) {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const container = document.createElement("div")
  document.body.appendChild(container)
  const root = createRoot(container)
  const view = {
    record,
    tranches: new Map([[record.legs[1]!.escrow, { state: "waiting" as const, ahead: 0 }]]),
  }
  await act(async () =>
    root.render(
      <UnstakeDetailModal
        part={unstakeParts(record)[index]!}
        view={view}
        waitDays={3}
        onClose={() => {}}
      />,
    ),
  )
  const text = document.body.textContent ?? ""
  await act(async () => root.unmount())
  container.remove()
  return text
}

describe("UnstakeDetailModal", () => {
  it("shows the now part as complete with what arrived", async () => {
    const text = await open(0)
    expect(text).toContain("+$99.00")
    expect(text).toContain("Completed")
    expect(text).toContain("29,565 AZTEC")
    expect(text).toContain("$1.00")
  })

  it("shows the queued part's wait and its quote", async () => {
    const text = await open(1)
    expect(text).toContain("≈ +$60.00")
    expect(text).toContain("Waiting for a validator to exit · at least 3 days")
    expect(text).toContain("up to $0.50")
    expect(text).toContain("26,418 vault shares")
  })
})
