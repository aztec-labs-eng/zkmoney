// @vitest-environment jsdom
/**
 * The page a wallet sign-in returns to: signing-in state at once, the shell mounted as a joined user
 * once the session is open, and every other answer named with its way on.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({ openWalletEnter: vi.fn() }))
vi.mock("../src/registration/handoff", () => ({ openWalletEnter: h.openWalletEnter }))

import { isJoined } from "../src/mocks"
import { beginWalletSignIn, type WalletSessionProof } from "../src/registration/walletSignIn"
import { WalletSignInGate } from "../src/screens/WalletSignIn"

let container: HTMLDivElement
let root: Root
const onDone = vi.fn()
const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)))
const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const buttonNamed = (label: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent === label)!

const proofFor = (state: string): WalletSessionProof => ({
  address: "0xE0A0000000000000000000000000000000000001",
  state,
  timestamp: 1_700_000_000,
  signature: `0x${"ab".repeat(65)}`,
})

async function mount(proof: WalletSessionProof) {
  await act(async () => root.render(<WalletSignInGate proof={proof} onDone={onDone} />))
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  onDone.mockClear()
  h.openWalletEnter.mockClear()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

describe("WalletSignInGate", () => {
  it("shows the signing-in state while the exchange is held, then mounts the shell joined", async () => {
    let answer!: (res: Response) => void
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((r) => (answer = r))),
    )
    await mount(proofFor(beginWalletSignIn()))
    expect(container.textContent).toContain("Signing you in")
    expect(onDone).not.toHaveBeenCalled()
    expect(isJoined()).toBe(false)
    await act(async () => answer(new Response("{}", { status: 200 })))
    await flush()
    expect(isJoined()).toBe(true)
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it("a key with no reservation is told so, and continues to the landing page", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 404 })),
    )
    await mount(proofFor(beginWalletSignIn()))
    await flush()
    expect(byTestId("wallet-signin-unknown-account")).not.toBeNull()
    expect(isJoined()).toBe(false)
    await act(async () => buttonNamed("Choose your tag").click())
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it("a return this tab did not ask for offers a new sign-in, or the landing page", async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)
    await mount(proofFor("YW5vdGhlci1pbnRlbnQtc3RhdGU"))
    await flush()
    expect(byTestId("wallet-signin-refused")).not.toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
    await act(async () => buttonNamed("Sign in").click())
    expect(h.openWalletEnter).toHaveBeenCalledTimes(1)
    await act(async () => buttonNamed("Not now").click())
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(isJoined()).toBe(false)
  })

  it("a request that did not answer offers a retry that posts the same proof", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)
    const proof = proofFor(beginWalletSignIn())
    await mount(proof)
    await flush()
    expect(byTestId("wallet-signin-failed")).not.toBeNull()
    await act(async () => buttonNamed("Try again").click())
    await flush()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual(proof)
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(isJoined()).toBe(true)
  })
})
