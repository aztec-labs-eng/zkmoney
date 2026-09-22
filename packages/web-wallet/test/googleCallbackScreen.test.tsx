import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { GoogleCallbackScreen } from "../src/features/paylink/googleAuth"

const RESULT = "obsidion-google-callback"
const ALIVE = "obsidion-google-callback-alive"
let container: HTMLDivElement
let root: Root
let closeSpy: ReturnType<typeof vi.spyOn>
const relayKeys = () => Object.keys(localStorage).filter((k) => k.startsWith(RESULT))
const arrive = (fragment: string) => {
  window.history.replaceState(null, "", `/auth/google/callback#${fragment}`)
}
const taken = (state: string) => {
  localStorage.removeItem(`${RESULT}:${state}`)
  window.dispatchEvent(new StorageEvent("storage", { key: `${RESULT}:${state}`, newValue: null }))
}

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  closeSpy = vi.spyOn(window, "close").mockImplementation(() => {})
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
  localStorage.clear()
})
const render = () => act(() => root.render(<GoogleCallbackScreen />))

it("publishes the token, beats while it waits, then stops and clears once the opener took it", async () => {
  arrive("id_token=tok&state=s1")
  await render()
  expect(JSON.parse(localStorage.getItem(`${RESULT}:s1`)!)).toMatchObject({
    idToken: "tok",
    state: "s1",
  })
  const firstBeat = localStorage.getItem(`${ALIVE}:s1`)
  expect(firstBeat).not.toBeNull()
  await act(async () => vi.advanceTimersByTime(400))
  expect(localStorage.getItem(`${ALIVE}:s1`)).not.toBe(firstBeat)
  expect(closeSpy).toHaveBeenCalled()
  expect(container.textContent).toContain("Sign-in complete")

  await act(async () => taken("s1"))
  expect(relayKeys()).toEqual([])
  await act(async () => vi.advanceTimersByTime(2_000))
  expect(relayKeys()).toEqual([])
})

// React's dev double effect, or a remount above the route, must not republish a consumed token.
it("a remount after the opener took the result republishes nothing", async () => {
  arrive("id_token=tok&state=s2")
  await render()
  await act(async () => taken("s2"))
  act(() => root.unmount())
  root = createRoot(container)
  await render()
  await act(async () => vi.advanceTimersByTime(1_000))
  expect(relayKeys()).toEqual([])
  expect(closeSpy).toHaveBeenCalled()
})

it("a remount while the result still waits keeps beating without rewriting it", async () => {
  arrive("id_token=tok&state=s3")
  await render()
  const written = localStorage.getItem(`${RESULT}:s3`)
  act(() => root.unmount())
  root = createRoot(container)
  await render()
  expect(localStorage.getItem(`${RESULT}:s3`)).toBe(written)
  const beat = localStorage.getItem(`${ALIVE}:s3`)
  await act(async () => vi.advanceTimersByTime(400))
  expect(localStorage.getItem(`${ALIVE}:s3`)).not.toBe(beat)
})

it("a beat that finds the result gone stops and clears without waiting for the event", async () => {
  arrive("id_token=tok&state=s5")
  await render()
  localStorage.removeItem(`${RESULT}:s5`)
  await act(async () => vi.advanceTimersByTime(400))
  expect(relayKeys()).toEqual([])
  await act(async () => vi.advanceTimersByTime(1_000))
  expect(relayKeys()).toEqual([])
})

it("relays a provider error and reports a missing state without touching storage", async () => {
  arrive("error=access_denied&state=s4")
  await render()
  expect(JSON.parse(localStorage.getItem(`${RESULT}:s4`)!)).toMatchObject({
    error: "access_denied",
  })
  act(() => root.unmount())
  localStorage.clear()
  root = createRoot(container)
  arrive("id_token=tok")
  await render()
  expect(container.textContent).toContain("Sign-in state is missing")
  expect(relayKeys()).toEqual([])
})
