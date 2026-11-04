// @vitest-environment node
/** The Tor state the launcher injects with its bridge, as the Home marker reads it. */
import { afterEach, describe, expect, it, vi } from "vitest"
import { desktopTorState } from "../../src/platform/desktopBridge"

const launcher = (capabilities: string[], tor?: unknown) =>
  vi.stubGlobal("__ZKMONEY_DESKTOP_BRIDGE__", {
    l1SubmitPath: "/desktop/l1-submit",
    capabilities,
    ...(tor === undefined ? {} : { tor }),
  })

afterEach(() => vi.unstubAllGlobals())

describe("desktopTorState", () => {
  it("is null outside the launcher and while Tor is off", () => {
    expect(desktopTorState()).toBeNull()
    launcher(["recheck", "l1-proxy"], { state: "off" })
    expect(desktopTorState()).toBeNull()
  })

  it.each(["starting", "connected", "restarting"] as const)("reports %s", (state) => {
    launcher(["l1-proxy", "tor"], { state })
    expect(desktopTorState()).toBe(state)
  })

  it("counts Tor as connected when the launcher sends no state it knows", () => {
    launcher(["l1-proxy", "tor"], { state: 7 })
    expect(desktopTorState()).toBe("connected")
    launcher(["l1-proxy", "tor"])
    expect(desktopTorState()).toBe("connected")
  })
})
