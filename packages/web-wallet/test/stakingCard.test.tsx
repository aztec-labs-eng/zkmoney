/** Home's staking card: hidden without staking contracts, a call to stake before any, then the position. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { WithdrawalRecord } from "@obsidion/front-core"

vi.mock("@obsidion/web-ds", () => ({ Icon: () => null }))

import { StakingCard } from "../src/features/staking/StakingCard"
import {
  StakingContext,
  type StakingState,
  type StakingSource,
} from "../src/features/staking/stakingState"
import { formatAztec } from "../src/features/staking/stakingFormat"

const ONE = 10n ** 18n
const source = {} as StakingSource
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function render(state: Partial<StakingState>, hidden = false) {
  const value: StakingState = {
    source,
    unstaking: null,
    unstakes: [],
    position: null,
    pending: [],
    refresh: () => {},
    ...state,
  }
  act(() =>
    root.render(
      <StakingContext.Provider value={value}>
        <StakingCard onStake={() => {}} onUnstake={() => {}} hidden={hidden} />
      </StakingContext.Provider>,
    ),
  )
}

describe("StakingCard", () => {
  it("offers Unstake once the account holds shares and the deployment has an exit queue", () => {
    render({ position: { shares: 0n, assets: 0n, readAt: 0 }, unstaking: {} as never })
    expect(container.querySelector('[data-testid="staking-unstake"]')).toBeNull()
    render({ position: { shares: ONE, assets: ONE, readAt: 0 }, unstaking: {} as never })
    expect(container.querySelector('[data-testid="staking-unstake"]')).not.toBeNull()
  })

  it("shows an unstake's lines", () => {
    render({
      position: { shares: ONE, assets: ONE, readAt: 0 },
      unstaking: {} as never,
      unstakes: [
        {
          record: {
            id: "u1",
            startTime: Date.now(),
            stakingAccount: "0x0000000000000000000000000000000000000001",
            factory: "0x0000000000000000000000000000000000000002",
            phase: "sent",
            userOp: { key: "0", nonce: "0" },
            legs: [
              {
                kind: "now",
                escrow: "0x0000000000000000000000000000000000000003",
                args: {} as never,
                shares: "1",
                quotedDai: (200n * ONE).toString(),
                deposits: [],
                scanFrom: "0",
              },
            ],
          },
          tranches: new Map(),
        },
      ],
    })
    expect(container.textContent).toContain("Unstaking $200.00 · usually under an hour")
  })

  it("renders nothing without staking contracts", () => {
    render({ source: null })
    expect(container.innerHTML).toBe("")
  })

  it("asks to stake before the account holds shares", () => {
    render({ position: { shares: 0n, assets: 0n, readAt: 0 } })
    expect(container.textContent).toContain("Stake AZTEC")
  })

  it("shows the position and what it earned over the stakes' cost", () => {
    render({
      position: { shares: 990n * ONE, assets: 1_050n * ONE, costBasis: 1_000n * ONE, readAt: 0 },
    })
    expect(container.textContent).toContain(formatAztec(1_050n * ONE))
    expect(container.textContent).toContain(`+${formatAztec(50n * ONE)} earned`)
  })

  it("shows the vault's realized APY before and after staking", () => {
    const apy = { apy: 0.0412, windowSeconds: 7 * 86_400 }
    render({ position: { shares: 0n, assets: 0n, apy, readAt: 0 } })
    expect(container.textContent).toContain("4.12% APY (last 7 days)")

    render({ position: { shares: ONE, assets: ONE, apy, readAt: 0 } })
    expect(container.textContent).toContain(
      "Staked with Aztec validators · 4.12% APY (last 7 days)",
    )
  })

  it("says 1 day for a vault younger than a week", () => {
    render({
      position: { shares: 0n, assets: 0n, apy: { apy: 0, windowSeconds: 86_400 }, readAt: 0 },
    })
    expect(container.textContent).toContain("0.00% APY (last 1 day)")
  })

  it("masks figures while balances are hidden", () => {
    render({ position: { shares: ONE, assets: ONE, readAt: 0 } }, true)
    expect(container.textContent).not.toContain("AZTEC ")
    expect(container.textContent).toContain("••••")
  })

  it("lists stakes on their way in, and one that could not run", () => {
    const pending = [
      { localId: "a", phase: "swapping", rawAmount: (100n * ONE).toString() },
      { localId: "b", phase: "recoverable", rawAmount: (60n * ONE).toString() },
    ] as WithdrawalRecord[]
    render({ position: null, pending })
    const notes = container.querySelectorAll('[data-testid="staking-pending"]')
    expect(notes).toHaveLength(2)
    expect(notes[0]!.textContent).toMatch(/^Staking \$100/)
    expect(notes[1]!.textContent).toMatch(/could not run/)
  })
})
