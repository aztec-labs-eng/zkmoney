/**
 * The wait on a connected wallet's prompt: when a sheet calls it stalled, and how the page's one
 * request refuses a second while the wallet holds the first.
 */
import { act } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createRoot, type Root } from "react-dom/client"
import {
  createWalletPrompt,
  useWalletPromptStall,
  WALLET_PROMPT_STALL_MS,
  WalletPromptOpenError,
  type WalletPrompt,
} from "../../src/session/walletPrompt"

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.useRealTimers()
})

describe("useWalletPromptStall", () => {
  function Probe({ waiting }: { waiting: boolean }) {
    return <span>{useWalletPromptStall(waiting) ? "stalled" : "waiting"}</span>
  }
  const show = (waiting: boolean) => act(async () => root.render(<Probe waiting={waiting} />))
  const pass = (ms: number) => act(async () => vi.advanceTimersByTime(ms))

  it("flips once the wait held for the stall window, and resets when the wait ends", async () => {
    vi.useFakeTimers()
    await show(true)
    await pass(WALLET_PROMPT_STALL_MS - 1)
    expect(container.textContent).toBe("waiting")
    await pass(1)
    expect(container.textContent).toBe("stalled")
    await show(false)
    expect(container.textContent).toBe("waiting")
    // A new wait runs its own clock from the start.
    await show(true)
    await pass(WALLET_PROMPT_STALL_MS - 1)
    expect(container.textContent).toBe("waiting")
    await pass(1)
    expect(container.textContent).toBe("stalled")
  })
})

describe("the page's wallet request", () => {
  let prompt: WalletPrompt
  beforeEach(() => void (prompt = createWalletPrompt()))
  const open = () => prompt.request.get() !== undefined

  it("refuses a second request while the first is open, and allows one once it settles", () => {
    const first = prompt.begin()
    expect(open()).toBe(true)
    expect(() => prompt.begin()).toThrow(WalletPromptOpenError)
    prompt.settle(first)
    expect(open()).toBe(false)
    prompt.begin()
    expect(open()).toBe(true)
  })

  it("marks a cancelled request abandoned until the wallet answers, and refuses a new one", () => {
    const token = prompt.begin()
    expect(prompt.cancelled(token)).toBe(false)
    expect(prompt.openElsewhere()).toBeUndefined()
    prompt.cancel()
    expect(prompt.cancelled(token)).toBe(true)
    expect(open()).toBe(true)
    expect(prompt.openElsewhere()).toBeDefined()
    expect(() => prompt.begin()).toThrow(WalletPromptOpenError)
    prompt.settle(token)
    expect(open()).toBe(false)
    expect(prompt.openElsewhere()).toBeUndefined()
    expect(prompt.cancelled(token)).toBe(false)
  })

  it("ignores a settle for a request it never issued", () => {
    const token = prompt.begin()
    prompt.settle(token + 1)
    prompt.settle(undefined)
    expect(open()).toBe(true)
  })
})
