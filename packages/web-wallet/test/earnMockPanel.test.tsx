/**
 * The mock rail's on-page controls over the real mock adapter: a speed or script change reaches
 * `setProfile` and the session latch in one click, the seed and reset buttons change the move
 * list at once, and the guard that gates the panel tells the mock from a plain `EarnService`.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
  createMockEarnService,
  type EarnMockProfile,
  type EarnService,
  type MockEarnService,
} from "@obsidion/front-core"
import { InMemoryStorageAdapter } from "../../front-core/test/__test-helpers__/InMemoryStorageAdapter"
import {
  EARN_MOCK_PANEL_SCRIPTS,
  EARN_MOCK_STATEMENT,
  EarnMockPanel,
  isMockEarnService,
} from "../src/features/earn/EarnMockPanel"
import {
  EARN_MOCK_SESSION_KEY,
  readEarnMockProfile,
  resetEarnMockProfileForTests,
} from "../src/features/earn/earnMockOptions"

const FAST: EarnMockProfile = { speed: "fast", scripts: new Set() }

describe("EarnMockPanel", () => {
  let host: HTMLDivElement
  let root: Root | undefined
  let service: MockEarnService

  const text = () => host.textContent ?? ""
  const byTestId = (id: string) => host.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)
  const pressed = (id: string) => byTestId(id)?.getAttribute("aria-pressed")
  const click = (id: string) => {
    const target = byTestId(id)
    if (!target) throw new Error(`no [data-testid="${id}"]`)
    return act(async () => target.click())
  }

  const render = async (profile = FAST) => {
    service = createMockEarnService(new InMemoryStorageAdapter(), {
      profile,
      homeBalanceAtomic: () => 1250n * 10n ** 18n,
    })
    await service.load()
    root = createRoot(host)
    await act(async () => root!.render(<EarnMockPanel service={service} />))
  }

  beforeEach(() => {
    sessionStorage.clear()
    resetEarnMockProfileForTests()
    host = document.createElement("div")
    document.body.appendChild(host)
  })

  afterEach(async () => {
    if (root) await act(async () => root!.unmount())
    root = undefined
    host.remove()
  })

  it("states what the rail is and reflects the service's profile", async () => {
    await render()
    expect(host.querySelector(".ww-earn-mock")).not.toBeNull()
    expect(text()).toContain(EARN_MOCK_STATEMENT)
    expect(text()).toContain("Fees are placeholders")
    expect(pressed("earn-mock-speed-fast")).toBe("true")
    expect(pressed("earn-mock-speed-realistic")).toBe("false")
    for (const script of EARN_MOCK_PANEL_SCRIPTS) {
      expect(pressed(`earn-mock-script-${script}`)).toBe("false")
    }
    // A first-load script only; the seed button does the same on demand.
    expect(byTestId("earn-mock-script-seeded")).toBeNull()
    expect(text()).toContain("Stall the relayer")
    expect(text()).toContain("Design review (Include cents, Every month)")
  })

  it("toggles a script into the service and the session latch in one click", async () => {
    await render()
    await click("earn-mock-script-stalled")
    expect(pressed("earn-mock-script-stalled")).toBe("true")
    expect(service.getProfile()).toEqual({ speed: "fast", scripts: new Set(["stalled"]) })
    expect(sessionStorage.getItem(EARN_MOCK_SESSION_KEY)).toBe("fast,stalled")
    // What the next page load's gateway reads.
    expect(readEarnMockProfile()).toEqual({ speed: "fast", scripts: new Set(["stalled"]) })

    await click("earn-mock-script-stalled")
    expect(pressed("earn-mock-script-stalled")).toBe("false")
    expect(service.getProfile().scripts.size).toBe(0)
    expect(sessionStorage.getItem(EARN_MOCK_SESSION_KEY)).toBe("fast")
  })

  it("changes the speed without dropping the scripts", async () => {
    await render({ speed: "fast", scripts: new Set(["cap"]) })
    await click("earn-mock-speed-instant")
    expect(pressed("earn-mock-speed-instant")).toBe("true")
    expect(pressed("earn-mock-speed-fast")).toBe("false")
    expect(service.getProfile()).toEqual({ speed: "instant", scripts: new Set(["cap"]) })
    expect(sessionStorage.getItem(EARN_MOCK_SESSION_KEY)).toBe("instant,cap")
  })

  it("turns design review on through the service's capabilities", async () => {
    await render()
    expect(service.capabilities.centsSweep).toBe(false)
    await click("earn-mock-script-figma")
    expect(service.capabilities.centsSweep).toBe(true)
    expect(service.capabilities.recurring).toBe(true)
  })

  it("seeds one claimed $1,000 stake and resets to an empty list", async () => {
    await render()
    expect(service.list()).toEqual([])
    await click("earn-mock-seed")
    const moves = service.list()
    expect(moves).toHaveLength(1)
    expect(moves[0].kind).toBe("stake")
    expect(moves[0].phase).toBe("claimed")
    expect(moves[0].inputAtomic).toBe(1000n * 10n ** 18n)
    expect(service.getSnapshot().position?.sharesAtomic ?? 0n).toBeGreaterThan(0n)

    await click("earn-mock-reset")
    expect(service.list()).toEqual([])
    expect(service.getSnapshot().position?.sharesAtomic ?? 0n).toBe(0n)
    expect(byTestId("earn-mock-seed")?.disabled).toBe(false)
    expect(byTestId("earn-mock-reset")?.disabled).toBe(false)
  })

  it("tells the mock from a plain service by setProfile alone", async () => {
    await render()
    expect(isMockEarnService(service)).toBe(true)
    const plain = { ...service, setProfile: undefined } as unknown as EarnService
    expect(isMockEarnService(plain)).toBe(false)
  })
})
