/**
 * A registration surface with no Check pill has nothing to nudge a chain read that gave up. This
 * hook is that nudge: while the surface reports a read still unknown, it calls the retry on a slow
 * cadence, a bounded number of times.
 */
import { act, useCallback, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { CHAIN_READ_RETRIES, CHAIN_READ_RETRY_MS, useChainReadRetry } = await import(
  "../src/features/onboarding/registrationTerms"
)

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let container: HTMLDivElement
let root: Root

/** Renders the retry count into the DOM, driven by a pending flag the test owns. */
function Probe({ pending }: { pending: boolean }) {
  const [key, setKey] = useState(0)
  const retry = useCallback(() => setKey((n) => n + 1), [])
  useChainReadRetry(pending, retry)
  return <span data-testid="key">{key}</span>
}
const mount = (pending: boolean) =>
  act(() => {
    root.render(<Probe pending={pending} />)
  })

const key = () => Number(container.querySelector('[data-testid="key"]')!.textContent)
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

beforeEach(() => {
  vi.useFakeTimers()
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.useRealTimers()
})

describe("useChainReadRetry", () => {
  it("retries while a read is still unknown, and stops at its bound", async () => {
    await mount(true)
    expect(key()).toBe(0)

    await wait(CHAIN_READ_RETRY_MS)
    expect(key()).toBe(1)

    // Bounded: a deployment that never answers is not retried forever.
    for (let tick = 0; tick < CHAIN_READ_RETRIES + 3; tick++) await wait(CHAIN_READ_RETRY_MS)
    expect(key()).toBe(CHAIN_READ_RETRIES)
  })

  it("does nothing while nothing is pending", async () => {
    await mount(false)
    for (let tick = 0; tick < 3; tick++) await wait(CHAIN_READ_RETRY_MS)
    expect(key()).toBe(0)
  })

  it("starts once a read becomes unknown and stops once it lands", async () => {
    await mount(false)
    await mount(true)
    await wait(CHAIN_READ_RETRY_MS)
    expect(key()).toBe(1)

    await mount(false)
    for (let tick = 0; tick < 3; tick++) await wait(CHAIN_READ_RETRY_MS)
    expect(key()).toBe(1)
  })

  it("gives a read that falls back to unknown its full budget again", async () => {
    await mount(true)
    for (let tick = 0; tick < CHAIN_READ_RETRIES + 3; tick++) await wait(CHAIN_READ_RETRY_MS)
    expect(key()).toBe(CHAIN_READ_RETRIES)

    // A new record, or a figure this deployment answered and a later one did not.
    await mount(false)
    await mount(true)
    for (let tick = 0; tick < CHAIN_READ_RETRIES + 3; tick++) await wait(CHAIN_READ_RETRY_MS)
    expect(key()).toBe(CHAIN_READ_RETRIES * 2)
  })
})
