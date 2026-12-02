import { describe, expect, it } from "vitest"
import { buildTarget } from "../src/buildTarget"

describe("buildTarget", () => {
  it.each([
    [{ DOWNLOAD_WEB_TARGET: "production" }, "production"],
    [{ DOWNLOAD_WEB_TARGET: "staging" }, "staging"],
    [{ DOWNLOAD_WEB_TARGET: "preview" }, "preview"],
    [{}, "preview"],
    [{ VERCEL_ENV: "production" }, "preview"],
  ])("reads %o as %s", (env, target) => {
    expect(buildTarget(env)).toBe(target)
  })

  it.each(["prod", "Production", ""])("refuses %j", (value) => {
    expect(() => buildTarget({ DOWNLOAD_WEB_TARGET: value })).toThrow(/DOWNLOAD_WEB_TARGET/)
  })
})
