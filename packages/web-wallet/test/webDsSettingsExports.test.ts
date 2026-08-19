import { describe, expect, it } from "vitest"
import * as ds from "@obsidion/web-ds"

/** The Settings surface's DS imports, checked against the real package (unmocked). */
describe("web-ds exports used by Settings", () => {
  it("exports every component the settings screens import", () => {
    for (const name of [
      "SettingsRow",
      "GradientToggle",
      "Icon",
      "IconCircle",
      "RowChevron",
      "TopNavIconButton",
      "GradientInitialAvatar",
      "GradientText",
      "Toast",
      "PrimaryGradientButton",
      "DestructiveActionButton",
    ]) {
      expect(typeof (ds as Record<string, unknown>)[name], name).toBe("function")
    }
  })

  it("resolves the feedback thumbs icons", () => {
    expect(ds.resolveIconName("thumbs-up")).toBe("thumbs-up")
    expect(ds.resolveIconName("thumbs-down")).toBe("thumbs-down")
  })
})
