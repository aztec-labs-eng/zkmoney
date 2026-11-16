// The sweep fee and the schedule are session queries, built for a visitor's session too.
import { afterEach, describe, expect, it } from "vitest"
import { pageSessionDeps } from "../../../src/app/sessionDeps"
import { closeSession, namespaceOf, switchSession } from "../../../src/session/session"
import { testPage } from "../../support/page"
import { fakeClock } from "../../../../front-core/test/engine/taskTable"
fakeClock()
afterEach(closeSession)

describe("registrationPricing", () => {
  it("is a visitor's session's too, unread until asked", () => {
    const visitor = switchSession(namespaceOf(null), pageSessionDeps(testPage()))
    expect(visitor.sweepFee.get().status).toBe("pending")
    expect(visitor.registrationSchedule.get().status).toBe("pending")
  })
})
