/**
 * The tag surfaces swap their copy while a registration is still in flight. The deposit address
 * itself is unaffected — it always comes from the on-chain resolver — so these tests only pin
 * which copy each phase projects, including the boot window where no store exists yet.
 */

import { beforeEach, describe, expect, it } from "vitest"
import { ESCALATION_MAX_RETRIES } from "@obsidion/front-core"

import {
  depositResolveErrorCopy,
  pendingTagShareWarning,
} from "../../src/onboarding/registrationPendingCopy"
import {
  freshPendingRegistrationStore,
  registrationFallback,
  resetPendingRegistrationStore,
  REG_ACCOUNT,
} from "../helpers/pendingRegistration"

beforeEach(() => {
  resetPendingRegistrationStore()
})

describe("registrationPendingCopy", () => {
  it("falls back to the generic copy before the store is registered", () => {
    expect(depositResolveErrorCopy().title).toBe("Couldn't get deposit address")
    expect(pendingTagShareWarning()).toBeNull()
  })

  it("swaps to registering copy while a record is pending", async () => {
    const store = freshPendingRegistrationStore()
    await store.upsert(REG_ACCOUNT, {}, registrationFallback())

    expect(depositResolveErrorCopy().title).toBe("Tag still registering")
    expect(pendingTagShareWarning()).toContain("still registering")
  })

  it("keeps the registering copy once the record escalates", async () => {
    const store = freshPendingRegistrationStore()
    await store.upsert(
      REG_ACCOUNT,
      {},
      registrationFallback({ retries: ESCALATION_MAX_RETRIES }),
    )

    expect(depositResolveErrorCopy().title).toBe("Tag still registering")
    expect(pendingTagShareWarning()).not.toBeNull()
  })

  it("returns to the generic copy once the record closes", async () => {
    const store = freshPendingRegistrationStore()
    await store.upsert(REG_ACCOUNT, {}, registrationFallback())
    await store.close(REG_ACCOUNT, "confirmed")

    expect(depositResolveErrorCopy().title).toBe("Couldn't get deposit address")
    expect(pendingTagShareWarning()).toBeNull()
  })

  it("does not warn on a failed record — the badge owns that steer", async () => {
    const store = freshPendingRegistrationStore()
    await store.upsert(REG_ACCOUNT, {}, registrationFallback())
    await store.close(REG_ACCOUNT, "failed_taken")

    expect(pendingTagShareWarning()).toBeNull()
  })
})
