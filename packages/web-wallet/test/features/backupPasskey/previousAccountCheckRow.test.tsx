/** The Passkeys panel's row for a rotated wallet's previous account and its check now. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { PreviousAccountState } from "../../../src/features/backupPasskey/previousAccountWatcher"

const h = vi.hoisted(() => ({
  state: { signs: false, moving: false } as PreviousAccountState,
  hideBal: false,
  check: vi.fn<() => Promise<void>>(),
}))

vi.mock("../../../src/features/backupPasskey/previousAccountWatcher", () => ({
  getPreviousAccountWatcher: () => ({ state: { get: () => h.state, subscribe: () => () => {} } }),
}))
vi.mock("../../../src/platform/session", () => ({
  useSession: () => ({ checkPreviousAccount: h.check }),
}))
vi.mock("../../../src/ui/prefs", () => ({ useHideBalances: () => [h.hideBal, () => {}] }))

import { PreviousAccountCheckRow } from "../../../src/features/backupPasskey/PreviousAccountCheckRow"

const CENT = 10n ** 16n
const PREVIOUS = `0x${"0a".repeat(32)}`

let host: HTMLDivElement
let root: Root

const mount = () => act(async () => root.render(<PreviousAccountCheckRow />))
const row = () => host.querySelector('[data-testid="previous-account-check"]')?.textContent
const button = () =>
  host.querySelector<HTMLButtonElement>('[data-testid="previous-account-check-now"]')

beforeEach(() => {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  h.state = { address: PREVIOUS, dust: CENT, signs: true, moving: false }
  h.hideBal = false
  h.check.mockReset().mockResolvedValue(undefined)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe("PreviousAccountCheckRow", () => {
  it("shows nothing on a wallet with no previous account", async () => {
    h.state = { signs: false, moving: false }
    await mount()
    expect(row()).toBeUndefined()
  })

  it("says the account is checked daily before its first read", async () => {
    await mount()
    expect(row()).toContain("checked once a day")
  })

  it("says what the last read found, masked while Home hides balances", async () => {
    h.state = { ...h.state, amount: CENT - 1n }
    await mount()
    expect(row()).toContain("Nothing is on your previous account.")

    h.state = { ...h.state, amount: 1234n * CENT }
    await mount()
    expect(row()).toContain("$12.34 is on your previous account. Move it from Home.")

    h.hideBal = true
    await mount()
    expect(row()).toContain("$•••••• is on your previous account.")
  })

  it("checks now, busy until the check ends", async () => {
    let end!: () => void
    h.check.mockReturnValue(new Promise<void>((resolve) => (end = resolve)))
    await mount()

    await act(async () => button()!.click())
    expect(h.check).toHaveBeenCalledTimes(1)
    expect(button()!.disabled).toBe(true)
    expect(button()!.textContent).toBe("Checking…")

    await act(async () => end())
    expect(button()!.disabled).toBe(false)
    expect(button()!.textContent).toBe("Check previous account")
  })
})
