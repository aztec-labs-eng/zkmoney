/** Leaving an unfinished attempt reports it: cancelled when the screen goes, abandoned when the page goes. */
import { act } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { testAnalytics } from "../support/analytics"
import { uiRoot } from "../support/uiRoot"
import { useProvingOutcome } from "../../src/ui/parts/hooks"

const fireEvent = vi.spyOn(testAnalytics(), "fireEvent")

let outcome: ReturnType<typeof useProvingOutcome>
function Probe() {
  outcome = useProvingOutcome("send")
  return null
}

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  fireEvent.mockClear()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = uiRoot(container)
  await act(async () => root.render(<Probe />))
})

afterEach(() => container.remove())

it("reports an unfinished attempt as cancelled when the screen goes", async () => {
  outcome.start("proving")
  await act(async () => root.unmount())
  expect(fireEvent.mock.calls).toEqual([["proving_cancelled", { flow: "send", stage: "proving" }]])
})

it("reports an unfinished attempt as abandoned when the page goes, and nothing more after", async () => {
  outcome.start("signing")
  window.dispatchEvent(new Event("pagehide"))
  await act(async () => root.unmount())
  expect(fireEvent.mock.calls).toEqual([["proving_abandoned", { flow: "send", stage: "signing" }]])
})
