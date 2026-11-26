/** Each session's own rotation driver. */
import { RotationDriver } from "@obsidion/front-core"
import { afterEach, describe, expect, it } from "vitest"
import { closeSession } from "../../../src/session/session"
import { openTestSession } from "../../support/session"

afterEach(closeSession)

describe("the session's rotation driver", () => {
  it("is the session's own, and the next session holds another", () => {
    const first = openTestSession()
    expect(first.rotationDriver).toBeInstanceOf(RotationDriver)
    expect(first.rotationDriver).toBe(first.rotationDriver)
    closeSession()
    const next = openTestSession()
    expect(next.rotationDriver).toBeInstanceOf(RotationDriver)
    expect(next.rotationDriver).not.toBe(first.rotationDriver)
  })
})
