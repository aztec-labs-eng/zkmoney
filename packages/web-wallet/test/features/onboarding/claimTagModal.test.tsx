// The claim modal's button: a failed claim that no retry can pass offers its way on instead.
import { act } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ClaimTagModal } from "../../../src/ui/onboarding/steps/ClaimTagModal"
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

describe("ClaimTagModal", () => {
  it("runs the way on in place of a claim that can't pass", () => {
    const onClaim = vi.fn()
    const leave = vi.fn()
    act(() =>
      root.render(
        <ClaimTagModal
          handle="taga"
          busy={false}
          error="spent"
          onClaim={onClaim}
          onCancel={vi.fn()}
          onClose={vi.fn()}
          instead={{ title: "leave", onClick: leave }}
        />,
      ),
    )
    const button = [...host.querySelectorAll("button")].find((b) => b.textContent === "leave")
    act(() => button!.click())

    expect(leave).toHaveBeenCalledTimes(1)
    expect(onClaim).not.toHaveBeenCalled()
  })
})
