// @vitest-environment node
/** The page's one rotation driver. */
import { RotationDriver } from "@obsidion/front-core"
import { describe, expect, it } from "vitest"
import { getRotationDriver } from "../../../src/features/backupPasskey/rotationDrive"

describe("getRotationDriver", () => {
  it("hands out the page's one driver", () => {
    expect(getRotationDriver()).toBeInstanceOf(RotationDriver)
    expect(getRotationDriver()).toBe(getRotationDriver())
  })
})
