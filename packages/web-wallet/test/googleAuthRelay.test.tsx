import { afterEach, beforeEach, expect, it, vi } from "vitest"
import {
  GoogleSignInCancelledError,
  signInWithGoogleIdToken,
} from "../src/features/paylink/googleAuth"

const opened: string[] = []
const popups: { close: ReturnType<typeof vi.fn>; closed: boolean }[] = []
beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  opened.length = 0
  popups.length = 0
  vi.spyOn(window, "open").mockImplementation((url) => {
    opened.push(String(url))
    const popup = { close: vi.fn(), closed: false }
    popups.push(popup)
    return popup as unknown as Window
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  localStorage.clear()
  delete (window as { crossOriginIsolated?: boolean }).crossOriginIsolated
})
const stateAt = (i: number) => new URL(opened[i]!).searchParams.get("state")!
const relayKeys = () => Object.keys(localStorage).filter((k) => k.startsWith("obsidion-google-"))
function deliver(state: string, token: string) {
  const key = `obsidion-google-callback:${state}`
  localStorage.setItem(key, JSON.stringify({ state, idToken: token, createdAt: Date.now() }))
  window.dispatchEvent(new StorageEvent("storage", { key }))
}
async function settledState(promise: Promise<unknown>): Promise<"pending" | "settled"> {
  let state: "pending" | "settled" = "pending"
  promise.then(
    () => (state = "settled"),
    () => (state = "settled"),
  )
  await vi.advanceTimersByTimeAsync(0)
  return state
}

it("resolves with the callback token and leaves no relay state or timers behind", async () => {
  const pending = signInWithGoogleIdToken("1", "client")
  deliver(stateAt(0), "token")
  await expect(pending).resolves.toBe("token")
  await vi.advanceTimersByTimeAsync(0)
  expect(relayKeys()).toEqual([])
  expect(vi.getTimerCount()).toBe(0)
  expect(popups[0]!.close).toHaveBeenCalledOnce()
})

it("Cancel ends the attempt and drops its listeners, timers, relay state and popup", async () => {
  const removed = vi.spyOn(window, "removeEventListener")
  const abort = new AbortController()
  const pending = signInWithGoogleIdToken("1", "client", undefined, abort.signal)
  localStorage.setItem(`obsidion-google-callback-alive:${stateAt(0)}`, String(Date.now()))
  const cancelled = expect(pending).rejects.toBeInstanceOf(GoogleSignInCancelledError)
  abort.abort()
  await cancelled
  await vi.advanceTimersByTimeAsync(0)
  expect(removed).toHaveBeenCalledWith("storage", expect.any(Function))
  expect(vi.getTimerCount()).toBe(0)
  expect(relayKeys()).toEqual([])
  expect(popups[0]!.close).toHaveBeenCalledOnce()
})

it("a late callback for a cancelled attempt is left alone and never revives it", async () => {
  const abort = new AbortController()
  const pending = signInWithGoogleIdToken("1", "client", undefined, abort.signal)
  const cancelled = expect(pending).rejects.toThrow(/cancelled/)
  abort.abort()
  await cancelled
  deliver(stateAt(0), "late-token")
  await vi.advanceTimersByTimeAsync(1_000)
  expect(localStorage.getItem(`obsidion-google-callback:${stateAt(0)}`)).not.toBeNull()
  expect(vi.getTimerCount()).toBe(0)
})

it("aborts an abandoned attempt without consuming the replacement callback", async () => {
  const abort = new AbortController()
  const first = signInWithGoogleIdToken("1", "client", undefined, abort.signal)
  const cancelled = expect(first).rejects.toThrow(/cancelled/)
  abort.abort()
  await cancelled
  const second = signInWithGoogleIdToken("2", "client")
  deliver(stateAt(0), "late-token")
  expect(await settledState(second)).toBe("pending")
  deliver(stateAt(1), "replacement-token")
  await expect(second).resolves.toBe("replacement-token")
  await vi.advanceTimersByTimeAsync(0)
  expect(vi.getTimerCount()).toBe(0)
})

it("a popup closed on the provider page ends the attempt where the handle stays live", async () => {
  const pending = signInWithGoogleIdToken("1", "client")
  const closed = expect(pending).rejects.toBeInstanceOf(GoogleSignInCancelledError)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(await settledState(pending)).toBe("pending")
  popups[0]!.closed = true
  await vi.advanceTimersByTimeAsync(250)
  await closed
  expect(vi.getTimerCount()).toBe(0)
  expect(relayKeys()).toEqual([])
})

// Under the deployed COOP the browser detaches the handle at the first cross-origin navigation, so
// `closed` reads true for the whole sign-in and must not end it.
it("under cross-origin isolation the dead handle is not a closure signal", async () => {
  Object.defineProperty(window, "crossOriginIsolated", { value: true, configurable: true })
  const pending = signInWithGoogleIdToken("1", "client")
  popups[0]!.closed = true
  await vi.advanceTimersByTimeAsync(60_000)
  expect(await settledState(pending)).toBe("pending")
  deliver(stateAt(0), "token")
  await expect(pending).resolves.toBe("token")
  await vi.advanceTimersByTimeAsync(0)
  expect(vi.getTimerCount()).toBe(0)
})

it("times out as a failure, not a cancellation", async () => {
  Object.defineProperty(window, "crossOriginIsolated", { value: true, configurable: true })
  const pending = signInWithGoogleIdToken("1", "client")
  const timedOut = expect(pending).rejects.toThrow(/timed out/)
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  await timedOut
  await expect(pending).rejects.not.toBeInstanceOf(GoogleSignInCancelledError)
  expect(vi.getTimerCount()).toBe(0)
})

it("isolates concurrent attempts, including errors and cleanup", async () => {
  const first = signInWithGoogleIdToken("1", "client")
  const second = signInWithGoogleIdToken("2", "client")
  deliver(stateAt(1), "second-token")
  await expect(second).resolves.toBe("second-token")
  deliver(stateAt(0), "first-token")
  await expect(first).resolves.toBe("first-token")
  await vi.advanceTimersByTimeAsync(0)
  expect(vi.getTimerCount()).toBe(0)
})

it("cleans expired orphan callbacks without deleting a live attempt", async () => {
  const expired = "obsidion-google-callback:expired"
  const live = "obsidion-google-callback:live"
  localStorage.setItem(expired, JSON.stringify({ createdAt: Date.now() - 6 * 60_000 }))
  localStorage.setItem(live, JSON.stringify({ createdAt: Date.now() }))
  const abort = new AbortController()
  const pending = signInWithGoogleIdToken("1", "client", undefined, abort.signal)
  const cancelled = expect(pending).rejects.toThrow(/cancelled/)
  expect(localStorage.getItem(expired)).toBeNull()
  expect(localStorage.getItem(live)).not.toBeNull()
  abort.abort()
  await cancelled
})
