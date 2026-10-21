import { act } from "react"
import { createRoot } from "react-dom/client"
import { describe, expect, it, vi } from "vitest"
import type { WithdrawalRecord } from "@obsidion/front-core"

vi.mock("../src/config/env", () => ({
  getConfig: () => ({ network: "sandbox", nodeUrl: "http://node", l1ChainId: 31337 }),
}))
vi.mock("../src/features/operations/TabLine", () => ({ TabLine: () => null }))

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const { StakeDetailModal } = await import("../src/features/staking/StakeDetailModal")

const ONE = 10n ** 18n
const stakeMove = {
  factory: "0x0000000000000000000000000000000000000002",
  escrow: "0x00000000000000000000000000000000000000aa",
  receiver: "0x0000000000000000000000000000000000000001",
  minShares: "1",
  recoveryCommitment: "0x01",
  relayerTip: (ONE / 4n).toString(),
  nonce: "0x02",
  quotedShares: (42_900n * ONE).toString(),
  quotedAssets: (42_900n * ONE).toString(),
} as const
const record = {
  localId: "w1",
  recipient: stakeMove.receiver,
  recipientAlias: "Staking",
  amount: "1000",
  rawAmount: (1_000n * ONE).toString(),
  relayerTip: (ONE / 2n).toString(),
  fpcFundingCut: (ONE / 4n).toString(),
  tokenSymbol: "DAI",
  phase: "done",
  startTime: Date.now(),
  l2TxHash: `0x${"ab".repeat(32)}`,
  swapExecuteTxHash: `0x${"cd".repeat(32)}`,
  stakeMove,
} as unknown as WithdrawalRecord & { stakeMove: typeof stakeMove }

describe("StakeDetailModal", () => {
  it("lays a stake out like other transactions", async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    await act(async () =>
      root.render(<StakeDetailModal record={record as never} onClose={() => {}} />),
    )
    const text = document.body.textContent ?? ""
    for (const label of [
      "Status",
      "From",
      "Tx hash",
      "Token",
      "Network",
      "Sent",
      "Fee",
      "Escrow",
      "Stake tx",
      "Received",
    ])
      expect(text).toContain(label)
    expect(text).toContain("Completed")
    expect(text).toContain("Main Account")
    expect(text).toContain("$1.00")
    expect(text).toContain("≈ 42,900 AZTEC staked")
    await act(async () => root.unmount())
    container.remove()
  })
})
