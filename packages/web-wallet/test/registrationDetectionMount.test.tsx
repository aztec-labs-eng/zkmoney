/**
 * The registration detection loop lives under the boot: it runs once per session and is disposed
 * when the session is refused or the boot fails.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  boot: { bootStatus: "ready" as "booting" | "ready" | "error", refused: false },
  wallet: undefined as unknown,
  stop: vi.fn(),
  startDetectionLoop: vi.fn(),
}))
vi.mock("../src/ui/PxeBoot", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/ui/PxeBoot")>()),
  usePxeBoot: () => h.boot,
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useAztecContext: () => ({ obsidionWallet: h.wallet }),
  useContractServiceContext: () => ({ contractService: undefined }),
}))
vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({
    l1ChainId: 11155111,
    endpoints: { node: { source: "default", isDefault: true } },
  }),
}))
vi.mock("../src/features/onboarding/webRegistration", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/features/onboarding/webRegistration")>()),
  runBootDetection: async () => {},
  syncPendingStoreAcrossTabs: () => () => {},
  watchRegistrationRail: () => () => {},
  startDetectionLoop: (...args: unknown[]) => h.startDetectionLoop(...args),
}))

import { RegistrationDetectionMount } from "../src/App"

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  h.boot = { bootStatus: "ready", refused: false }
  h.stop.mockClear()
  h.startDetectionLoop.mockReset().mockReturnValue(h.stop)
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

const render = () => act(async () => root.render(<RegistrationDetectionMount />))

describe("RegistrationDetectionMount", () => {
  it("starts the loop once for a ready session", async () => {
    await render()
    expect(h.startDetectionLoop).toHaveBeenCalledTimes(1)
    expect(h.stop).not.toHaveBeenCalled()
  })

  it("disposes the loop when the session is refused and starts no other", async () => {
    await render()
    h.boot = { ...h.boot, refused: true }
    await render()
    expect(h.stop).toHaveBeenCalledTimes(1)
    expect(h.startDetectionLoop).toHaveBeenCalledTimes(1)
  })

  it("disposes the loop when the boot fails", async () => {
    await render()
    h.boot = { ...h.boot, bootStatus: "error" }
    await render()
    expect(h.stop).toHaveBeenCalledTimes(1)
    expect(h.startDetectionLoop).toHaveBeenCalledTimes(1)
  })
})
