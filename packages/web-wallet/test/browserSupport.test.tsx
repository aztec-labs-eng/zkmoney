import { act } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({ walletBootLoaded: vi.fn() }))
vi.mock("../src/walletBoot", () => {
  h.walletBootLoaded()
  return { default: () => <div>Wallet boot</div> }
})

const FEATURES: [string, object, string][] = [
  ["Promise.withResolvers", Promise, "withResolvers"],
  ["Web Locks", navigator, "locks"],
  ["Set.prototype.intersection", Set.prototype, "intersection"],
]
const originals = FEATURES.map(([, target, key]) => Object.getOwnPropertyDescriptor(target, key)!)
const remove = (target: object, key: string) =>
  Object.defineProperty(target, key, { configurable: true, value: undefined })

let root: HTMLDivElement

async function start() {
  await act(async () => {
    await import("../src/main")
  })
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
}

beforeEach(() => {
  vi.resetModules()
  h.walletBootLoaded.mockClear()
  vi.stubGlobal("fetch", vi.fn())
  root = document.createElement("div")
  root.id = "root"
  document.body.appendChild(root)
})
afterEach(() => {
  root.remove()
  history.replaceState(null, "", "/")
  FEATURES.forEach(([, target, key], i) => Object.defineProperty(target, key, originals[i]))
  vi.unstubAllGlobals()
})

describe("the wallet start", () => {
  it.each(FEATURES)(
    "refuses a browser without %s before the wallet loads",
    async (feature, target, key) => {
      remove(target, key)
      await start()
      const alert = root.querySelector('[role="alert"]')
      expect(alert?.textContent).toContain("Browser not supported")
      expect(alert?.textContent).toContain("update iOS to 17.4 or later")
      expect(alert?.textContent).toContain(feature)
      expect(root.querySelector("button")).toBeNull()
      expect(h.walletBootLoaded).not.toHaveBeenCalled()
      expect(fetch).not.toHaveBeenCalled()
    },
  )

  it("still opens the reset page in a browser it refuses", async () => {
    remove(Promise, "withResolvers")
    history.replaceState(null, "", "/reset")
    await start()
    expect(root.querySelector('[role="alert"]')).toBeNull()
    expect(h.walletBootLoaded).not.toHaveBeenCalled()
  })

  it("loads the wallet in a browser with every feature", async () => {
    await start()
    expect(root.textContent).toContain("Wallet boot")
    expect(root.querySelector('[role="alert"]')).toBeNull()
  })
})
