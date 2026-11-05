// @vitest-environment node
/** The Tor state the launcher injects with its bridge, which the Home marker shows. */
import { afterEach, expect, it, vi } from "vitest"
import { desktopTorState } from "../../src/platform/desktopBridge"

const launcher = (capabilities: string[], tor?: unknown) =>
  vi.stubGlobal("__ZKMONEY_DESKTOP_BRIDGE__", {
    l1SubmitPath: "/desktop/l1-submit",
    capabilities,
    tor,
  })

afterEach(() => vi.unstubAllGlobals())

it("is null outside the launcher and while Tor is off", () => {
  expect(desktopTorState()).toBeNull()
  launcher(["recheck", "l1-proxy"], { state: "connected" })
  expect(desktopTorState()).toBeNull()
})

it("reports the launcher's state, and connected for one it does not know", () => {
  launcher(["l1-proxy", "tor"], { state: "restarting" })
  expect(desktopTorState()).toBe("restarting")
  launcher(["l1-proxy", "tor"], { state: 7 })
  expect(desktopTorState()).toBe("connected")
})
