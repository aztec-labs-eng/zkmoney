// Guard: Activity's notice for old-version withdrawals that didn't read, and its Try again.
import { act } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import copy from "@obsidion/wallet-features/activity/OldVersionWithdrawalsNotice/OldVersionWithdrawalsNotice.copy"
import { OldVersionWithdrawalsNotice } from "../../../src/ui/activity/OldVersionWithdrawalsNotice/OldVersionWithdrawalsNotice"
import { pageRoot } from "../../support/page"

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = pageRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

describe("OldVersionWithdrawalsNotice", () => {
  it("says the withdrawals can't be loaded, and Try again reads them again", async () => {
    const retry = vi.fn()
    await act(async () => root.render(<OldVersionWithdrawalsNotice retry={retry} />))
    const notice = container.querySelector('[data-testid="old-version-withdrawals-unavailable"]')
    expect(notice?.textContent).toContain(copy.unavailable)
    expect(notice?.querySelector("button")?.textContent).toBe(copy.tryAgain)
    await act(async () => notice!.querySelector("button")!.click())
    expect(retry).toHaveBeenCalledOnce()
  })
})
