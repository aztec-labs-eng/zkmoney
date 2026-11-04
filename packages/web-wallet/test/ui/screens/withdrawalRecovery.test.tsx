/**
 * The sheet of a backup passkey funding whose attempt stopped: it names the recovery's state, sends
 * the user to the Passkeys card while the funding waits, and once recovered shows what went back.
 */
import { act } from "react"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { createRoot, type Root } from "react-dom/client"
import { parseUnits, type Hex } from "viem"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import type { FundingRecovery, WithdrawalRecord } from "@obsidion/front-core"
import { recoveryCopy } from "../../../src/features/backupPasskey/backupPasskeyCopy"
import rowCopy from "../../../src/ui/activity/ActivityRow.copy"
import { shortAddr } from "../../../src/ui/format"
import { seedBootConfig } from "../../support/seedBootConfig"

const { WithdrawalDetailModal } = await import("../../../src/ui/screens/WithdrawalDetailModal")

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const funding: WithdrawalRecord = {
  localId: "wdraw_backup_a1",
  intent: "backup",
  recipient: `0x${"dd".repeat(20)}`,
  recipientProvenance: "saved-recipient",
  amount: "2",
  rawAmount: parseUnits("2", 18).toString(),
  relayerTip: WITHDRAW_RELAYER_TIP.toString(),
  tokenSymbol: "DAI",
  tokenDecimals: 18,
  phase: "done",
  startTime: 1_700_000_000_000,
  endTime: 1_700_000_600_000,
  l2TxHash: `0x${"0a".repeat(32)}` as Hex,
}
const recoveryTxHash = `0x${"06".repeat(32)}` as Hex

describe("WithdrawalDetailModal for a stopped backup passkey attempt", () => {
  beforeAll(seedBootConfig)
  let container: HTMLDivElement
  let root: Root

  const text = () => container.textContent ?? ""
  const title = () => document.querySelector("[aria-label]")?.getAttribute("aria-label")
  const valueOf = (label: string) =>
    Array.from(container.querySelectorAll(".ww-sheet__fact"))
      .find((row) => row.querySelector("span")?.textContent === label)
      ?.querySelector("b, a")?.textContent
  const openPasskeys = () =>
    Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === recoveryCopy.activity.openPasskeys,
    )

  const show = async (
    recovery: FundingRecovery | undefined,
    onOpenPasskeys?: () => void,
    added?: true,
  ) => {
    await act(async () => {
      root.render(
        <WithdrawalDetailModal
          record={funding}
          amount="-$2"
          recovery={recovery}
          added={added}
          onOpenPasskeys={onOpenPasskeys}
          onClose={vi.fn()}
        />,
      )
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

  it("names a held funding and sends the user to the Passkeys card", async () => {
    const onOpenPasskeys = vi.fn()
    await show({ state: "held" }, onOpenPasskeys)
    expect(text()).toContain(recoveryCopy.badge.held)
    expect(text()).toContain(recoveryCopy.activity.line.held)
    expect(valueOf(recoveryCopy.activity.sentBack)).toBeUndefined()
    await act(async () => openPasskeys()!.click())
    expect(onOpenPasskeys).toHaveBeenCalledOnce()
    expect(title()).toBe(recoveryCopy.activity.notAdded)
  })

  it("claims nothing while this device's attempts are unread, and sends the user to Passkeys", async () => {
    await show({ state: "unread" }, vi.fn())
    expect(text()).toContain(recoveryCopy.badge.unread)
    expect(text()).toContain(recoveryCopy.activity.line.unread)
    expect(title()).toBe(rowCopy.counterparty.backupPasskeyFunding)
    expect(openPasskeys()).toBeDefined()
  })

  it("says added only once the add ran", async () => {
    await show(undefined)
    expect(title()).toBe(rowCopy.counterparty.backupPasskeyFunding)
    await show(undefined, undefined, true)
    expect(title()).toBe(rowCopy.counterparty.backupPasskeyAdded)
  })

  it("shows the recovery transaction once sent, and what went back once recovered", async () => {
    await show({ state: "sent", recoveryTxHash }, vi.fn())
    expect(text()).toContain(recoveryCopy.badge.sent)
    expect(text()).toContain(shortAddr(recoveryTxHash))
    expect(valueOf(recoveryCopy.activity.sentBack)).toBeUndefined()

    const deposited = parseUnits("1.8", 18).toString()
    await show({ state: "recovered", deposited, recoveryTxHash })
    expect(text()).toContain(recoveryCopy.badge.recovered)
    expect(valueOf(recoveryCopy.activity.sentBack)).toBe("$1.80")
    expect(openPasskeys()).toBeUndefined()
  })
})
