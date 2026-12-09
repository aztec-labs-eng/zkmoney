// The backup picker after a failed add: the failure's words show on the step, and Add tries again.
import { act } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { BackupPickStep } from "../../../src/ui/onboarding/steps/SignupBackup/BackupPickStep/BackupPickStep"
import { closeTestSession, pageRoot } from "../../support/page"
import { openTestSession } from "../../support/session"

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  openTestSession()
  host = document.createElement("div")
  document.body.append(host)
  root = pageRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  closeTestSession()
})

const step = (error: string | undefined, onAdd = vi.fn()) => (
  <BackupPickStep
    root={{ securityKey: false, deviceBound: false }}
    tag="alice"
    refused={undefined}
    error={error}
    busy={false}
    onAdd={onAdd}
    onBack={vi.fn()}
    onChooseAgain={vi.fn()}
  />
)

it("shows why the last add failed, and Add tries again", () => {
  const onAdd = vi.fn()
  act(() => root.render(step(undefined, onAdd)))
  expect(host.querySelector("[data-testid=signup-backup-error]")).toBeNull()

  const failed = "the add failed"
  act(() => root.render(step(failed, onAdd)))
  const shown = host.querySelector("[data-testid=signup-backup-error]")
  expect(shown?.textContent).toBe(failed)
  expect(shown?.getAttribute("role")).toBe("alert")
  act(() => host.querySelector<HTMLButtonElement>("[data-testid=signup-backup-add]")!.click())
  expect(onAdd).toHaveBeenCalledOnce()
})
