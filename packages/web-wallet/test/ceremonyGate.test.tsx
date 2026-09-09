/**
 * The ceremony gate's contract: a phone passes at once; a laptop probes, holds in
 * "awaiting-action" until `proceed`, and refuses when the browser cannot reach a phone. Cancel
 * and unmount reject the waiter with a cancel, never an error.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { GateState } from "../src/features/identity/ceremonyGate"
import type { DevicePosture } from "@obsidion/passkey-web"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({
  probePhoneReach: vi.fn(async () => "unknown"),
  useLaptopRoute: vi.fn(),
}))
vi.mock("../src/platform/auth/useAuthenticator", () => ({
  getAuthService: () => ({
    probePhoneReach: h.probePhoneReach,
    useLaptopRoute: h.useLaptopRoute,
  }),
}))

const { useCeremonyGate, isGateCancelled } = await import("../src/features/identity/ceremonyGate")

type Handle = { gate: () => Promise<void>; state: GateState; cancel: () => void }
let handle: Handle
function Harness({ posture }: { posture: DevicePosture }) {
  handle = useCeremonyGate(() => posture)
  return <span>{handle.state.kind}</span>
}

let container: HTMLDivElement
let root: Root
const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)))
const mount = (posture: DevicePosture) =>
  act(async () => root.render(<Harness posture={posture} />))

beforeEach(() => {
  h.probePhoneReach.mockReset().mockResolvedValue("unknown")
  h.useLaptopRoute.mockReset()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("useCeremonyGate", () => {
  it("a phone passes without probing or changing state", async () => {
    await mount("phone")
    await act(async () => handle.gate())
    expect(h.probePhoneReach).not.toHaveBeenCalled()
    expect(container.textContent).toBe("idle")
    // Its own passkey is the only route a phone can take, so nothing steers its sheet.
    expect(h.useLaptopRoute).not.toHaveBeenCalled()
  })

  it("a laptop probes, waits for the user, and resolves on proceed", async () => {
    await mount("laptop")
    let settled = false
    let promise!: Promise<void>
    await act(async () => {
      promise = handle.gate().then(() => {
        settled = true
      })
    })
    await flush()
    expect(h.probePhoneReach).toHaveBeenCalledTimes(1)
    expect(container.textContent).toBe("awaiting-action")
    expect(settled).toBe(false)

    const state = handle.state
    if (state.kind !== "awaiting-action") throw new Error("expected the phone steps")
    await act(async () => state.proceed("hybrid"))
    await promise
    expect(settled).toBe(true)
    expect(container.textContent).toBe("idle")
  })

  it("hands the picked route to the service, so the browser opens on that device", async () => {
    await mount("laptop")
    let promise!: Promise<void>
    await act(async () => {
      promise = handle.gate()
    })
    await flush()
    const state = handle.state
    if (state.kind !== "awaiting-action") throw new Error("expected the phone steps")
    await act(async () => state.proceed("security-key"))
    await promise
    expect(h.useLaptopRoute).toHaveBeenCalledWith(["security-key"])
  })

  it("a browser below the floor refuses", async () => {
    h.probePhoneReach.mockResolvedValue("below-floor")
    await mount("laptop")
    let error: unknown
    await act(async () => handle.gate().catch((e) => (error = e)))
    await flush()
    expect(error).toMatchObject({ name: "PhoneUnreachableError" })
    expect(container.textContent).toBe("idle")
  })

  it("a browser that cannot reach a phone holds for a security key instead", async () => {
    h.probePhoneReach.mockResolvedValue("no-hybrid")
    await mount("laptop")
    let settled = false
    let promise!: Promise<void>
    await act(async () => {
      promise = handle.gate().then(() => {
        settled = true
      })
    })
    await flush()
    expect(container.textContent).toBe("awaiting-action")
    const state = handle.state
    if (state.kind !== "awaiting-action") throw new Error("expected the steps")
    // The steps read this to name the route this browser actually has.
    expect(state.reach).toBe("no-hybrid")
    await act(async () => state.proceed("hybrid"))
    await promise
    expect(settled).toBe(true)
  })

  it("cancel rejects the waiter with a cancel and resets", async () => {
    await mount("laptop")
    let error: unknown
    await act(async () => {
      void handle.gate().catch((e) => (error = e))
    })
    await flush()
    expect(container.textContent).toBe("awaiting-action")
    await act(async () => handle.cancel())
    await flush()
    expect(isGateCancelled(error)).toBe(true)
    expect(container.textContent).toBe("idle")
  })

  it("a second gate call cancels the first waiter", async () => {
    await mount("laptop")
    let first: unknown
    await act(async () => {
      void handle.gate().catch((e) => (first = e))
    })
    await flush()
    await act(async () => {
      void handle.gate().catch(() => {})
    })
    await flush()
    expect(isGateCancelled(first)).toBe(true)
    expect(container.textContent).toBe("awaiting-action")
  })

  it("unmount rejects the waiter with a cancel", async () => {
    await mount("laptop")
    let error: unknown
    await act(async () => {
      void handle.gate().catch((e) => (error = e))
    })
    await flush()
    await act(async () => root.unmount())
    root = createRoot(container)
    expect(isGateCancelled(error)).toBe(true)
  })

  it("cancel during the probe rejects with a cancel and the late probe changes nothing", async () => {
    let resolveProbe!: (reach: string) => void
    h.probePhoneReach.mockImplementation(() => new Promise((r) => (resolveProbe = r)))
    await mount("laptop")
    let error: unknown
    await act(async () => {
      void handle.gate().catch((e) => (error = e))
    })
    expect(container.textContent).toBe("probing")
    await act(async () => handle.cancel())
    await act(async () => resolveProbe("unknown"))
    await flush()
    expect(isGateCancelled(error)).toBe(true)
    expect(container.textContent).toBe("idle")
  })

  it("cancel during a probe that never settles ends the call at once", async () => {
    h.probePhoneReach.mockImplementation(() => new Promise(() => {}))
    await mount("laptop")
    let error: unknown
    await act(async () => {
      void handle.gate().catch((e) => (error = e))
    })
    expect(container.textContent).toBe("probing")
    await act(async () => handle.cancel())
    await flush()
    expect(isGateCancelled(error)).toBe(true)
    expect(container.textContent).toBe("idle")
  })

  it("a Continue button from an earlier call never releases a later waiter", async () => {
    await mount("laptop")
    let first: unknown
    await act(async () => {
      void handle.gate().catch((e) => (first = e))
    })
    await flush()
    const stale = handle.state
    if (stale.kind !== "awaiting-action") throw new Error("expected the phone steps")
    let second = false
    await act(async () => {
      void handle.gate().then(() => (second = true))
    })
    await flush()
    expect(isGateCancelled(first)).toBe(true)
    await act(async () => stale.proceed("hybrid"))
    await flush()
    expect(second).toBe(false)
    expect(container.textContent).toBe("awaiting-action")
    const live = handle.state
    if (live.kind !== "awaiting-action") throw new Error("expected the second waiter")
    await act(async () => live.proceed("hybrid"))
    await flush()
    expect(second).toBe(true)
  })

  it("unmount during the probe rejects with a cancel", async () => {
    let resolveProbe!: (reach: string) => void
    h.probePhoneReach.mockImplementation(() => new Promise((r) => (resolveProbe = r)))
    await mount("laptop")
    let error: unknown
    await act(async () => {
      void handle.gate().catch((e) => (error = e))
    })
    await act(async () => root.unmount())
    root = createRoot(container)
    await act(async () => resolveProbe("no-hybrid"))
    await flush()
    expect(isGateCancelled(error)).toBe(true)
  })

  it("a probe that throws counts as unknown reach and still holds", async () => {
    h.probePhoneReach.mockRejectedValue(new Error("no capabilities"))
    await mount("laptop")
    await act(async () => {
      void handle.gate().catch(() => {})
    })
    await flush()
    expect(container.textContent).toBe("awaiting-action")
  })

  it("no auth service yet counts as unknown reach and still holds", async () => {
    h.probePhoneReach.mockResolvedValue(undefined as never)
    await mount("laptop")
    await act(async () => {
      void handle.gate().catch(() => {})
    })
    await flush()
    expect(container.textContent).toBe("awaiting-action")
  })
})
