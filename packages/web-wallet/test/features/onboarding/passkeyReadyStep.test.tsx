// The passkey-ready card's ways on: a synced passkey goes on to funding, one on a single device
// leads with the backup, and no backup is offered where the registration can't install one.
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { PasskeyReadyStep } from "../../../src/features/onboarding/steps/SignupBackup/PasskeyReadyStep"

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const SYNCED = { securityKey: false, deviceBound: false }
const ON_KEY = { securityKey: true, deviceBound: true }
const text = (id: string) => host.querySelector(`[data-testid="${id}"]`)?.textContent ?? null

describe("PasskeyReadyStep", () => {
  it.each([
    ["synced, offered", SYNCED, true, "good", "Fund account", "Add a backup passkey", null],
    ["synced, not offered", SYNCED, false, "good", "Fund account", null, null],
    [
      "on a key, offered",
      ON_KEY,
      true,
      "poor",
      "Add a backup passkey",
      null,
      "Continue without a backup",
    ],
    ["on a key, not offered", ON_KEY, false, "poor", "Fund account", null, null],
  ])("%s", (_, passkey, offered, level, primary, addRow, secondary) => {
    const onAdd = vi.fn()
    const onContinue = vi.fn()
    act(() =>
      root.render(
        <PasskeyReadyStep
          passkey={passkey}
          offered={offered}
          busy={false}
          continueLabel="Fund account"
          onAdd={onAdd}
          onContinue={onContinue}
        />,
      ),
    )
    expect(
      host.querySelector("[data-testid=signup-passkey-ready]")?.getAttribute("data-level"),
    ).toBe(level)
    const lead = host.querySelector<HTMLButtonElement>(
      offered && level === "poor"
        ? "[data-testid=signup-ready-backup]"
        : "[data-testid=signup-ready-continue]",
    )
    expect(lead?.textContent).toContain(primary)
    expect(text("signup-ready-add")).toBe(addRow)
    expect(
      offered && level === "poor"
        ? host.querySelectorAll("[data-testid=signup-ready-continue]")[0]?.textContent
        : null,
    ).toBe(secondary)
    act(() => lead!.click())
    expect(offered && level === "poor" ? onAdd : onContinue).toHaveBeenCalled()
  })
})
