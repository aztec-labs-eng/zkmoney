// @vitest-environment jsdom
/**
 * The gate the shell mounts behind when the URL says the wallet sent someone: the session it asks
 * to end or open is settled first, nothing of a user paints meanwhile, a failure holds the shell
 * with a retry, and a navigation the wallet did not send only asks.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { isJoined, setJoined } from "../src/mocks"
import {
  hasCurrentCampaignSession,
  rememberCampaignSession,
} from "../src/registration/campaignSession"
import { arrivedFromWallet } from "../src/registration/handoff"
import { readWalletArrival, WalletArrival } from "../src/WalletArrival"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const WALLET = "https://wallet.test.invalid"
const ADDRESS = "0xE0A0000000000000000000000000000000000001"
const SIGNATURE = `0x${"ab".repeat(65)}`
const MESSAGE = `launch.test.invalid wants you to sign in with your Ethereum account:\n${ADDRESS}\n\nReserve a zk.money name.\n\nURI: https://launch.test.invalid\nVersion: 1\nChain ID: 1\nNonce: n1\nIssued At: 2026-09-22T00:00:00.000Z`
const signInFragment = () =>
  `#${new URLSearchParams({
    "wallet-signin": "1",
    "address": ADDRESS,
    "message": MESSAGE,
    "signature": SIGNATURE,
  })}`

let container: HTMLDivElement
let root: Root
const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)))

/** The shell, as the gate's child: it paints the user it finds joined, as the real one does. */
const Shell = () => (
  <div data-testid="shell">{isJoined() ? "@demo.zk.money is held" : "landing"}</div>
)
const shell = () => container.querySelector('[data-testid="shell"]')
const sheet = () => container.querySelector<HTMLElement>('[data-testid="wallet-arrival"]')
const button = (label: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent === label)!
const click = async (label: string) => {
  await act(async () => button(label).click())
  await flush()
}

async function mount(fromWallet: boolean) {
  await act(async () => {
    root.render(
      <WalletArrival arrival={readWalletArrival()} fromWallet={fromWallet}>
        <Shell />
      </WalletArrival>,
    )
  })
  await flush()
}

/** A signed-in campaign: the joined flag, the session marker, and a cookie the server honours. */
const signedIn = () => {
  rememberCampaignSession()
  setJoined(true)
}
const answer = (status: number) => async () => new Response("{}", { status })
/** A backend whose sign-out (or verify) answers per `answers`, in order; get-session knows alice. */
const backend = (...answers: Array<() => Promise<Response>>) =>
  vi.fn(async (url: string) =>
    url.endsWith("/get-session")
      ? new Response(JSON.stringify({ user: { id: "u1", handle: "alice", image: null } }))
      : answers.shift()!(),
  )

beforeEach(() => {
  localStorage.clear()
  vi.stubEnv("VITE_WALLET_URL", WALLET)
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe("who sent the navigation", () => {
  it("is the wallet only when the referrer names its origin", () => {
    expect(arrivedFromWallet(`${WALLET}/`)).toBe(true)
    expect(arrivedFromWallet(`${WALLET}/enter?x=1`)).toBe(true)
    expect(arrivedFromWallet("https://evil.invalid/")).toBe(false)
    expect(arrivedFromWallet("https://wallet.test.invalid.evil.invalid/")).toBe(false)
    expect(arrivedFromWallet("")).toBe(false)
    expect(arrivedFromWallet("not a url")).toBe(false)
  })

  it("reads the sign-in proof before the signed-out marker, and nothing from a plain visit", () => {
    window.history.replaceState(null, "", "/?invite=abc")
    expect(readWalletArrival()).toBeNull()
    window.history.replaceState(null, "", "/?signedout=1")
    expect(readWalletArrival()).toEqual({ kind: "signed-out" })
    window.history.replaceState(null, "", `/?signedout=1${signInFragment()}`)
    expect(readWalletArrival()).toMatchObject({ kind: "sign-in", proof: { address: ADDRESS } })
  })
})

describe("signing out on the wallet's behalf", () => {
  beforeEach(() => window.history.replaceState(null, "", "/?signedout=1"))

  it("holds the shell on a nameless splash while the request pends, then mounts it signed out", async () => {
    let answerSignOut!: (res: Response) => void
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => (answerSignOut = resolve)))
    vi.stubGlobal("fetch", fetchMock)
    signedIn()

    await mount(true)
    expect(fetchMock).toHaveBeenCalledWith("/api/auth/sign-out", expect.anything())
    expect(shell()).toBeNull()
    expect(container.textContent).not.toContain("@demo")
    expect(container.querySelector(".lcw-spinner, svg")).not.toBeNull()
    expect(sheet()).toBeNull()

    await act(async () => answerSignOut(new Response("{}", { status: 200 })))
    await flush()
    expect(shell()?.textContent).toBe("landing")
    expect(window.location.search).toBe("")
  })

  it("a failed sign-out keeps the shell out and offers the retry, which lands it", async () => {
    const fetchMock = backend(answer(503), answer(200))
    vi.stubGlobal("fetch", fetchMock)
    signedIn()

    await mount(true)
    expect(shell()).toBeNull()
    expect(sheet()?.dataset.phase).toBe("failed")
    expect(container.textContent).toContain("Couldn't sign you out")
    // The marker stays until the sign-out lands, so a reload asks for it again.
    expect(window.location.search).toBe("?signedout=1")
    // Nothing restores the old session on this device meanwhile.
    expect(hasCurrentCampaignSession()).toBe(false)

    await click("Try again")
    expect(fetchMock.mock.calls.filter(([url]) => url === "/api/auth/sign-out")).toHaveLength(2)
    expect(shell()?.textContent).toBe("landing")
    expect(window.location.search).toBe("")
  })

  it("a navigation the wallet did not send only asks, and declining keeps the session", async () => {
    const fetchMock = backend(answer(200))
    vi.stubGlobal("fetch", fetchMock)
    signedIn()

    await mount(false)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(shell()).toBeNull()
    expect(sheet()?.dataset.phase).toBe("confirm")
    expect(container.textContent).toContain("Sign out of the waitlist?")

    await click("Not now")
    expect(fetchMock).not.toHaveBeenCalled()
    expect(hasCurrentCampaignSession()).toBe(true)
    expect(isJoined()).toBe(true)
    expect(shell()?.textContent).toContain("@demo")
    expect(window.location.search).toBe("")
  })

  it("a navigation the wallet did not send signs out once the user says so", async () => {
    const fetchMock = backend(answer(200))
    vi.stubGlobal("fetch", fetchMock)
    signedIn()

    await mount(false)
    await click("Sign out")
    expect(fetchMock).toHaveBeenCalledWith("/api/auth/sign-out", expect.anything())
    expect(hasCurrentCampaignSession()).toBe(false)
    expect(shell()?.textContent).toBe("landing")
  })
})

describe("signing in with the wallet's proof", () => {
  beforeEach(() => window.history.replaceState(null, "", `/${signInFragment()}`))

  it("verifies the proof before the shell mounts, which then finds the session", async () => {
    const fetchMock = backend(answer(200))
    vi.stubGlobal("fetch", fetchMock)

    await mount(true)
    expect(fetchMock).toHaveBeenCalledWith("/api/auth/siwe/verify", expect.anything())
    expect(hasCurrentCampaignSession()).toBe(true)
    expect(shell()?.textContent).toContain("@demo")
  })

  it("an expired proof sends the user back to the wallet's sign-in", async () => {
    const fetchMock = backend(answer(401))
    vi.stubGlobal("fetch", fetchMock)
    const assign = vi.fn()
    const real = window.location
    Object.defineProperty(window, "location", { configurable: true, value: { ...real, assign } })
    try {
      await mount(true)
      expect(shell()).toBeNull()
      expect(sheet()?.dataset.phase).toBe("failed")
      expect(container.textContent).toContain("expired")
      await click("Sign in")
      expect(assign).toHaveBeenCalledWith(`${WALLET}/enter`)
    } finally {
      Object.defineProperty(window, "location", { configurable: true, value: real })
    }
    expect(hasCurrentCampaignSession()).toBe(false)
  })

  it("a failed verify offers the retry, which lands it", async () => {
    const fetchMock = backend(answer(503), answer(200))
    vi.stubGlobal("fetch", fetchMock)

    await mount(true)
    expect(sheet()?.dataset.phase).toBe("failed")
    expect(container.textContent).toContain("Couldn't sign you in")
    await click("Try again")
    expect(fetchMock.mock.calls.filter(([url]) => url === "/api/auth/siwe/verify")).toHaveLength(2)
    expect(shell()?.textContent).toContain("@demo")
  })

  it("a proof the wallet did not send is not verified unasked", async () => {
    const fetchMock = backend(answer(200))
    vi.stubGlobal("fetch", fetchMock)

    await mount(false)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(sheet()?.dataset.phase).toBe("confirm")
    expect(container.textContent).toContain("Sign in to the waitlist?")
    await click("Not now")
    expect(fetchMock).not.toHaveBeenCalled()
    expect(hasCurrentCampaignSession()).toBe(false)
    expect(shell()?.textContent).toBe("landing")
  })
})
