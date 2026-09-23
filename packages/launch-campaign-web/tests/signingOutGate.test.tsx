// @vitest-environment jsdom
/**
 * The page a wallet sign-out lands on: a visible, neutral state at once, the shell held back until
 * the server confirmed, a retry sheet when it did not, and a way past it that restores nothing.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { isJoined, setJoined } from "../src/mocks"
import {
  hasCurrentCampaignSession,
  rememberCampaignSession,
} from "../src/registration/campaignSession"
import { SigningOutGate } from "../src/screens/SigningOut"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
const onDone = vi.fn()
const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)))
const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const buttonNamed = (label: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent === label)!

async function mount(timeoutMs?: number) {
  await act(async () => root.render(<SigningOutGate onDone={onDone} timeoutMs={timeoutMs} />))
}

beforeEach(() => {
  localStorage.clear()
  onDone.mockClear()
  window.history.replaceState(null, "", "/?signedout=1")
  setJoined(true)
  rememberCampaignSession()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe("SigningOutGate", () => {
  it("paints the signing-out state at once while the request is held, and nothing else", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => {})),
    )
    await mount()
    expect(byTestId("signing-out")).not.toBeNull()
    expect(container.textContent).toContain("Signing you out")
    expect(byTestId("sign-out-failed")).toBeNull()
    expect(onDone).not.toHaveBeenCalled()
    // The local state is already gone: no user-bearing screen can follow.
    expect(isJoined()).toBe(false)
    expect(hasCurrentCampaignSession()).toBe(false)
  })

  it("hands over to the shell once the server confirmed", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 200 })),
    )
    await mount()
    await flush()
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(window.location.search).toBe("")
  })

  it("a request that never answers becomes the retry sheet at the deadline, then a retry that answers hands over", async () => {
    vi.useFakeTimers()
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_, reject) =>
            init.signal?.addEventListener("abort", () =>
              reject(new DOMException("aborted", "AbortError")),
            ),
          ),
      )
      .mockResolvedValueOnce(new Response("{}", { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)
    await mount(3_000)
    await act(async () => vi.advanceTimersByTimeAsync(2_999))
    expect(byTestId("signing-out")).not.toBeNull()
    await act(async () => vi.advanceTimersByTimeAsync(1))
    expect(byTestId("sign-out-failed")).not.toBeNull()
    expect(onDone).not.toHaveBeenCalled()
    expect(window.location.search).toBe("?signedout=1")

    await act(async () => buttonNamed("Try again").click())
    await act(async () => vi.advanceTimersByTimeAsync(0))
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(window.location.search).toBe("")
  })

  it("a refused sign-out holds the retry sheet; the shell never mounts on its own", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("down", { status: 503 })),
    )
    await mount()
    await flush()
    expect(byTestId("sign-out-failed")).not.toBeNull()
    expect(onDone).not.toHaveBeenCalled()
  })

  it("continuing past a failure mounts the shell with nothing to restore", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("down", { status: 503 })),
    )
    await mount()
    await flush()
    await act(async () => buttonNamed("Continue anyway").click())
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(isJoined()).toBe(false)
    expect(hasCurrentCampaignSession()).toBe(false)
    expect(window.location.search).toBe("")
  })
})
