// The passkey-ready card's ways on: a synced passkey goes on, one on a single device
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
const has = (id: string) => host.querySelector(`[data-testid="${id}"]`) !== null

describe("PasskeyReadyStep", () => {
  it.each([
    ["synced, offered", SYNCED, true, "good", "signup-ready-continue", true, "continue"],
    ["synced, not offered", SYNCED, false, "good", "signup-ready-continue", false, "continue"],
    ["on a key, offered", ON_KEY, true, "poor", "signup-ready-backup", false, "add"],
    ["on a key, not offered", ON_KEY, false, "poor", "signup-ready-continue", false, "continue"],
  ] as const)("%s", (_, passkey, offered, level, primary, addRow, clicked) => {
    const onAdd = vi.fn()
    const onContinue = vi.fn()
    act(() =>
      root.render(
        <PasskeyReadyStep
          passkey={passkey}
          offered={offered}
          busy={false}
          continueLabel="next"
          onAdd={onAdd}
          onContinue={onContinue}
        />,
      ),
    )
    expect(
      host.querySelector("[data-testid=signup-passkey-ready]")?.getAttribute("data-level"),
    ).toBe(level)
    expect(has("signup-ready-add")).toBe(addRow)
    expect(has("signup-ready-continue")).toBe(true)
    act(() => host.querySelector<HTMLButtonElement>(`[data-testid=${primary}]`)!.click())
    expect(onAdd).toHaveBeenCalledTimes(clicked === "add" ? 1 : 0)
    expect(onContinue).toHaveBeenCalledTimes(clicked === "continue" ? 1 : 0)
  })
})
