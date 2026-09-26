// @vitest-environment jsdom
//
// A wallet sign-out lands on `/?signedout=1`. The page shows its progress while the campaign session
// ends, and the shell mounts only after, on local state already cleared.
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { isJoined, setJoined } from "../src/mocks"
import { mountApp } from "../src/mountApp"
import {
  hasCurrentCampaignSession,
  rememberCampaignSession,
} from "../src/registration/campaignSession"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

/** Stands in for the shell: records what it could read of the session as it mounts. */
const mounts: { joined: boolean; session: boolean }[] = []
function Shell() {
  mounts.push({ joined: isJoined(), session: hasCurrentCampaignSession() })
  return <div data-testid="shell">alice.zk.money</div>
}

/** A sign-out request held open until the test answers it, or until the deadline aborts it. */
function heldSignOut() {
  let answer: (res: Response) => void = () => {}
  const fetchMock = vi.fn(
    (_input: unknown, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        answer = resolve
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        )
      }),
  )
  vi.stubGlobal("fetch", fetchMock)
  return { fetchMock, answer: (res: Response) => answer(res) }
}

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  localStorage.clear()
  mounts.length = 0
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
  window.history.replaceState(null, "", "/")
})

const signingOut = () => container.querySelector('[data-testid="signing-out"]')
const shell = () => container.querySelector('[data-testid="shell"]')

describe("arriving from a wallet sign-out", () => {
  it("shows its progress while the request is pending, then mounts the shell signed out", async () => {
    window.history.replaceState(null, "", "/?signedout=1")
    const { fetchMock, answer } = heldSignOut()

    let mounted!: Promise<void>
    await act(async () => {
      mounted = mountApp(root, <Shell />)
    })

    expect(fetchMock).toHaveBeenCalledOnce()
    expect(signingOut()?.textContent).toContain("Signing you out")
    expect(shell()).toBeNull()
    expect(container.textContent).not.toContain("alice")
    // Cleared before the first paint, whatever the server says.
    expect(isJoined()).toBe(false)
    expect(hasCurrentCampaignSession()).toBe(false)

    await act(async () => {
      answer(new Response("{}", { status: 200 }))
      await mounted
    })

    expect(signingOut()).toBeNull()
    expect(shell()).not.toBeNull()
    expect(mounts[0]).toEqual({ joined: false, session: false })
    expect(window.location.search).toBe("")
  })

  it("a request that never answers mounts the shell signed out at the deadline, marker kept", async () => {
    vi.useFakeTimers()
    window.history.replaceState(null, "", "/?signedout=1")
    heldSignOut()

    let mounted!: Promise<void>
    await act(async () => {
      mounted = mountApp(root, <Shell />, 8_000)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(7_999)
    })
    expect(signingOut()).not.toBeNull()
    expect(shell()).toBeNull()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
      await mounted
    })

    expect(signingOut()).toBeNull()
    expect(mounts).toEqual([{ joined: false, session: false }])
    // A reload asks the server again.
    expect(window.location.search).toBe("?signedout=1")
  })

  it("an ordinary visit mounts the shell at once and asks nothing", async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)

    await act(async () => {
      await mountApp(root, <Shell />)
    })

    expect(fetchMock).not.toHaveBeenCalled()
    expect(signingOut()).toBeNull()
    expect(mounts).toEqual([{ joined: true, session: true }])
  })
})
