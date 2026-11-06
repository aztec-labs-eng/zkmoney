// @vitest-environment node
import { describe, expect, it } from "vitest"
import {
  pendingTorChange,
  torSaveFields,
  torTestResult,
} from "../../src/desktopSettings/TorSetting/torSettingRules"

const running = { saved: true, proxy: "127.0.0.1:9150", running: true, state: null }
const stopped = { ...running, saved: false, running: false }

describe("pendingTorChange", () => {
  it("names the change against the running launcher", () => {
    expect(pendingTorChange(true, "127.0.0.1:9150", stopped)).toBe("on")
    expect(pendingTorChange(false, "127.0.0.1:9150", running)).toBe("off")
    expect(pendingTorChange(true, "127.0.0.1:9050", running)).toBe("proxy")
    expect(pendingTorChange(true, "127.0.0.1:9150", running)).toBeUndefined()
    expect(pendingTorChange(false, "127.0.0.1:9050", stopped)).toBeUndefined()
  })
})

describe("torSaveFields", () => {
  const unchanged = { reset: false, tor: true, savedTor: true, proxy: "a", savedProxy: "a" }

  it("sends only the fields the user changed, so the launcher keeps the file's", () => {
    expect(torSaveFields(unchanged)).toEqual({})
    expect(torSaveFields({ ...unchanged, tor: false })).toEqual({ torEnabled: false })
    expect(torSaveFields({ ...unchanged, proxy: "b" })).toEqual({ torProxy: "b" })
  })

  it("sends Tor's state on a reset even where the field already showed it", () => {
    expect(torSaveFields({ ...unchanged, reset: true, tor: false, savedTor: false })).toEqual({
      torEnabled: false,
    })
  })
})

describe("torTestResult", () => {
  it("reads the launcher's answer, and only its code, never its message", () => {
    expect(torTestResult({ ok: true, reachable: true })).toBe("reachable")
    expect(torTestResult({ ok: true, reachable: false })).toBe("unreachable")
    expect(torTestResult({ ok: false, code: "bad-address" })).toBe("bad-address")
    expect(torTestResult({ ok: false })).toBe("no-answer")
    expect(torTestResult("no-answer")).toBe("no-answer")
  })
})
