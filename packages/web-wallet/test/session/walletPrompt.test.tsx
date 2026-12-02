/** The wallet prompt's stall: each wait on a mounted sheet counts its own 30 s on the page's clock. */
import { act } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { closeTestSession, pageRoot } from "../support/page"
import { openTestSession } from "../support/session"
import { useWalletPromptStall } from "../../src/session/walletPrompt"

function Probe({ waiting }: { waiting: boolean }) {
  return <span data-stalled={useWalletPromptStall(waiting)} />
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] })
  openTestSession()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = pageRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  closeTestSession()
  vi.useRealTimers()
})

const wait = (waiting: boolean) => act(async () => root.render(<Probe waiting={waiting} />))
const pass = (ms: number) => act(async () => vi.advanceTimersByTime(ms))
const stalled = () => container.querySelector("span")!.dataset.stalled

it("starts a second wait's 30 s over, after the first wait stalled", async () => {
  await wait(true)
  await pass(31_000)
  expect(stalled()).toBe("true")
  await wait(false)
  expect(stalled()).toBe("false")
  await wait(true)
  expect(stalled()).toBe("false")
  await pass(30_000)
  expect(stalled()).toBe("false")
  await pass(1_000)
  expect(stalled()).toBe("true")
})
