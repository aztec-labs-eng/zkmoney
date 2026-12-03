// The passkey-ready card's ways on: every level goes on to the wallet, and the backup row's Add
// starts the backup.
import { act } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { PasskeyReadyStep } from "../../../src/ui/onboarding/steps/SignupBackup/PasskeyReadyStep/PasskeyReadyStep"
import { uiRoot } from "../../support/uiRoot"

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement("div")
  document.body.append(host)
  root = uiRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const SYNCED = { securityKey: false, deviceBound: false }
const ON_KEY = { securityKey: true, deviceBound: true }

describe("PasskeyReadyStep", () => {
  it.each([
    ["synced", SYNCED, "good"],
    ["on a key", ON_KEY, "poor"],
  ] as const)("%s", (_, passkey, level) => {
    const onAdd = vi.fn()
    const onContinue = vi.fn()
    act(() =>
      root.render(
        <PasskeyReadyStep
          passkey={passkey}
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
    act(() => host.querySelector<HTMLButtonElement>("[data-testid=signup-ready-continue]")!.click())
    expect(onContinue).toHaveBeenCalledTimes(1)
    act(() => host.querySelector<HTMLButtonElement>("[data-testid=signup-ready-backup]")!.click())
    expect(onAdd).toHaveBeenCalledTimes(1)
  })
})
