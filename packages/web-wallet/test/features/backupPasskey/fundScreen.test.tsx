/**
 * The Fund step states what the add sends, what it costs and what comes back, in the words and
 * dollars the funding's Activity sheet uses once it lands, so what the user approves matches it.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { BackupRotationPlan, BackupRotationRecord } from "@obsidion/front-core"
import { FundScreen } from "../../../src/features/backupPasskey/BackupPasskeyPanel"
import { costCopy } from "../../../src/features/backupPasskey/backupPasskeyCopy"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const cents = (n: bigint) => (n * 10n ** 16n).toString()

// 1.30 sent, 1.10 reaches the deposit address, 0.60 comes back to the new account.
const plan: BackupRotationPlan = {
  address: `0x${"ab".repeat(32)}`,
  fundingAmount: cents(130n),
  deposited: cents(110n),
  credited: cents(60n),
  approvals: 1,
  moves: 1,
}

describe("FundScreen", () => {
  let container: HTMLDivElement
  let root: Root

  const rows = () =>
    Array.from(container.querySelectorAll(".ww-sheet__fact")).map((row) => [
      row.querySelector("span")?.textContent,
      row.querySelector("b")?.textContent,
    ])

  const show = async (p: BackupRotationPlan) => {
    const record = { plan: p } as BackupRotationRecord
    await act(async () => {
      root.render(<FundScreen record={record} busy={false} onFund={vi.fn()} onCancel={vi.fn()} />)
    })
  }

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    // The design system's buttons measure themselves; jsdom has no ResizeObserver.
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    )
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  })

  it("splits the fees between the withdrawal and the account change", async () => {
    await show(plan)
    expect(rows()).toEqual(
      expect.arrayContaining([
        [costCopy.sent, "$1.30"],
        [costCopy.withdrawalFee, "-$0.20"],
        [costCopy.accountChangeFee, "-$0.50"],
        [costCopy.returned, "$0.60"],
      ]),
    )
  })

  it("gives one fee for a plan saved without what reaches the deposit address", async () => {
    await show({ ...plan, deposited: undefined })
    expect(rows()).toEqual(expect.arrayContaining([[costCopy.fees, "-$0.70"]]))
    expect(rows().map(([label]) => label)).not.toContain(costCopy.withdrawalFee)
  })
})
